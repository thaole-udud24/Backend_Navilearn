const asyncHandler = require('../../utils/asyncHandler');
const { ok, created, noContent } = require('../../utils/response');
const service = require('./ai-assist.service');
const aiRequestService = require('../ai-request/ai-request.service');

// WP-05 / BR-N02.1: mọi endpoint sinh nội dung AI do người dùng kích hoạt bắt buộc Idempotency-Key.
function idempotencyKeyOf(req) {
  return req.get('Idempotency-Key');
}

const generateQuestionCtrl = asyncHandler(async (req, res) => {
  const { payload, reused } = await aiRequestService.run(
    req.user.id,
    idempotencyKeyOf(req),
    'generate_question',
    () => service.generateQuestion(req.user.id, req.body),
  );
  return ok(res, payload, reused ? 'Draft question already generated' : 'Draft question generated');
});

const practiceQuestionCtrl = asyncHandler(async (req, res) => {
  const { payload, reused } = await aiRequestService.run(
    req.user.id,
    idempotencyKeyOf(req),
    'practice_question',
    () => service.practiceQuestion(req.user.id, req.body),
  );
  return ok(res, payload, reused ? 'Practice question already generated' : 'Practice question generated');
});

const askCtrl = asyncHandler(async (req, res) => {
  const result = await service.askWithSource(req.user.id, req.body);
  return ok(res, result);
});

const explainWrongCtrl = asyncHandler(async (req, res) => {
  const result = await service.explainWrong(req.user.id, req.body);
  return ok(res, result);
});

const essayFeedbackCtrl = asyncHandler(async (req, res) => {
  const result = await service.essayFeedback(req.user.id, req.body);
  return ok(res, result);
});

const generatePlanCtrl = asyncHandler(async (req, res) => {
  const { payload, reused } = await aiRequestService.run(
    req.user.id,
    idempotencyKeyOf(req),
    'generate_plan',
    () => service.generateStudyPlan(req.user.id, req.body.goalId),
  );
  return created(res, payload, reused ? 'Study plan already proposed' : 'Study plan proposed');
});

const generateConceptCtrl = asyncHandler(async (req, res) => {
  const { payload, reused } = await aiRequestService.run(
    req.user.id,
    idempotencyKeyOf(req),
    'generate_concept',
    () => service.generateConceptDraft(req.user.id, req.body),
  );
  return ok(res, payload, reused ? 'Concept draft already generated' : 'Concept draft generated');
});

const generateTemplateCtrl = asyncHandler(async (req, res) => {
  const { payload, reused } = await aiRequestService.run(
    req.user.id,
    idempotencyKeyOf(req),
    'generate_template',
    () => service.generateTemplateDraft(req.user.id, req.body),
  );
  return ok(res, payload, reused ? 'Plan template draft already generated' : 'Plan template draft generated');
});

const adminOverviewCtrl = asyncHandler(async (req, res) => {
  const overview = await service.adminOverview();
  return ok(res, overview);
});

// A5 "Review Workspace".
const listQuestionDraftsCtrl = asyncHandler(async (req, res) => {
  const drafts = await service.listQuestionDrafts(req.query);
  return ok(res, drafts);
});

const rejectQuestionDraftCtrl = asyncHandler(async (req, res) => {
  await service.rejectQuestionDraft(req.params.id, req.user.id);
  return noContent(res);
});

const listCtrl = asyncHandler(async (req, res) => {
  const { items, meta } = await service.list(req.user.id, req.query, req.user);
  return ok(res, items, 'OK', meta);
});

const getCtrl = asyncHandler(async (req, res) => {
  const item = await service.getOwned(req.params.id, req.user.id);
  return ok(res, item);
});

const removeCtrl = asyncHandler(async (req, res) => {
  await service.removeOwned(req.params.id, req.user.id);
  return noContent(res);
});

const removeAllCtrl = asyncHandler(async (req, res) => {
  const result = await service.removeAllOwned(req.user.id);
  return ok(res, result);
});

const rateCtrl = asyncHandler(async (req, res) => {
  const item = await service.rate(req.params.id, req.user.id, req.body);
  return ok(res, item, 'Rating saved');
});

const reportCtrl = asyncHandler(async (req, res) => {
  const item = await service.report(req.params.id, req.user.id, req.body);
  return created(res, item, 'Report submitted');
});

module.exports = {
  adminOverviewCtrl,
  listQuestionDraftsCtrl,
  rejectQuestionDraftCtrl,
  generateQuestionCtrl,
  practiceQuestionCtrl,
  askCtrl,
  explainWrongCtrl,
  essayFeedbackCtrl,
  generatePlanCtrl,
  generateConceptCtrl,
  generateTemplateCtrl,
  listCtrl,
  getCtrl,
  removeCtrl,
  removeAllCtrl,
  rateCtrl,
  reportCtrl,
};
