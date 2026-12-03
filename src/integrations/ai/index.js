const { GoogleGenerativeAI, TaskType } = require('@google/generative-ai');
const env = require('../../config/env');
const ApiError = require('../../utils/ApiError');
const aiConfigService = require('../../modules/ai-config/ai-config.service');
const { FEATURE_KEYS } = require('../../modules/ai-config/ai-config.features');
const logger = require('../../config/logger');
const mongoose = require('mongoose');
const Usage = require('./usage.model');

// Falls back to a deterministic stub when no key is configured, so dev/CI never needs a real key.
let client = null;
function getClient() {
  if (!env.GEMINI_API_KEY) return null;
  if (!client) client = new GoogleGenerativeAI(env.GEMINI_API_KEY);
  return client;
}

// Chống bấm đôi (doc §3.0.2 điểm 7): a double-click/retry sends the exact same prompt+feature
// again before the first call finishes — this makes the second one reuse the first call's
// in-flight promise instead of paying for (and billing) a second Gemini request.
// WP-02 hotfix: the key MUST include the caller's userId — two different users who happen to send
// the exact same prompt+feature (identical personalization text, same seed question, etc.) are two
// independent requests, not one to dedupe; without userId they would previously share one in-flight
// promise/answer. This is still a process-local, time-window workaround (see shortcut below) — WP-05
// replaces it with `AiRequest` + a real client-supplied `Idempotency-Key`, at which point this cache
// is deleted entirely (doc P3: a single anti-duplication mechanism for every AI call, not two).
// shortcut: process-local only (one server instance, ~15s window) — upgrade to a shared store
// (Redis/DB with a real idempotency_key from the client) if the API ever runs multi-instance.
const INFLIGHT_WINDOW_MS = 15_000;
const inflightAsks = new Map(); // key -> { promise, expiresAt }

function inflightKey(userId, prompt, feature) {
  return `${userId ?? 'anon'}::${feature}::${prompt}`;
}

function validatePrompt(prompt, feature, config) {
  if (!FEATURE_KEYS.includes(feature)) throw new Error(`Unknown AI feature: ${feature}`);
  if (config.features[feature] === false) {
    throw new ApiError(503, 'Tính năng AI này đang được tắt', 'AI_FEATURE_DISABLED');
  }
  if (config.limits.maxPromptChars !== null && prompt.length > config.limits.maxPromptChars) {
    throw ApiError.badRequest('Nội dung gửi AI vượt giới hạn độ dài', 'AI_PROMPT_TOO_LONG');
  }
}

function recordUsage(model, feature, success, usage) {
  if (mongoose.connection.readyState !== 1) return;
  const inputTokens = usage?.promptTokenCount;
  const outputTokens = usage?.candidatesTokenCount;
  const inputRate = env.GEMINI_INPUT_USD_PER_MILLION;
  const outputRate = env.GEMINI_OUTPUT_USD_PER_MILLION;
  const estimatedCostUsd = [inputTokens, outputTokens, inputRate, outputRate].every(Number.isFinite)
    ? (inputTokens * inputRate + outputTokens * outputRate) / 1_000_000 : undefined;
  void Usage.create({ model, feature, success, inputTokens, outputTokens, estimatedCostUsd }).catch((error) =>
    logger.warn({ errorCode: error.code ?? error.name }, 'AI usage record failed'));
}

async function generate(prompt, config, maxOutputTokens, requireLive = false, feature) {
  const genAI = getClient();
  if (!genAI) {
    if (requireLive) throw new ApiError(503, 'Dịch vụ AI chưa được cấu hình', 'AI_NOT_CONFIGURED');
    return { answer: `AI stub response for: ${prompt}` };
  }

  const model = genAI.getGenerativeModel({
    model: config.model,
    ...(maxOutputTokens !== null ? { generationConfig: { maxOutputTokens } } : {}),
  });

  try {
    const result = await model.generateContent(prompt);
    const answer = result.response.text();
    recordUsage(config.model, feature, true, result.response.usageMetadata);
    return { answer };
  } catch (error) {
    recordUsage(config.model, feature, false);
    // Phát hiện qua kiểm thử API thật (BUG_STATUS.md ISSUE-1): khi Google Gemini quá tải/lỗi, SDK
    // ném lỗi với message nguyên văn từ provider (vd. "[GoogleGenerativeAI Error]: ... 503 ...") —
    // lỗi đó không phải ApiError nên lọt qua errorHandler.js thành 500 kèm message gốc lộ ra ngoài.
    // Chuẩn hoá thành 503 với thông báo thân thiện; vẫn giữ error.code gốc để askOrLogFailure() ghi
    // đúng errorCode cho AiRequest/AiAssistItem thay vì mất dấu vết lý do lỗi thật.
    if (error instanceof ApiError) throw error;
    throw new ApiError(
      503,
      'Dịch vụ AI tạm thời không khả dụng, vui lòng thử lại sau',
      error.code || 'AI_PROVIDER_UNAVAILABLE',
    );
  }
}

