const ApiError = require('../../utils/ApiError');
const { parsePagination, buildMeta } = require('../../utils/pagination');
const audit = require('../../shared/audit-log');
const env = require('../../config/env');
const AiAssist = require('../ai-assist/ai-assist.model');
const AiUsage = require('../../integrations/ai/usage.model');
const StudentDocument = require('../student-document/student-document.model');
const Asset = require('../asset/asset.model');
const Concept = require('../knowledge/knowledge.model');
const { getCurrentConfig } = require('./ai-config.service');

async function listReports(query) {
  const { page, limit, skip } = parsePagination(query);
  const filter = { reported: true, deletedAt: null };
  if (query.status === 'resolved') filter.reportStatus = 'resolved';
  if (query.status === 'open') filter.reportStatus = { $ne: 'resolved' };
  const [items, total] = await Promise.all([
    AiAssist.find(filter).sort({ reportedAt: -1 }).skip(skip).limit(limit)
      .select('owner kind prompt response sources rating reportReason reportedAt reportStatus resolutionNote resolvedAt resolvedBy createdAt').lean(),
    AiAssist.countDocuments(filter),
  ]);
  return { items: items.map((item) => ({ ...item, reportStatus: item.reportStatus || 'open' })), meta: buildMeta(page, limit, total) };
}

async function resolveReport(id, adminId, note, ip) {
  const item = await AiAssist.findOneAndUpdate(
    { _id: id, reported: true, deletedAt: null, reportStatus: { $ne: 'resolved' } },
    { $set: { reportStatus: 'resolved', resolutionNote: note, resolvedAt: new Date(), resolvedBy: adminId, updatedBy: adminId } },
    { new: true, runValidators: true },
  );
  if (!item) throw ApiError.notFound('Không tìm thấy báo cáo đang mở');
  await audit.record({ actorId: adminId, action: 'ai.report.resolve', targetType: 'ai_assist', targetId: id,
    meta: { note }, ip });
  return item;
}

const indexed = { $and: [
  { $eq: ['$documentAi.fileUrl', '$fileUrl'] },
  { $eq: ['$documentAi.embeddingModel', env.GEMINI_EMBEDDING_MODEL] },
  { $gt: [{ $size: { $ifNull: ['$documentAi.chunks', []] } }, 0] },
  { $lte: [{ $ifNull: ['$aiReindexRequestedAt', new Date(0)] }, { $ifNull: ['$documentAi.indexedAt', new Date(0)] }] },
] };

async function indexCounts(Model, scope) {
  const [total, ready, failed] = await Promise.all([
    Model.countDocuments(scope),
    Model.countDocuments({ ...scope, $expr: indexed }),
    Model.countDocuments({ ...scope, 'documentAi.failed': true }),
  ]);
  return { total, indexed: ready, pending: total - ready, failed };
}

async function getServiceStatus() {
  const [config, lastUsage, personal, shared] = await Promise.all([
    getCurrentConfig(),
    AiUsage.findOne().sort({ createdAt: -1 }).select('success createdAt feature model').lean(),
    indexCounts(StudentDocument, { status: 'active', processingStatus: 'READY', 'textChunks.0': { $exists: true } }),
    indexCounts(Asset, { status: 'active', studentVisible: true }),
  ]);
  return { provider: config.provider, model: config.model, mode: config.mode,
    apiKeyConfigured: config.apiKeyConfigured, documentAnalysisEnabled: config.features.doc_analysis,
    lastUsage, index: { personal, shared }, checkedAt: new Date() };
}

async function requestReindex(input, adminId, ip) {
  const config = await getCurrentConfig();
  if (!config.apiKeyConfigured || !config.features.doc_analysis) {
    throw new ApiError(503, 'Dịch vụ lập chỉ mục tài liệu chưa sẵn sàng', 'DOCUMENT_INDEX_UNAVAILABLE');
  }
  const scope = input.scope;
  const Model = scope === 'personal' ? StudentDocument : Asset;
  let concepts;
  if (input.conceptId) {
    const rows = await Concept.find({ deletedAt: null }).select('_id parentConcept').lean();
    const byId = new Map(rows.map((row) => [String(row._id), row]));
    const subject = byId.get(input.conceptId);
    if (!subject || subject.parentConcept) throw ApiError.notFound('Không tìm thấy môn học');
    const rootOf = (row) => {
      const seen = new Set();
      let current = row;
      while (current?.parentConcept && !seen.has(String(current._id))) {
        seen.add(String(current._id));
        current = byId.get(String(current.parentConcept));
      }
      return current;
    };
    concepts = rows.filter((row) => String(rootOf(row)?._id) === input.conceptId).map((row) => row._id);
  }
  const filter = { status: 'active', ...(scope === 'shared' ? { studentVisible: true } : {}),
    ...(input.documentId ? { _id: input.documentId } : { concept: { $in: concepts } }),
    ...(scope === 'personal' ? { processingStatus: 'READY', 'textChunks.0': { $exists: true } } : {}),
  };
  const result = await Model.updateMany(filter, { $set: { aiReindexRequestedAt: new Date() } }, { timestamps: false });
  if (!result.matchedCount) throw ApiError.notFound('Không tìm thấy tài liệu có thể lập chỉ mục');
  await audit.record({ actorId: adminId, action: 'ai.document.reindex', targetType: scope === 'personal' ? 'student_document' : 'asset',
    targetId: input.documentId || input.conceptId, meta: { scope, count: result.matchedCount }, ip });
  return { queued: result.matchedCount, scope, documentId: input.documentId || null, conceptId: input.conceptId || null };
}

module.exports = { listReports, resolveReport, getServiceStatus, requestReindex };
