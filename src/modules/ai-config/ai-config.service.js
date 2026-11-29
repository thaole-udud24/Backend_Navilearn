const ApiError = require('../../utils/ApiError');
const { parsePagination, buildMeta } = require('../../utils/pagination');
const AiConfigItem = require('./ai-config.model');
const { ROLES } = require('../../shared/roles');
const env = require('../../config/env');
const AiServiceSettings = require('./ai-config.settings.model');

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
    limits: {
      requestsPerStudentPerDay: null,
      maxPromptChars: saved?.maxPromptChars ?? null,
      maxOutputTokensPerRequest: saved?.maxOutputTokensPerRequest ?? null,
    },
    updatedAt: saved?.updatedAt ?? null,
  };
}

async function updateCurrentConfig(adminId, input) {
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

  return getCurrentConfig();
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
};
