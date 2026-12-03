const ApiError = require('../../utils/ApiError');
const { parsePagination, buildMeta } = require('../../utils/pagination');
const importBulk = require('../../utils/importBulk');
const Concept = require('./knowledge.model');
const { ROLES } = require('../../shared/roles');
const { createSchema } = require('./knowledge.validation');

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A concept cannot relate to itself, and the hierarchy (parent) must stay a tree — never a cycle a
// tree-rendering UI could spin on forever. Academic relations (prerequisites/related) are checked
// for existence only: they're a DAG across the whole bank, not just this concept's own subtree.
async function assertConceptsExist(ids) {
  if (!ids || !ids.length) return;
  const unique = [...new Set(ids.map(String))];
  const count = await Concept.countDocuments({ _id: { $in: unique } });
  if (count !== unique.length)
    throw ApiError.badRequest('Một hoặc nhiều kiến thức liên quan không tồn tại', 'INVALID_RELATION');
}

async function assertNoParentCycle(id, parentId) {
  let cursor = parentId;
  const seen = new Set();
  while (cursor) {
    if (String(cursor) === String(id))
      throw ApiError.badRequest('Quan hệ cha-con tạo thành vòng lặp', 'PARENT_CYCLE');
    if (seen.has(String(cursor))) break;
    seen.add(String(cursor));
    const node = await Concept.findById(cursor).select('parentConcept');
    cursor = node ? node.parentConcept : null;
  }
}

// Prerequisites form a DAG across the whole bank, not a tree — a concept can have several, and
// several concepts can share one — so unlike parentConcept this needs a real graph search: does
// any of the new prerequisites already depend (directly or transitively) on `id` itself?
async function assertNoPrerequisiteCycle(id, prerequisiteIds) {
  const visiting = [...new Set(prerequisiteIds.map(String))];
  const seen = new Set();
  while (visiting.length) {
    const cursor = visiting.pop();
    if (cursor === String(id))
      throw ApiError.badRequest('Quan hệ tiên quyết tạo thành vòng lặp', 'PREREQUISITE_CYCLE');
    if (seen.has(cursor)) continue;
    seen.add(cursor);
    const node = await Concept.findById(cursor).select('prerequisites');
    (node?.prerequisites ?? []).forEach((p) => visiting.push(String(p)));
  }
}

async function validateRelations(id, data) {
  if (data.parentConcept !== undefined && data.parentConcept !== null) {
    if (id && String(data.parentConcept) === String(id)) {
      throw ApiError.badRequest('Kiến thức không thể là cha của chính nó', 'SELF_PARENT');
    }
    const parentConcept = await Concept.findById(data.parentConcept);
    if (!parentConcept) throw ApiError.badRequest('Không tìm thấy kiến thức cha', 'INVALID_RELATION');
    if (id) await assertNoParentCycle(id, data.parentConcept);
  }
  if (data.prerequisites) {
    if (id && data.prerequisites.some((p) => String(p) === String(id))) {
      throw ApiError.badRequest('Kiến thức không thể là tiên quyết của chính nó', 'SELF_RELATION');
    }
    await assertConceptsExist(data.prerequisites);
    if (id) await assertNoPrerequisiteCycle(id, data.prerequisites);
  }
  if (data.related) {
    if (id && data.related.some((p) => String(p) === String(id))) {
      throw ApiError.badRequest('Kiến thức không thể liên quan tới chính nó', 'SELF_RELATION');
    }
    await assertConceptsExist(data.related);
  }
}

// Siblings (same parentConcept) must not share a name — case-insensitive, trimmed — or the tree UI
// shows two indistinguishable nodes under the same parent.
async function assertNoDuplicateName(id, parentConcept, name) {
  if (!name) return;
  const filter = {
    parentConcept: parentConcept ?? null,
    name: { $regex: `^${escapeRegex(name.trim())}$`, $options: 'i' },
    deletedAt: null,
  };
  if (id) filter._id = { $ne: id };
  const dup = await Concept.findOne(filter);
  if (dup) throw ApiError.conflict('Đã tồn tại kiến thức cùng tên trong cùng cấp', 'DUPLICATE_NAME');
}

async function create(ownerId, data) {
  await validateRelations(null, data);
  await assertNoDuplicateName(null, data.parentConcept, data.name);
  return Concept.create({ owner: ownerId, createdBy: ownerId, ...data });
}

