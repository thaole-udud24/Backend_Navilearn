const ApiError = require('../../utils/ApiError');
const { parsePagination, buildMeta } = require('../../utils/pagination');
const StudentSubjectItem = require('./student-subject.model');
const Concept = require('../knowledge/knowledge.model');

function duplicateSubject(data) {
  return ApiError.conflict(data.concept ? 'Bạn đã thêm môn học này rồi' : 'Bạn đã có môn học cùng tên rồi', 'ALREADY_ADDED');
}

async function getAvailableIdentity(owner, { concept, customTitle }, excludeId) {
  const title = customTitle?.trim();
  if (!concept && !title) return undefined;

  const match = concept ? { concept } : {
    concept: null,
    customTitle: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
  };
  await StudentSubjectItem.init();
  // Match pre-existing entries as well as those written with a unique identity key.
  if (await StudentSubjectItem.findOne({ owner, ...match, ...(excludeId ? { _id: { $ne: excludeId } } : {}) })) {
    throw duplicateSubject({ concept });
  }
  return concept ? `catalog:${String(concept).toLowerCase()}` : `custom:${title.toLowerCase()}`;
}

async function saveWithIdentity(data, write) {
  try {
    return await write();
  } catch (error) {
    if (error.code === 11000 && error.keyPattern?.identityKey) throw duplicateSubject(data);
    throw error;
  }
}

// Only a top-level Concept (no parent) stands in for "môn học" — picking a Chapter/Topic/Concept
// further down the tree would make "Khoá học của tôi" show chapters instead of subjects.
async function assertTopLevelConcept(conceptId) {
  const concept = await Concept.findOne({ _id: conceptId, status: 'active' });
  if (!concept) throw ApiError.badRequest('Concept not found', 'CONCEPT_NOT_FOUND');
  if (concept.parentConcept) {
    throw ApiError.badRequest(
      'Chỉ có thể chọn khái niệm gốc (môn học) — không phải chương/chủ đề con',
      'NOT_TOP_LEVEL_CONCEPT',
    );
  }
  return concept;
}

async function create(ownerId, data) {
  if (data.concept) await assertTopLevelConcept(data.concept);
  const identityKey = await getAvailableIdentity(ownerId, data);
  return saveWithIdentity(data, () => StudentSubjectItem.create({
    owner: ownerId,
    createdBy: ownerId,
    concept: data.concept,
    customTitle: data.customTitle,
    customDescription: data.customDescription,
    customColor: data.customColor,
    identityKey,
  }));
}

async function listForOwner(ownerId, query) {
  const { page, limit, skip } = parsePagination(query);
  const filter = { owner: ownerId, deletedAt: null, archivedAt: query.status === 'archived' ? { $ne: null } : null };
  const [items, total] = await Promise.all([
    StudentSubjectItem.find(filter)
      .sort({ pinned: -1, displayOrder: 1, createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate('concept', 'name description'),
    StudentSubjectItem.countDocuments(filter),
  ]);
  return { items, meta: buildMeta(page, limit, total) };
}

// Non-paginated list for the Global Subject Filter dropdown (excludes soft-deleted by default plugin).
async function listAllForOwner(ownerId) {
  return StudentSubjectItem.find({ owner: ownerId, archivedAt: null })
    .sort({ pinned: -1, displayOrder: 1, createdAt: -1 })
    .populate('concept', 'name description status');
}

// "Đã xóa gần đây" (ST-01 restore): soft-deleted items, newest first. The softDelete plugin excludes
// deletedAt:null-only queries by default, so `deletedAt: { $ne: null }` opts back in explicitly.
async function listTrash(ownerId, query) {
  const { page, limit, skip } = parsePagination(query);
  const filter = { owner: ownerId, deletedAt: { $ne: null } };
  const [items, total] = await Promise.all([
    StudentSubjectItem.find(filter)
      .sort({ deletedAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate('concept', 'name description'),
    StudentSubjectItem.countDocuments(filter),
  ]);
  return { items, meta: buildMeta(page, limit, total) };
}

async function getOwned(id, requester) {
  const item = await StudentSubjectItem.findById(id);
  if (!item) throw ApiError.notFound('Subject not found');
  if (String(item.owner) !== String(requester.id)) throw ApiError.forbidden('Not the owner of this subject');
  return item;
}

// Soft-deleted items are excluded by the default find(), so look them up with deletedAt unset explicitly.
async function getOwnedDeleted(id, requester) {
  const item = await StudentSubjectItem.findOne({ _id: id, deletedAt: { $ne: null } });
  if (!item) throw ApiError.notFound('Subject not found');
  if (String(item.owner) !== String(requester.id)) throw ApiError.forbidden('Not the owner of this subject');
  return item;
}

async function restore(id, requester) {
  const item = await getOwnedDeleted(id, requester);
  item.identityKey = await getAvailableIdentity(requester.id, item, item._id);
  item.deletedAt = null;
  item.updatedBy = requester.id;
  await saveWithIdentity(item, () => item.save());
  return item;
}

async function update(id, requester, { archived, ...data }) {
  const item = await getOwned(id, requester);
  if (!item.concept && data.customTitle && data.customTitle.trim().toLowerCase() !== item.customTitle?.trim().toLowerCase()) {
    item.identityKey = await getAvailableIdentity(requester.id, data, item._id);
  }
  if (archived !== undefined) item.archivedAt = archived ? item.archivedAt ?? new Date() : null;
  Object.assign(item, data, { updatedBy: requester.id });
  await saveWithIdentity(item, () => item.save());
  return item;
}

async function remove(id, requester) {
  const item = await getOwned(id, requester);
  await item.softDelete();
}

module.exports = { create, listForOwner, listAllForOwner, listTrash, getOwned, update, remove, restore };
