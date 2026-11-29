const { GoogleGenerativeAI } = require('@google/generative-ai');
const env = require('../../config/env');
const ApiError = require('../../utils/ApiError');
const aiConfigService = require('../../modules/ai-config/ai-config.service');

// Falls back to a deterministic stub when no key is configured, so dev/CI never needs a real key.
let client = null;
function getClient() {
  if (!env.GEMINI_API_KEY) return null;
  if (!client) client = new GoogleGenerativeAI(env.GEMINI_API_KEY);
  return client;
}

async function ask(prompt) {
  const config = await aiConfigService.getCurrentConfig();

  if (config.limits.maxPromptChars !== null && prompt.length > config.limits.maxPromptChars) {
    throw ApiError.badRequest('Nội dung gửi AI vượt giới hạn độ dài', 'AI_PROMPT_TOO_LONG');
  }

  const genAI = getClient();
  if (!genAI) return { answer: `AI stub response for: ${prompt}` };

  const maxOutputTokens = config.limits.maxOutputTokensPerRequest;
  const model = genAI.getGenerativeModel({
    model: config.model,
    ...(maxOutputTokens !== null ? { generationConfig: { maxOutputTokens } } : {}),
  });

  const result = await model.generateContent(prompt);
  return { answer: result.response.text() };
}

module.exports = { ask };
