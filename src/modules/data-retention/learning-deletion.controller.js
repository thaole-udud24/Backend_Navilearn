const asyncHandler = require('../../utils/asyncHandler');
const ApiError = require('../../utils/ApiError');
const { noContent } = require('../../utils/response');
const StudentDocument = require('../student-document/student-document.model');
const StudentSubject = require('../student-subject/student-subject.model');
const { getDescendantIds } = require('../knowledge/knowledge.service');
const { deletePermanently } = require('./learning-deletion.service');

// D5 (BR-N10.5): không xóa vĩnh viễn môn học cá nhân khi còn mục tiêu ôn thi active/paused trên đó.
async function assertSubjectNotInUseByGoal(item) {
  if (!item.concept) return;
  const PlanningGoal = require('../planning/planning.goal.model');
  const concepts = { $in: await getDescendantIds(item.concept) };
  const inUse = await PlanningGoal.exists({
    owner: item.owner,
    $or: [{ concept: concepts }, { subjectId: concepts }],
    status: { $in: ['active', 'paused'] },
  });
  if (inUse) {
    throw ApiError.conflict(
      'Môn học còn mục tiêu đang hoạt động hoặc tạm dừng. Hãy đóng mục tiêu trong Lộ trình & mục tiêu trước khi xóa môn học.',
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
