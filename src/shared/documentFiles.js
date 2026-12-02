const path = require('node:path');
const env = require('../config/env');
const ApiError = require('../utils/ApiError');
const { ok } = require('../utils/response');
const { extractDocumentText } = require('../modules/student-document/student-document.extract');

function getFilePath(folder, fileUrl) {
  const prefix = `/uploads/${folder}/`;
  const filename = fileUrl?.startsWith(prefix) ? fileUrl.slice(prefix.length) : '';
  if (!filename || path.basename(filename) !== filename || /[\\/:]/.test(filename) || /^\.{1,2}$/.test(filename)) {
    throw ApiError.notFound('Không tìm thấy tệp');
  }
  return path.resolve(env.STORAGE_UPLOAD_DIR, folder, filename);
}

function downloadDocument(res, next, folder, item) {
  const filename = getFilePath(folder, item.fileUrl);
  res.setHeader('Cache-Control', 'private, no-store');
  res.download(filename, item.originalName || path.basename(filename), (error) => {
    if (error) next(error.status === 404 ? ApiError.notFound('Không tìm thấy tệp') : error);
  });
}

async function previewDocument(res, folder, item) {
  const filename = getFilePath(folder, item.fileUrl);
  let text;
  try {
    text = await extractDocumentText(filename);
  } catch (error) {
    if (error.code === 'ENOENT') throw ApiError.notFound('Không tìm thấy tệp');
    throw ApiError.badRequest('Không đọc được nội dung tệp', 'PREVIEW_UNAVAILABLE');
  }
  res.setHeader('Cache-Control', 'private, no-store');
  return ok(res, { text });
}

module.exports = { downloadDocument, previewDocument };
