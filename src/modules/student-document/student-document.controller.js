const ApiError = require('../../utils/ApiError');
const asyncHandler = require('../../utils/asyncHandler');
const { ok, created, noContent } = require('../../utils/response');
const service = require('./student-document.service');
const fs = require('fs');
const { downloadDocument, previewDocument } = require('../../shared/documentFiles');

async function analyzeSavedFile(req, item) {
  // The upload is already saved. Keep it available for manual retry if processing fails.
  try {
    return (await service.analyzeDocument(String(item._id), req.user.id, item.fileUrl)) ?? item;
  } catch (error) {
    req.log?.warn({ err: error, documentId: item._id }, 'Could not analyze uploaded document');
    return item;
  }
}

const listCtrl = asyncHandler(async (req, res) => {
  const { items, meta } = await service.list(req.user.id, req.query, req.user);
  return ok(res, items, 'OK', meta);
});

const getCtrl = asyncHandler(async (req, res) => {
  const item = await service.getOwned(req.params.id, req.user.id);
  return ok(res, item);
});

const downloadCtrl = asyncHandler(async (req, res, next) => {
  const item = await service.getOwned(req.params.id, req.user.id);
  if (item.status !== 'active') throw ApiError.notFound('Không tìm thấy tài liệu');
  return downloadDocument(res, next, 'student-documents', item);
});

const previewCtrl = asyncHandler(async (req, res) => {
  const item = await service.getOwned(req.params.id, req.user.id);
  if (item.status !== 'active') throw ApiError.notFound('Không tìm thấy tài liệu');
  return previewDocument(res, 'student-documents', item);
});

const createCtrl = asyncHandler(async (req, res) => {
  if (!req.file) throw ApiError.badRequest('Thiếu tệp tải lên', 'FILE_REQUIRED');
  let item;
  try {
    item = await service.create(req.user.id, req.body, req.file);
  } catch (error) {
    await fs.promises.unlink(req.file.path).catch((cleanupError) => {
      req.log?.warn({ err: cleanupError }, 'Could not clean up rejected upload');
    });
    throw error;
  }
  return created(res, await analyzeSavedFile(req, item), 'Đã tải lên tài liệu');
});

const updateCtrl = asyncHandler(async (req, res) => {
  const item = await service.update(req.params.id, req.user.id, req.body);
  return ok(res, item, 'Đã cập nhật tài liệu');
});

const removeCtrl = asyncHandler(async (req, res) => {
  await service.remove(req.params.id, req.user.id);
  return noContent(res);
});

const analyzeCtrl = asyncHandler(async (req, res) => {
  const item = await service.analyzeDocument(req.params.id, req.user.id);
  return ok(res, item, 'Đã phân tích tài liệu');
});

const replaceVersionCtrl = asyncHandler(async (req, res) => {
  if (!req.file) throw ApiError.badRequest('Thiếu tệp tải lên', 'FILE_REQUIRED');
  let item;
  try {
    item = await service.replaceVersion(req.params.id, req.user.id, req.file);
  } catch (error) {
    await fs.promises.unlink(req.file.path).catch((cleanupError) => {
      req.log?.warn({ err: cleanupError }, 'Could not clean up rejected replacement');
    });
    throw error;
  }
  return ok(res, await analyzeSavedFile(req, item));
});

module.exports = {
  listCtrl, getCtrl, downloadCtrl, previewCtrl, createCtrl, updateCtrl, removeCtrl, analyzeCtrl, replaceVersionCtrl,
};
