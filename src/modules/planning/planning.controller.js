const asyncHandler = require('../../utils/asyncHandler');
const { ok, created, noContent } = require('../../utils/response');
const service = require('./planning.service');
const { buildProposal } = require('./build-proposal.service');
const adaptiveService = require('../adaptive/adaptive.service');
const aiRequestService = require('../ai-request/ai-request.service');

const createCtrl = asyncHandler(async (req, res) => {
  const item = await service.create(req.user.id, req.body);
  return created(res, item);
});

const listCtrl = asyncHandler(async (req, res) => {
  const { items, meta } = await service.listForOwner(req.user.id, req.query, req.user);
  return ok(res, items, 'OK', meta);
});

const listSessionsCtrl = asyncHandler(async (req, res) => {
  const sessions = await service.listSessions(req.user.id, req.query, undefined, req.user);
  return ok(res, sessions);
});

const getDailyPlanCtrl = asyncHandler(async (req, res) => {
  const plan = await service.getDailyPlan(req.user.id, req.query, req.user);
  return ok(res, plan);
});

const getDailyPlanRangeCtrl = asyncHandler(async (req, res) => {
  const days = await service.getDailyPlanRange(req.user.id, req.query, req.user);
  return ok(res, days);
});

const getCtrl = asyncHandler(async (req, res) => {
  const item = await service.getOwnedForResponse(req.params.id, req.user);
  return ok(res, item);
});

const confirmCtrl = asyncHandler(async (req, res) => {
  const item = await service.confirm(req.params.id, req.user, req.body);
  return ok(res, item, 'Plan confirmed');
});

// WP-12 (BR-N05.2).
const rejectCtrl = asyncHandler(async (req, res) => {
  const item = await service.reject(req.params.id, req.user, req.body);
  return ok(res, item, 'Đã từ chối đề xuất');
});

const removeCtrl = asyncHandler(async (req, res) => {
  await service.remove(req.params.id, req.user);
  return noContent(res);
});

const addSessionCtrl = asyncHandler(async (req, res) => {
  const item = await service.addSession(req.params.id, req.user, req.body);
  return created(res, item);
});

const updateSessionCtrl = asyncHandler(async (req, res) => {
  const item = await service.updateSession(req.params.id, req.params.sessionId, req.user, req.body);
  return ok(res, item, 'Session updated');
});

const removeSessionCtrl = asyncHandler(async (req, res) => {
  await service.removeSession(req.params.id, req.params.sessionId, req.user);
  return noContent(res);
});

const submitSessionQuizCtrl = asyncHandler(async (req, res) => {
  const result = await service.submitSessionQuiz(
    req.params.id,
    req.params.sessionId,
    req.user,
    req.body.answers,
  );
  return ok(res, result, 'Quiz graded');
});

const createGoalCtrl = asyncHandler(async (req, res) => {
  const goal = await service.createGoal(req.user.id, req.body);
  return created(res, goal);
});

const listGoalsCtrl = asyncHandler(async (req, res) => {
  const { items, meta } = await service.listGoals(req.user.id, req.query, req.user);
  return ok(res, items, 'OK', meta);
});

const getGoalCtrl = asyncHandler(async (req, res) => {
  const goal = await service.getOwnedGoal(req.params.id, req.user);
  return ok(res, goal);
});

const updateGoalCtrl = asyncHandler(async (req, res) => {
  const goal = await service.updateGoal(req.params.id, req.user, req.body);
  return ok(res, goal, 'Goal updated');
});

const removeGoalCtrl = asyncHandler(async (req, res) => {
  await service.removeGoal(req.params.id, req.user);
  return noContent(res);
});

const saveDraftGoalCtrl = asyncHandler(async (req, res) => {
  const goal = await service.saveDraftGoal(req.user.id, req.body);
  return ok(res, goal, 'Draft saved');
});

const getOpenDraftCtrl = asyncHandler(async (req, res) => {
  const goal = await service.getOpenDraft(req.user.id);
  return ok(res, goal);
});

const activateGoalCtrl = asyncHandler(async (req, res) => {
  const goal = await service.activateDraftGoal(req.user.id, req.params.id, req.body);
  return ok(res, goal, 'Goal activated');
});

const pauseGoalCtrl = asyncHandler(async (req, res) => {
  const goal = await service.pauseGoal(req.params.id, req.user, req.body);
  return ok(res, goal, 'Goal paused');
});

const resumeGoalCtrl = asyncHandler(async (req, res) => {
  const goal = await service.resumeGoal(req.params.id, req.user);
  return ok(res, goal, 'Goal resumed');
});

const closeGoalCtrl = asyncHandler(async (req, res) => {
  const goal = await service.closeGoal(req.params.id, req.user, req.body);
  return ok(res, goal, 'Goal closed');
});

const archiveGoalCtrl = asyncHandler(async (req, res) => {
  const goal = await service.archiveGoal(req.params.id, req.user);
  return ok(res, goal, 'Goal archived');
});

// WP-14 (BR-N06.3): hoàn tác một lượt tự-dời-lịch.
const undoRescheduleCtrl = asyncHandler(async (req, res) => {
  const plan = await adaptiveService.undoReschedule(req.user.id, req.params.id);
  return ok(res, plan, 'Đã hoàn tác dời lịch');
});

// WP-11 (BR-N04): một đường tạo đề xuất — có thể gọi AI bên trong (nhánh không có mẫu khớp) nên
// vẫn cần Idempotency-Key như các endpoint sinh AI khác.
const createProposalCtrl = asyncHandler(async (req, res) => {
  const { payload, reused } = await aiRequestService.run(
    req.user.id,
    req.get('Idempotency-Key'),
    'build_proposal',
    () => buildProposal(req.user.id, req.params.id),
  );
  return created(res, payload, reused ? 'Đề xuất đã có từ trước' : 'Đã tạo đề xuất lộ trình');
});

module.exports = {
  createCtrl,
  listCtrl,
  listSessionsCtrl,
  getDailyPlanCtrl,
  getDailyPlanRangeCtrl,
  getCtrl,
  confirmCtrl,
  rejectCtrl,
  addSessionCtrl,
  updateSessionCtrl,
  submitSessionQuizCtrl,
  removeSessionCtrl,
  removeCtrl,
  createGoalCtrl,
  listGoalsCtrl,
  getGoalCtrl,
  updateGoalCtrl,
  removeGoalCtrl,
  saveDraftGoalCtrl,
  getOpenDraftCtrl,
  activateGoalCtrl,
  pauseGoalCtrl,
  resumeGoalCtrl,
  closeGoalCtrl,
  archiveGoalCtrl,
  createProposalCtrl,
  undoRescheduleCtrl,
};