async function ask(prompt, feature, userId) {
  const key = inflightKey(userId, prompt, feature);
  const now = Date.now();
  const existing = inflightAsks.get(key);
  if (existing && existing.expiresAt > now) return existing.promise;

  const config = await aiConfigService.getCurrentConfig();
  validatePrompt(prompt, feature, config);
  const promise = generate(prompt, config, config.limits.maxOutputTokensPerRequest, false, feature);
  inflightAsks.set(key, { promise, expiresAt: now + INFLIGHT_WINDOW_MS });
  promise.catch(() => {}).finally(() => {
    // Only clear if nobody replaced this entry with a fresh call in the meantime.
    if (inflightAsks.get(key)?.promise === promise) inflightAsks.delete(key);
  });
  return promise;
}

async function embedTexts(texts, { query = false } = {}) {
  const genAI = getClient();
  if (!genAI) throw new ApiError(503, 'Dịch vụ AI chưa được cấu hình', 'AI_NOT_CONFIGURED');
  if (texts.length === 0) return [];
  const model = genAI.getGenerativeModel({ model: env.GEMINI_EMBEDDING_MODEL });
  const taskType = query ? TaskType.RETRIEVAL_QUERY : TaskType.RETRIEVAL_DOCUMENT;
  const requests = texts.map((text) => ({ content: { role: 'user', parts: [{ text }] }, taskType }));
  const { embeddings } = await model.batchEmbedContents({ requests }, { timeout: 30_000 });
  if (embeddings.length !== texts.length || embeddings.some(({ values }) =>
    !Array.isArray(values) || !values.length || !values.every(Number.isFinite))) {
    throw new ApiError(502, 'Dịch vụ AI trả về chỉ mục tài liệu không hợp lệ', 'INVALID_EMBEDDINGS');
  }
  return embeddings.map(({ values }) => values);
}

async function askLive(prompt, feature) {
  const config = await aiConfigService.getCurrentConfig();
  validatePrompt(prompt, feature, config);
  return generate(prompt, config, config.limits.maxOutputTokensPerRequest, true, feature);
}

async function testPrompt(question) {
  const config = await aiConfigService.getCurrentConfig();
  validatePrompt(question, 'qa', config);
  if (!env.GEMINI_API_KEY) throw new ApiError(503, 'Dịch vụ AI chưa được cấu hình', 'AI_NOT_CONFIGURED');

  const maxOutputTokens = Math.min(config.limits.maxOutputTokensPerRequest ?? 256, 256);
  const started = Date.now();
  try {
    const { answer } = await generate(question, config, maxOutputTokens, true, 'test');
    return {
      answer,
      provider: config.provider,
      model: config.model,
      maxOutputTokens,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    // `generate()` now wraps provider failures into ApiError('AI_PROVIDER_UNAVAILABLE') itself (see
    // its catch block) — re-specialize just that one into this admin probe's own, more specific code;
    // other ApiErrors (AI_NOT_CONFIGURED, AI_FEATURE_DISABLED, AI_PROMPT_TOO_LONG from validatePrompt)
    // already describe the failure correctly and should pass through unchanged.
    if (err instanceof ApiError && err.code !== 'AI_PROVIDER_UNAVAILABLE') throw err;
    logger.error({ err }, 'AI configuration test failed');
    throw new ApiError(502, 'Không thể kiểm tra cấu hình AI', 'AI_CONFIG_TEST_FAILED');
  }
}

module.exports = { ask, askLive, testPrompt, embedTexts };