// Concepts are shared content: every authenticated user sees the same list (students default to active only).
async function list(query, requester) {
  const { page, limit, skip } = parsePagination(query);
  // Non-admins are always forced to 'active', ignoring any status they ask for — only admins may
  // pass their own status filter (or none, to see every status).
  const filter =
    requester.role === ROLES.ADMIN ? (query.status ? { status: query.status } : {}) : { status: 'active' };
  if (query.parentConcept !== undefined) {
    filter.parentConcept = query.parentConcept === 'null' ? null : query.parentConcept;
  }
  if (query.q) filter.name = { $regex: escapeRegex(query.q), $options: 'i' };
  // `find()` auto-excludes soft-deleted docs (see softDelete.plugin's pre(/^find/) hook), but that
  // hook never fires for countDocuments — without this, the "Tổng số" badge would still count
  // every soft-deleted Concept forever.
  filter.deletedAt = null;
  const [items, total] = await Promise.all([
    Concept.find(filter)
      .sort({ order: 1, createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate('parentConcept', 'name'),
    Concept.countDocuments(filter),
  ]);
  return { items, meta: buildMeta(page, limit, total) };
}

async function getById(id) {
  const item = await Concept.findById(id)
    .populate('parentConcept', 'name')
    .populate('prerequisites', 'name')
    .populate('related', 'name');
  if (!item) throw ApiError.notFound('Concept not found');
  return item;
}

async function updateStatus(id, requesterId, status) {
  const item = await getById(id);
  item.status = status;
  item.updatedBy = requesterId;
  await item.save();
  return item;
}

async function update(id, requesterId, data) {
  await validateRelations(id, data);
  const item = await getById(id);
  const nextParent = data.parentConcept !== undefined ? data.parentConcept : item.parentConcept;
  await assertNoDuplicateName(id, nextParent, data.name ?? item.name);
  const nameChanged = data.name !== undefined && data.name !== item.name;
  Object.assign(item, data, { updatedBy: requesterId });
  await item.save();
  if (nameChanged) {
    // SUBJ-04: lazy require — planning.service already requires this module, so a top-level
    // require here would be circular.
    await require('../planning/planning.service').refreshAutoNamesForConcept(id);
  }
  return item;
}

async function remove(id) {
  const item = await getById(id);
  // Soft-deleting a concept other concepts still point to would silently null out their relation
  // on the next read, so refuse instead of leaving the tree/graph with a dangling reference.
  const referencedBy = await Concept.countDocuments({
    $or: [{ parentConcept: id }, { prerequisites: id }, { related: id }],
  });
  if (referencedBy > 0) {
    throw ApiError.conflict(
      'Không thể xoá: còn kiến thức khác đang tham chiếu tới mục này (quan hệ cha-con hoặc tiên quyết/liên quan)',
    );
  }
  await item.softDelete();
}

async function importBulkConcepts(ownerId, rows) {
  // Provenance is set by the import pipeline itself, not whatever a row happens to claim.
  return importBulk(rows, {
    schema: createSchema,
    create: (data) => create(ownerId, { ...data, source: 'import' }),
  });
}

async function exportAll() {
  return Concept.find({}).sort({ order: 1, createdAt: -1 }).limit(1000);
}

// Knowledge Graph canvas (Admin Kho tri thức, Student Bản đồ tri thức, Learning Path Builder) needs
// every *leaf* concept under a subject in one call — prerequisites are a DAG that freely crosses
// chapter/topic boundaries (see NaviLearn_Knowledge_Seed_6_Mon.md §C), so a canvas fed only one
// parentConcept level at a time can never render those cross-branch edges; it was rendering
// chapters (which carry no real prerequisites) instead of concepts, which is why the graph
// collapsed into a single disconnected line. A "leaf" here means "has no children of its own" —
// chapters and topics are pure containers, never prerequisite endpoints themselves.
async function getSubjectGraph(subjectId) {
  const subject = await Concept.findOne({ _id: subjectId, parentConcept: null, status: 'active' });
  if (!subject) throw ApiError.notFound('Subject not found');

  const allIds = [subject._id];
  let frontier = [subject._id];
  while (frontier.length) {
    const children = await Concept.find(
      { parentConcept: { $in: frontier }, status: 'active' },
      '_id',
    );
    frontier = children.map((c) => c._id);
    allIds.push(...frontier);
  }

  const parentIds = new Set(
    (await Concept.find({ parentConcept: { $in: allIds } }, 'parentConcept')).map((c) =>
      String(c.parentConcept),
    ),
  );
  const leafIds = allIds.filter((id) => !parentIds.has(String(id)));

  // Populate parentConcept (the "topic" a leaf sits under) so the canvas can color/group leaves by
  // their real topic cluster — never a fabricated grouping.
  return Concept.find({ _id: { $in: leafIds }, status: 'active' })
    .sort({ order: 1 })
    .populate('parentConcept', 'name');
}

// A root concept ("môn học") plus every node under it — used wherever something is scoped to a
// whole subject but needs to validate against content tagged at the deeper Chapter/Topic/Concept
// level (e.g. plan-template's assertStepQuestionsValid), since real questions are never tagged at
// the root itself.
async function getDescendantIds(conceptId) {
  const allIds = [conceptId];
  let frontier = [conceptId];
  while (frontier.length) {
    // eslint-disable-next-line no-await-in-loop
    const children = await Concept.find({ parentConcept: { $in: frontier } }, '_id');
    frontier = children.map((c) => c._id);
    allIds.push(...frontier);
  }
  return allIds;
}

// Leaf-only descendant ids under ANY concept (not just a Subject root like getSubjectGraph) — same
// "has no children of its own" definition, generalized for callers that need the real bottom-of-tree
// Concept set under an arbitrary scope: AI plan generation's per-session leaf tagging, and a plan's
// real curriculum-coverage % against its goal's subject (planning.service.computeCoverage).
async function getDescendantLeafIds(conceptId) {
  const allIds = await getDescendantIds(conceptId);
  const parentIds = new Set(
    (await Concept.find({ parentConcept: { $in: allIds } }, 'parentConcept')).map((c) =>
      String(c.parentConcept),
    ),
  );
  return allIds.filter((id) => !parentIds.has(String(id)));
}

module.exports = {
  create,
  list,
  getById,
  update,
  updateStatus,
  getDescendantIds,
  getDescendantLeafIds,
  remove,
  importBulk: importBulkConcepts,
  exportAll,
  getSubjectGraph,
};
