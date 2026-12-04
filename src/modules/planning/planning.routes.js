const express = require('express');
const authenticate = require('../../middlewares/authenticate');
const authorize = require('../../middlewares/authorize');
const validate = require('../../middlewares/validate');
const { ROLES } = require('../../shared/roles');
const {
  createSchema,
  sessionSchema,
  updateSessionSchema,
  goalSchema,
  updateGoalSchema,
  listQuerySchema,
  sessionsQuerySchema,
  dailyQuerySchema,
  dailyRangeQuerySchema,
  idParamsSchema,
  sessionParamsSchema,
  submitQuizSchema,
  draftGoalSchema,
  activateGoalSchema,
  pauseGoalSchema,
  closeGoalSchema,
  confirmPlanSchema,
  rejectPlanSchema,
} = require('./planning.validation');
const ctrl = require('./planning.controller');

const router = express.Router();

// Personal learning data (BR-02/BR-35): student-only, admin has no access.
router.use(authenticate, authorize(ROLES.STUDENT));
// Goals (PLN-03): declared before '/:id' so '/goals' is not read as a plan id.
// Draft wizard routes declared before '/goals/:id' so 'draft' isn't read as a goal id.
router.post('/goals/draft', validate(draftGoalSchema), ctrl.saveDraftGoalCtrl);
router.get('/goals/draft', ctrl.getOpenDraftCtrl);
router.post(
  '/goals/:id/activate',
  validate(idParamsSchema, 'params'),
  validate(activateGoalSchema),
  ctrl.activateGoalCtrl,
);
router.patch(
  '/goals/:id/pause',
  validate(idParamsSchema, 'params'),
  validate(pauseGoalSchema),
  ctrl.pauseGoalCtrl,
);
router.patch('/goals/:id/resume', validate(idParamsSchema, 'params'), ctrl.resumeGoalCtrl);
router.patch(
  '/goals/:id/close',
  validate(idParamsSchema, 'params'),
  validate(closeGoalSchema),
  ctrl.closeGoalCtrl,
);
router.patch('/goals/:id/archive', validate(idParamsSchema, 'params'), ctrl.archiveGoalCtrl);
// WP-11 (BR-N04): một đường tạo đề xuất duy nhất.
router.post('/goals/:id/proposals', validate(idParamsSchema, 'params'), ctrl.createProposalCtrl);
// WP-14 (BR-N06.3).
router.post('/:id/undo-reschedule', validate(idParamsSchema, 'params'), ctrl.undoRescheduleCtrl);
router.post('/goals', validate(goalSchema), ctrl.createGoalCtrl);
router.get('/goals', validate(listQuerySchema, 'query'), ctrl.listGoalsCtrl);
router.get('/goals/:id', validate(idParamsSchema, 'params'), ctrl.getGoalCtrl);
router.patch(
  '/goals/:id',
  validate(idParamsSchema, 'params'),
  validate(updateGoalSchema),
  ctrl.updateGoalCtrl,
);
router.delete('/goals/:id', validate(idParamsSchema, 'params'), ctrl.removeGoalCtrl);


// Sessions view (PLN-01/02): declared before '/:id' so 'sessions' is not read as a plan id.
router.get('/sessions', validate(sessionsQuerySchema, 'query'), ctrl.listSessionsCtrl);

// "Kế hoạch ngày" (B8 "Hôm nay"), declared before '/:id' for the same reason as '/sessions'.
router.get('/today', ctrl.getDailyPlanCtrl);
router.get('/daily', validate(dailyQuerySchema, 'query'), ctrl.getDailyPlanCtrl);
router.get('/daily-range', validate(dailyRangeQuerySchema, 'query'), ctrl.getDailyPlanRangeCtrl);

router.get('/', validate(listQuerySchema, 'query'), ctrl.listCtrl);
router.post('/', validate(createSchema), ctrl.createCtrl);
router.get('/:id', validate(idParamsSchema, 'params'), ctrl.getCtrl);
router.patch(
  '/:id/confirm',
  validate(idParamsSchema, 'params'),
  validate(confirmPlanSchema),
  ctrl.confirmCtrl,
);
router.patch(
  '/:id/reject',
  validate(idParamsSchema, 'params'),
  validate(rejectPlanSchema),
  ctrl.rejectCtrl,
);
router.post(
  '/:id/sessions',
  validate(idParamsSchema, 'params'),
  validate(sessionSchema),
  ctrl.addSessionCtrl,
);
router.patch(
  '/:id/sessions/:sessionId',
  validate(sessionParamsSchema, 'params'),
  validate(updateSessionSchema),
  ctrl.updateSessionCtrl,
);
router.post(
  '/:id/sessions/:sessionId/quiz',
  validate(sessionParamsSchema, 'params'),
  validate(submitQuizSchema),
  ctrl.submitSessionQuizCtrl,
);
router.delete('/:id/sessions/:sessionId', validate(sessionParamsSchema, 'params'), ctrl.removeSessionCtrl);

router.delete('/:id', validate(idParamsSchema, 'params'), ctrl.removeCtrl);

module.exports = router;
