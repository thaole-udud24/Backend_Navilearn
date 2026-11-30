const ApiError = require('../../utils/ApiError');
const { parsePagination, buildMeta } = require('../../utils/pagination');
const AiConfigItem = require('./ai-config.model');
const { ROLES } = require('../../shared/roles');
const env = require('../../config/env');
const AiServiceSettings = require('./ai-config.settings.model');
const { FEATURE_KEYS } = require('./ai-config.features');
const audit = require('../../shared/audit-log');

async function create(ownerId, data) {
  return AiConfigItem.create({ owner: ownerId, createdBy: ownerId, ...data });
}

async function listForOwner(ownerId, query) {
  const { page, limit, skip } = parsePagination(query);
  const filter = { owner: ownerId, ...(query.status ? { status: query.status } : {}) };
  const [items, total] = await Promise.all([
    AiConfigItem.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
    AiConfigItem.countDocuments(filter),
  ]);
  return { items, meta: buildMeta(page, limit, total) };
}

async function listAll(query) {
  const { page, limit, skip } = parsePagination(query);
  const filter = query.status ? { status: query.status } : {};
  const [items, total] = await Promise.all([
    AiConfigItem.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
    AiConfigItem.countDocuments(filter),
  ]);
  return { items, meta: buildMeta(page, limit, total) };
}

async function getOwned(id, requester) {
  const item = await AiConfigItem.findById(id);
  if (!item) throw ApiError.notFound('Item not found');
  if (requester.role !== ROLES.ADMIN && String(item.owner) !== String(requester.id)) {
    throw ApiError.forbidden('Not the owner of this item');
  }
  return item;
}

async function updateStatus(id, requesterId, status) {
  const item = await AiConfigItem.findById(id);
  if (!item) throw ApiError.notFound('Item not found');
  item.status = status;
  item.updatedBy = requesterId;
  await item.save();
  return item;
}

async function remove(id, requester) {
  const item = await getOwned(id, requester);
  await item.softDelete();
}

async function getCurrentConfig() {
  const saved = await AiServiceSettings.findById('current').lean();

  return {
    provider: 'gemini',
    model: saved?.model ?? env.GEMINI_MODEL,
    mode: env.GEMINI_API_KEY ? 'live' : 'stub',
    apiKeyConfigured: Boolean(env.GEMINI_API_KEY),
    features: Object.fromEntries(FEATURE_KEYS.map((key) => [key, saved?.features?.[key] ?? true])),
    limits: {
      requestsPerStudentPerDay: null,
      maxPromptChars: saved?.maxPromptChars ?? null,
      maxOutputTokensPerRequest: saved?.maxOutputTokensPerRequest ?? null,
    },
    updatedAt: saved?.updatedAt ?? null,
  };
}

async function setFeatureEnabled(adminId, feature, enabled, ip = '') {
  if (!FEATURE_KEYS.includes(feature) || typeof enabled !== 'boolean') {
    throw ApiError.badRequest('Invalid AI feature or status', 'INVALID_AI_FEATURE');
  }

  await AiServiceSettings.findByIdAndUpdate(
    'current',
    {
      $set: { [`features.${feature}`]: enabled, updatedBy: adminId },
      $setOnInsert: { model: env.GEMINI_MODEL, createdBy: adminId },
    },
    { upsert: true, runValidators: true, new: true },
  );
  await audit.record({
    actorId: adminId,
    action: 'ai.feature.toggle',
    targetType: 'ai_feature',
    targetId: feature,
    meta: { enabled },
    ip,
  });
  return getCurrentConfig();
}

async function testCurrentConfig(adminId, question, ip = '') {
  // Delay the import: integrations/ai already imports this service for the active settings.
  const ai = require('../../integrations/ai');
  try {
    const result = await ai.testPrompt(question);
    await audit.record({
      actorId: adminId,
      action: 'ai.config.test',
      targetType: 'ai_config',
      targetId: 'current',
      meta: { success: true, model: result.model, promptChars: question.length, latencyMs: result.latencyMs },
      ip,
    });
    return result;
  } catch (err) {
    await audit.record({
      actorId: adminId,
      action: 'ai.config.test',
      targetType: 'ai_config',
      targetId: 'current',
      meta: { success: false, code: err.code ?? 'AI_CONFIG_TEST_FAILED', promptChars: question.length },
      ip,
    });
    throw err;
  }
}

async function updateCurrentConfig(adminId, input, ip = '') {
  const current = await getCurrentConfig();

  await AiServiceSettings.findByIdAndUpdate(
    'current',
    {
      $set: {
        model: input.model ?? current.model,
        maxPromptChars:
          input.limits?.maxPromptChars !== undefined
            ? input.limits.maxPromptChars
            : current.limits.maxPromptChars,
        maxOutputTokensPerRequest:
          input.limits?.maxOutputTokensPerRequest !== undefined
            ? input.limits.maxOutputTokensPerRequest
            : current.limits.maxOutputTokensPerRequest,
        updatedBy: adminId,
      },
      $setOnInsert: { createdBy: adminId },
    },
    { upsert: true, runValidators: true, new: true },
  );

  const updated = await getCurrentConfig();
  await audit.record({ actorId: adminId, action: 'ai.config.update', targetType: 'ai_config',
    targetId: 'current', meta: {
      before: { model: current.model, limits: current.limits },
      after: { model: updated.model, limits: updated.limits },
    }, ip });
  return updated;
}

module.exports = {
  create,
  listForOwner,
  listAll,
  getOwned,
  updateStatus,
  remove,
  getCurrentConfig,
  updateCurrentConfig,
  setFeatureEnabled,
  testCurrentConfig,
};
