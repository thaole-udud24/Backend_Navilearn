const ApiError = require('../utils/ApiError');
const { ROLES } = require('./roles');
const Concept = require('../modules/knowledge/knowledge.model');
const StudentSubjectItem = require('../modules/student-subject/student-subject.model');
const knowledgeService = require('../modules/knowledge/knowledge.service');

async function findRootConceptId(concept) {
  let current = concept;
  const visited = new Set([String(current._id)]);
  while (current && current.parentConcept) {
    const parentId = String(current.parentConcept);
    if (visited.has(parentId)) break;
    visited.add(parentId);
    // eslint-disable-next-line no-await-in-loop
    current = await Concept.findById(parentId).select('_id parentConcept').lean();
  }
  return current?._id ?? concept._id;
}

/**
 * Validates `subjectId` and returns all descendant Concept IDs (including the subject itself).
 * For students, enforces that the root subject is in their enrolled `StudentSubjectItem` list.
 * Returns `null` when `subjectId` is omitted/empty ("Tất cả môn học").
 */
async function resolveSubjectConceptIds(subjectId, requester) {
  if (!subjectId) return null;
  const subject = await Concept.findOne({ _id: subjectId, status: 'active' })
    .select('_id parentConcept')
    .lean();

  if (!subject) {
    // Self-declared subject ("môn cá nhân", ST-01): it has no catalog Concept at all — `subjectId`
    // is then the student's own StudentSubjectItem id. It has no descendant knowledge tree either,
    // so it resolves to just itself; ownership IS the enrollment check (no other student can pass
    // someone else's custom-subject id here).
    const custom = await StudentSubjectItem.findOne({
      _id: subjectId,
      owner: requester?.id,
      concept: null,
      archivedAt: null,
    }).select('_id').lean();
    if (!custom) throw ApiError.notFound('Môn học không tồn tại', 'SUBJECT_NOT_FOUND');
    return [custom._id];
  }

  if (requester?.role === ROLES.STUDENT) {
    const rootId = subject.parentConcept ? await findRootConceptId(subject) : subject._id;
    const enrolled = await StudentSubjectItem.exists({ owner: requester.id, concept: rootId, archivedAt: null });
    if (!enrolled) {
      throw ApiError.forbidden('Bạn không có quyền truy cập môn học này', 'SUBJECT_FORBIDDEN');
    }
  }

  return knowledgeService.getDescendantIds(subject._id);
}

module.exports = { resolveSubjectConceptIds };
