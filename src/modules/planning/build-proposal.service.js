const ApiError = require('../../utils/ApiError');
const PlanTemplateItem = require('../plan-template/plan-template.model');
const planTemplateService = require('../plan-template/plan-template.service');
const planningService = require('./planning.service');
const businessRuleService = require('../business-rule/business-rule.service');

// WP-11 (BR-N04): MỘT đường tạo đề xuất, hệ thống tự quyết — sinh viên không chọn "cách tạo".
// Bước 1: có mẫu `published` khớp phạm vi (`subjectId`/`scopeKnowledgeIds`) → dùng mẫu làm khung
// (source = template, tái dùng plan-template.apply() đã có — co giãn fitToBudget của WP-09 chạy
// bên trong apply() khi có goalId, đúng dây chuyền cũ).
// Bước 2: không có mẫu khớp → AI sinh (source = ai, tái dùng ai-assist.generateStudyPlan()).
// shortcut: "độ phủ phạm vi" rút gọn thành "có mẫu nào match concept nằm trong scope" (nhị phân)
// thay vì tính % phủ như đặc tả đầy đủ — đổi khi có đối chiếu nội dung template ↔ knowledge thật.
async function buildProposal(ownerId, goalId) {
  const goal = await planningService.getOwnedGoal(goalId, { id: ownerId });
  const scopeIds = (goal.scopeKnowledgeIds?.length ? goal.scopeKnowledgeIds : [goal.subjectId || goal.concept])
    .filter(Boolean)
    .map(String);

  const candidates = await PlanTemplateItem.find({
    status: 'published',
    concept: { $in: scopeIds },
  }).sort({ updatedAt: -1 });

  if (candidates.length > 0) {
    const template = candidates[0];
    const plan = await planTemplateService.apply(ownerId, template._id, goalId);
    return { ...plan, source: 'template', templateId: template._id };
  }

  // Không có mẫu khớp → rớt sang AI; AI lỗi thì để nguyên lỗi nổi lên (BR-N04.5 "rớt về mẫu gần
  // nhất" chỉ áp dụng khi ĐÃ có ứng viên mẫu — ở đây không có mẫu nào để rớt về, nên không có gì
  // che giấu lỗi AI bằng dữ liệu giả).
  const aiAssistService = require('../ai-assist/ai-assist.service');
  const { plan, valid } = await aiAssistService.generateStudyPlan(ownerId, goalId);
  if (!valid) {
    // BR-N14: AI lỗi/không hợp lệ và không có mẫu nào → để sinh viên tự chọn thủ công từ cây
    // kiến thức thay vì âm thầm nhận một lộ trình được chia đều, vô nghĩa về nội dung.
    throw ApiError.badRequest(
      'Không tìm được mẫu phù hợp và AI chưa tạo được lộ trình hợp lệ — hãy tự chọn bài/kiến thức theo cách thủ công',
      'NO_TEMPLATE_AND_AI_INVALID',
    );
  }
  return { ...plan, source: 'ai' };
}

module.exports = { buildProposal };
