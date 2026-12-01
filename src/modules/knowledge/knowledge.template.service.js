const ApiError = require('../../utils/ApiError');
const Concept = require('./knowledge.model');
const { analyzeStructure } = require('./knowledge.helpers');
const { Types } = require('mongoose');

// Admin tools for the shared sample structures: a top-level Concept (parentConcept = null) is a
// "môn học" and everything below it is the sample structure students can apply to their own course.

async function getRoot(rootId) {
  const root = await Concept.findOne({ _id: rootId, parentConcept: null });
  if (!root) throw ApiError.notFound('Không tìm thấy cấu trúc mẫu (môn học gốc)');
  return root;
}

/** Descendants of `rootId` (any status), loaded level by level. */
async function loadDescendants(rootId, { activeOnly = false } = {}) {
  const all = [];
  let frontier = [rootId];
  const seen = new Set([String(rootId)]);
  while (frontier.length) {
    const filter = { parentConcept: { $in: frontier } };
    if (activeOnly) filter.status = 'active';
    // eslint-disable-next-line no-await-in-loop
    const children = await Concept.find(filter).sort({ order: 1, createdAt: 1 });
    const fresh = children.filter((c) => !seen.has(String(c._id)));
    fresh.forEach((c) => seen.add(String(c._id)));
    all.push(...fresh);
    frontier = fresh.map((c) => c._id);
  }
  return all;
}

// UC-KNW-22
async function validateStructure(rootId) {
  const root = await getRoot(rootId);
  const nodes = await loadDescendants(root._id);
  return analyzeStructure(
    root._id,
    nodes.map((n) => ({
      id: n._id,
      parent: n.parentConcept,
      name: n.name,
      status: n.status,
      prerequisites: n.prerequisites,
    })),
  );
}

async function getStructure(rootId) {
  const root = await getRoot(rootId);
  return { root, nodes: await loadDescendants(root._id) };
}

// UC-KNW-17: copies the active part of a structure under a new top-level concept.
async function copyStructure(adminId, rootId, { name, targetId } = {}) {
  const root = await getRoot(rootId);
  const nodes = await loadDescendants(root._id, { activeOnly: true });
  const newName = (name || `${root.name} (bản sao)`).trim();
  if (!targetId && await Concept.findOne({ parentConcept: null, name: newName }).collation({ locale: 'vi', strength: 2 }).select('_id')) {
    throw ApiError.conflict('Đã có môn học gốc cùng tên', 'NAME_EXISTS');
  }

  const copy = targetId ? await getRoot(targetId) : await Concept.create({
    owner: adminId,
    name: newName,
    description: root.description,
    order: root.order,
    parentConcept: null,
    createdBy: String(adminId),
  });
  if (targetId && (String(copy._id) === String(root._id) || await Concept.exists({ parentConcept: copy._id }))) {
    throw ApiError.conflict('Hãy chọn một môn đích khác chưa có cấu trúc mẫu', 'TARGET_STRUCTURE_EXISTS');
  }

  const idMap = new Map([[String(root._id), copy._id]]);
  const created = [copy];
  // Parents are always created before their children because `nodes` is in breadth-first order.
  for (const node of nodes) {
    // eslint-disable-next-line no-await-in-loop
    const clone = await Concept.create({
      owner: adminId,
      name: node.name,
      description: node.description,
      order: node.order,
      parentConcept: idMap.get(String(node.parentConcept)),
      createdBy: String(adminId),
    });
    idMap.set(String(node._id), clone._id);
    created.push(clone);
  }

  // Relations are kept only between nodes inside the copied structure; links to other subjects are dropped.
  let relationsCopied = 0;
  let relationsDropped = 0;
  for (const node of nodes) {
    const remap = (ids) => ids.filter((id) => idMap.has(String(id))).map((id) => idMap.get(String(id)));
    const prerequisites = remap(node.prerequisites);
    const related = remap(node.related);
    relationsCopied += prerequisites.length + related.length;
    relationsDropped += node.prerequisites.length + node.related.length - prerequisites.length - related.length;
    if (prerequisites.length || related.length) {
      // eslint-disable-next-line no-await-in-loop
      await Concept.updateOne({ _id: idMap.get(String(node._id)) }, { $set: { prerequisites, related } });
    }
  }

  return { rootId: String(copy._id), name: copy.name, nodeCount: created.length - 1, relationsCopied, relationsDropped };
}

async function importStructure(adminId, rootId, { rows, validateOnly }) {
  const root = await getRoot(rootId);
  const known = new Map();
  const errors = [];
  rows.forEach((row, index) => {
    if (known.has(row.key)) errors.push({ row: index + 2, message: `Trùng mã ${row.key}` });
    else known.set(row.key, { ...row, row: index + 2, _id: new Types.ObjectId() });
  });
  const existing = await loadDescendants(root._id);
  const nodes = [...known.values()].map((row) => {
    const visited = new Set([row.key]);
    let parentKey = row.parent;
    while (parentKey) {
      if (visited.has(parentKey) || !known.has(parentKey)) {
        errors.push({ row: row.row, message: `Mã cấp cha ${parentKey} không hợp lệ hoặc tạo vòng lặp` });
        break;
      }
      visited.add(parentKey);
      parentKey = known.get(parentKey).parent;
    }
    const remap = (keys) => keys.flatMap((key) => {
      if (known.has(key)) return [known.get(key)._id];
      errors.push({ row: row.row, message: `Không tìm thấy mã kiến thức ${key}` });
      return [];
    });
    return {
      _id: row._id,
      owner: adminId,
      createdBy: String(adminId),
      name: row.name,
      description: row.description ?? '',
      order: row.order ?? row.row,
      parentConcept: known.get(row.parent)?._id ?? root._id,
      prerequisites: remap(row.prerequisites ?? []),
      related: remap(row.related ?? []),
      source: 'import',
      status: 'active',
    };
  });
  if (errors.length) return { valid: false, createdCount: 0, errors, warnings: [] };
  const report = analyzeStructure(root._id, [...existing, ...nodes].map((node) => ({
    id: node._id, parent: node.parentConcept, name: node.name, status: node.status, prerequisites: node.prerequisites,
  })));
  const issues = report.errors.map((issue) => ({ message: issue.message }));
  if (!report.valid || validateOnly) {
    return { valid: report.valid, createdCount: 0, errors: issues, warnings: report.warnings };
  }
  try {
    await Concept.insertMany(nodes, { ordered: true });
  } catch (error) {
    await Concept.deleteMany({ _id: { $in: nodes.map((node) => node._id) } });
    throw error;
  }
  return { valid: true, createdCount: nodes.length, errors: [], warnings: report.warnings };
}

// UC-KNW-19 (and restoring it): switches a whole structure, root included, between active and archived.
async function setStructureStatus(adminId, rootId, status) {
  const root = await getRoot(rootId);
  const nodes = await loadDescendants(root._id);
  const ids = [root._id, ...nodes.map((n) => n._id)];
  const { modifiedCount } = await Concept.updateMany(
    { _id: { $in: ids }, status: { $ne: status } },
    { $set: { status, updatedBy: String(adminId) } },
  );
  return { rootId: String(root._id), status, changedCount: modifiedCount };
}

module.exports = { validateStructure, getStructure, copyStructure, importStructure, setStructureStatus };
