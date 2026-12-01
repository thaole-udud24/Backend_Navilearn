const asyncHandler = require('../../utils/asyncHandler');
const ApiError = require('../../utils/ApiError');
const { noContent } = require('../../utils/response');
const StudentDocument = require('../student-document/student-document.model');
const StudentSubject = require('../student-subject/student-subject.model');
const { deletePermanently } = require('./learning-deletion.service');

function deleteOwned(kind, Model) {
  return asyncHandler(async (req, res) => {
    if (req.body?.confirm !== true) throw ApiError.badRequest('Cần xác nhận xóa vĩnh viễn');
    const item = await Model.findOne({ _id: req.params.id, owner: req.user.id }).select('_id');
    if (!item) throw ApiError.notFound('Không tìm thấy dữ liệu cần xóa');
    await deletePermanently(kind, item._id, req.user.id);
    return noContent(res);
  });
}

module.exports = {
  permanentRemoveDocument: deleteOwned('document', StudentDocument),
  permanentRemoveSubject: deleteOwned('subject', StudentSubject),
};
