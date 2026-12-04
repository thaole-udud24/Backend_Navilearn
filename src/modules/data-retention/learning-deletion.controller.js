const asyncHandler = require('../../utils/asyncHandler');
const ApiError = require('../../utils/ApiError');
const { noContent } = require('../../utils/response');
const StudentDocument = require('../student-document/student-document.model');
const StudentSubject = require('../student-subject/student-subject.model');
const { deletePermanently } = require('./learning-deletion.service');

// D5 (BR-N10.5): không xóa vĩnh viễn môn học cá nhân khi còn mục tiêu ôn thi active/paused trên đó.
async function assertSubjectNotInUseByGoal(item) {
  if (!item.concept) return;
  const PlanningGoal = require('../planning/planning.goal.model');
  const inUse = await PlanningGoal.exists({
    owner: item.owner,
    concept: item.concept,
    status: { $in: ['active', 'paused'] },
  });
  if (inUse) {
    throw ApiError.conflict(
      'Môn học đang có mục tiêu ôn thi đang hoạt động, không được phép xóa',
      'SUBJECT_IN_USE',
    );
  }
}

function deleteOwned(kind, Model) {
  return asyncHandler(async (req, res) => {
    if (req.body?.confirm !== true) throw ApiError.badRequest('Cần xác nhận xóa vĩnh viễn');
    const item = await Model.findOne({ _id: req.params.id, owner: req.user.id }).select('_id owner concept');
    if (!item) throw ApiError.notFound('Không tìm thấy dữ liệu cần xóa');
    if (kind === 'subject') await assertSubjectNotInUseByGoal(item);
    await deletePermanently(kind, item._id, req.user.id);
    return noContent(res);
  });
}

module.exports = {
  permanentRemoveDocument: deleteOwned('document', StudentDocument),
  permanentRemoveSubject: deleteOwned('subject', StudentSubject),
};
