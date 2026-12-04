const path = require('path');
const ApiError = require('../../utils/ApiError');
const env = require('../../config/env');
const { parsePagination, buildMeta } = require('../../utils/pagination');
const { STUDENT_DOCUMENT_MAX_PER_OWNER } = require('../../config/limits');
const StudentDocumentItem = require('./student-document.model');
const Concept = require('../knowledge/knowledge.model');
const { getDescendantIds } = require('../knowledge/knowledge.service');
const { resolveSubjectConceptIds } = require('../../shared/subjectFilter');
const { extractDocumentText } = require('./student-document.extract');
const StudentSubjectItem = require('../student-subject/student-subject.model');
const PersonalConcept = require('../knowledge/knowledge.personal.model');
const { classifyDocumentRole } = require('../../shared/classifyDocumentRole');
const { deletePermanently, hasSubjectDeletion } = require('../data-retention/learning-deletion.service');

const CHUNK_LENGTH = 1200;

function splitText(text) {
  const chunks = [];
  let remaining = text;
  while (remaining.length > CHUNK_LENGTH) {
    const boundary = remaining.lastIndexOf(' ', CHUNK_LENGTH);
    const end = boundary > 0 ? boundary : CHUNK_LENGTH;
    chunks.push(remaining.slice(0, end));
    remaining = remaining.slice(end).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

async function list(ownerId, query, requester) {
  const { page, limit, skip } = parsePagination(query);
  const subjectIds = await resolveSubjectConceptIds(query.subjectId, requester);
  const filter = {
    owner: ownerId,
    status: 'active',
    ...(query.documentRole ? { documentRole: query.documentRole } : {}),
  };
  if (query.contentSearch) {
    const terms = query.contentSearch.match(/[\p{L}\p{N}]+/gu);
    if (!terms) return { items: [], meta: buildMeta(page, limit, 0) };
    filter.processingStatus = 'READY';
    filter.$text = { $search: terms.join(' ') };
  }
  if (query.concept && subjectIds) {
    filter.concept = subjectIds.some((id) => String(id) === String(query.concept)) ? query.concept : null;
  } else if (query.concept) {
    filter.concept = query.concept;
  } else if (subjectIds) {
    filter.concept = { $in: subjectIds };
  }
  if (query.studentSubject) {
    const course = await findCourse(ownerId, query.studentSubject);
    filter.$or = [{ studentSubject: course._id }];
    if (course.concept) filter.$or.push({ studentSubject: null, concept: { $in: await getDescendantIds(course.concept) } });
  }
  const [items, total] = await Promise.all([
    StudentDocumentItem.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit)
      .populate([{ path: 'concept', select: 'name' }, { path: 'knowledgeNode', select: 'name level' }]),
    StudentDocumentItem.countDocuments(filter),
  ]);
  return { items, meta: buildMeta(page, limit, total) };
}

// Personal learning data (BR-02/BR-35): owner only, same precedent as wrong-item/planning.
async function getOwned(id, requesterId) {
  const item = await StudentDocumentItem.findById(id);
  if (!item) throw ApiError.notFound('Document not found');
  if (String(item.owner) !== String(requesterId)) throw ApiError.forbidden('Not the owner of this document');
  return item;
}

async function findCourse(owner, id) {
  const course = await StudentSubjectItem.findOne({ _id: id, owner, archivedAt: null });
  if (!course) throw ApiError.notFound('Môn học không tồn tại', 'SUBJECT_NOT_FOUND');
  return course;
}

async function validateNode(owner, subject, node) {
  if (node && (!subject || !(await PersonalConcept.exists({ _id: node, owner, studentSubject: subject, status: 'active' })))) {
    throw ApiError.badRequest('Kiến thức phải thuộc môn đã chọn', 'DOCUMENT_KNOWLEDGE_SCOPE');
  }
}

function limitError() {
  return ApiError.badRequest(`Tối đa ${STUDENT_DOCUMENT_MAX_PER_OWNER} tài liệu mỗi môn`, 'DOCUMENT_LIMIT_REACHED');
}

async function withQuotaSlot(owner, course, excludeId, save) {
  const max = STUDENT_DOCUMENT_MAX_PER_OWNER;
  const legacyCount = course.concept ? await StudentDocumentItem.countDocuments({
    owner, studentSubject: null, concept: { $in: await getDescendantIds(course.concept) }, status: 'active',
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  }) : 0;
  const activeSlots = await StudentDocumentItem.distinct('quotaSlot', { studentSubject: course._id, status: 'active' });
  if (legacyCount + activeSlots.length >= max) throw limitError();
  for (let slot = 1; slot <= max - legacyCount; slot += 1) {
    if (activeSlots.includes(slot)) continue;
    try {
      return await save(slot);
    } catch (error) {
      if (error.code !== 11000 || !error.keyPattern?.quotaSlot) throw error;
    }
  }
  throw limitError();
}

const courseDeleting = () => ApiError.conflict('Môn học đang được xóa vĩnh viễn', 'SUBJECT_DELETING');

async function confirmCreatedDocumentCourse(item) {
  // The deletion receipt is written before scanning documents. A write that overlapped
  // that scan must register its own cleanup so the deletion recovery job can retry it.
  if (item.studentSubject && await hasSubjectDeletion(item.owner, item.studentSubject)) {
    await deletePermanently('document', item._id, item.owner);
    throw courseDeleting();
  }
}

// `file` is the multer-saved file descriptor, already on disk by the time this runs
// (see student-document.routes.js) — mirrors asset.service.create.
async function create(ownerId, data, file) {
  const course = data.studentSubject ? await findCourse(ownerId, data.studentSubject) : null;
  await validateNode(ownerId, course?._id, data.knowledgeNode);
  const document = {
    owner: ownerId,
    title: data.title,
    // WP-10 (BR-N08.1): đoán vai trò từ tiêu đề khi sinh viên không chọn, thay vì luôn SUPPLEMENT.
    documentRole: data.documentRole || classifyDocumentRole(data.title),
    description: data.description ?? '',
    tags: data.tags ? [...new Set(data.tags)] : [],
    concept: course ? course.concept : data.concept || null,
    knowledgeNode: data.knowledgeNode || null,
    important: data.important ?? false,
    fileUrl: `/uploads/student-documents/${file.filename}`,
    originalName: file.originalname,
    mimeType: file.mimetype,
    sizeBytes: file.size,
    createdBy: ownerId,
  };
  if (course) {
    if (await hasSubjectDeletion(ownerId, course._id)) throw courseDeleting();
    return withQuotaSlot(ownerId, course, null, (quotaSlot) =>
      StudentDocumentItem.create({ ...document, studentSubject: course._id, quotaSlot }));
  }

  // Older upload clients use a catalog tag, or no tag at all.
  const activeCount = await StudentDocumentItem.countDocuments({ owner: ownerId, status: 'active' });
  if (activeCount >= STUDENT_DOCUMENT_MAX_PER_OWNER) throw limitError();
  return StudentDocumentItem.create(document);
}

async function update(id, requesterId, data) {
  const item = await getOwned(id, requesterId);
  if (item.status === 'removed') throw ApiError.notFound('Không tìm thấy tài liệu');
  const course = data.studentSubject ? await findCourse(requesterId, data.studentSubject) : null;
  if (course && item.studentSubject && String(item.studentSubject) !== String(course._id)) {
    throw ApiError.badRequest('Không thể chuyển tài liệu đã gắn môn');
  }
  const previousScope = { concept: item.concept ?? null, knowledgeNode: item.knowledgeNode ?? null };
  await validateNode(requesterId, course?._id ?? item.studentSubject, data.knowledgeNode);
  if (data.title !== undefined) item.title = data.title;
  if (data.documentRole !== undefined) item.documentRole = data.documentRole;
  if (data.description !== undefined) item.description = data.description;
  if (data.tags !== undefined) item.tags = [...new Set(data.tags)];
  if (data.important !== undefined) item.important = data.important;
  if (data.knowledgeNode !== undefined) item.knowledgeNode = data.knowledgeNode;
  const assigningCourse = course && !item.studentSubject;
  const conceptChanged = !item.studentSubject && data.concept !== undefined && String(item.concept) !== String(data.concept);
  if (assigningCourse || conceptChanged) {
    item.$where = { owner: item.owner, status: 'active', studentSubject: null };
    item.concept = assigningCourse ? course.concept : data.concept || null;
    // Update the AI proposal's scope even when the file itself did not change.
    item.set('documentAi', undefined);
    item.markModified('documentAi');
  }
  item.updatedBy = requesterId;
  try {
    if (assigningCourse) {
      if (await hasSubjectDeletion(requesterId, course._id)) throw courseDeleting();
      item.studentSubject = course._id;
      await withQuotaSlot(requesterId, course, item._id, (quotaSlot) => {
        item.quotaSlot = quotaSlot;
        return item.save();
      });
      if (await hasSubjectDeletion(requesterId, course._id)) {
        // Keep the pre-existing file if the deletion has not claimed it yet.
        await StudentDocumentItem.updateOne(
          { _id: item._id, owner: requesterId, studentSubject: course._id, status: 'active', deletedAt: null },
          { $set: { studentSubject: null, ...previousScope }, $unset: { quotaSlot: 1 } },
        );
        throw courseDeleting();
      }
    } else {
      await item.save();
    }
  } catch (error) {
    if (error.name === 'DocumentNotFoundError') throw ApiError.conflict('Tài liệu đã thay đổi. Hãy tải lại danh sách và thử lại.');
    throw error;
  }
  return item;
}

async function replaceVersion(id, requesterId, file) {
  const item = await getOwned(id, requesterId);
  const replaced = await StudentDocumentItem.findOneAndUpdate(
    { _id: id, owner: requesterId, status: 'active', fileUrl: item.fileUrl, updatedAt: item.updatedAt },
    {
      $unset: { documentAi: 1 },
      $push: {
        versions: {
          originalName: item.originalName,
          sizeBytes: item.sizeBytes,
          fileUrl: item.fileUrl,
          uploadedAt: item.uploadedAt ?? item.createdAt,
          processingStatus: item.processingStatus,
        },
      },
      $set: {
        originalName: file.originalname,
        fileUrl: `/uploads/student-documents/${file.filename}`,
        mimeType: file.mimetype,
        sizeBytes: file.size,
        uploadedAt: new Date(),
        processingStatus: 'UPLOADED',
        textChunks: [],
        extractedSummary: '',
        suggestedConcepts: [],
        detectedTopics: [],
        analyzedAt: null,
        updatedBy: requesterId,
      },
    },
    { new: true, runValidators: true },
  );
  if (!replaced) throw ApiError.conflict('Tài liệu đã thay đổi. Hãy tải lại danh sách và thử lại.');
  return replaced;
}

// B4 (BR-N10.5): không xóa tài liệu đang gắn vào mục tiêu active/paused của sinh viên.
async function assertNotInUseByGoal(ownerId, documentId) {
  const PlanningGoal = require('../planning/planning.goal.model');
  const goals = await PlanningGoal.find({
    owner: ownerId,
    documentIds: documentId,
    status: { $in: ['active', 'paused'] },
  }).select('title').lean();
  if (goals.length > 0) {
    throw new ApiError(
      409,
      'Tài liệu đã được sử dụng, không được phép xóa',
      'DOCUMENT_IN_USE',
      goals.map((g) => ({ message: g.title })),
    );
  }
}

// B5: BE chỉ soft-remove (ẩn khỏi danh sách), không xóa file — thông báo không được nói "vĩnh viễn".
async function remove(id, requesterId) {
  const item = await getOwned(id, requesterId);
  await assertNotInUseByGoal(requesterId, item._id);
  item.status = 'removed';
  item.updatedBy = requesterId;
  await item.save();
}

// v2.1 §4.5: Phân tích tài liệu (doc_analysis) — trích xuất từ khóa/chủ đề và gợi ý ánh xạ Concept.
async function analyzeDocument(id, requesterId, expectedFileUrl) {
  const item = await getOwned(id, requesterId);
  if (item.status === 'removed' || (expectedFileUrl && item.fileUrl !== expectedFileUrl)) {
    throw ApiError.conflict('Phiên bản tài liệu đã thay đổi.');
  }
  // A concurrent replacement must never receive results calculated from the old file.
  item.$where = { fileUrl: item.fileUrl, status: 'active' };
  item.processingStatus = 'EXTRACTING';

  let extracted = '';
  try {
    const filename = path.basename(item.fileUrl || '');
    const fullPath = path.resolve(env.STORAGE_UPLOAD_DIR, 'student-documents', filename);
    if (filename) extracted = await extractDocumentText(fullPath);
  } catch {
    // Missing, malformed, or password-protected files have no searchable text.
  }

  const combinedText = `${item.title || ''} ${item.description || ''} ${(item.tags || []).join(' ')} ${extracted}`.trim();
  if (!extracted) {
    item.processingStatus = 'FAILED_NO_TEXT';
    item.textChunks = [];
    item.extractedSummary = '';
    item.detectedTopics = [];
    item.suggestedConcepts = [];
    item.analyzedAt = new Date();
    await item.save();
    return item;
  }

  const lower = combinedText.toLowerCase();
  const concepts = await Concept.find({ status: 'active' }).select('name').limit(300).lean();
  const matched = concepts.filter((c) => {
    const name = (c.name || '').toLowerCase().trim();
    return name.length >= 3 && lower.includes(name);
  });

  const topics = [...new Set([...(item.tags || []), ...matched.map((m) => m.name)])].slice(0, 12);
  item.suggestedConcepts = matched.slice(0, 10).map((m) => m._id);
  item.detectedTopics = topics;
  item.extractedSummary = extracted.slice(0, 400);
  item.textChunks = splitText(extracted);
  item.processingStatus = 'READY';
  item.analyzedAt = new Date();
  item.updatedBy = requesterId;
  await item.save();
  return StudentDocumentItem.findById(item._id)
    .populate('concept', 'name')
    .populate('suggestedConcepts', 'name');
}

module.exports = { list, getOwned, create, confirmCreatedDocumentCourse, update, remove, analyzeDocument, replaceVersion };
