const express = require('express');
const { z } = require('zod');
const authenticate = require('../../middlewares/authenticate');
const authorize = require('../../middlewares/authorize');
const validate = require('../../middlewares/validate');
const { ROLES } = require('../../shared/roles');
const {
  subjectQuerySchema,
  volumeQuerySchema,
  topMissedQuerySchema,
  exportQuerySchema,
} = require('./admin-insights.validation');
const ctrl = require('./admin-insights.controller');
const { dashboardOverview } = require('./dashboard-overview.service');
const { ok } = require('../../utils/response');
const asyncHandler = require('../../utils/asyncHandler');

// Cross-student report dashboard (B7 "Báo cáo") — admin only, read-only aggregates over existing
// collections (mastery, assessment, wrong-item, knowledge). No model of its own.
const router = express.Router();

router.use(authenticate, authorize(ROLES.ADMIN));

// Literal path before any future '/:id' so it is never captured by a param route.
router.get('/export', validate(exportQuerySchema, 'query'), ctrl.exportCtrl);
router.get('/subjects', ctrl.subjectsCtrl);
router.get('/learning-effectiveness', validate(subjectQuerySchema, 'query'), ctrl.learningEffectivenessCtrl);
router.get('/volume', validate(volumeQuerySchema, 'query'), ctrl.volumeCtrl);
const activeUsersQuery = z.object({
  days: z.enum(['7', '30', '90']).optional(),
  unit: z.enum(['day', 'week', 'month']).optional(),
});
router.get('/active-users', validate(activeUsersQuery, 'query'), ctrl.activeUsersCtrl);
router.get('/overview', validate(activeUsersQuery, 'query'), asyncHandler(async (req, res) =>
  ok(res, await dashboardOverview(Number(req.query.days ?? 30)))));
router.get('/top-missed-questions', validate(topMissedQuerySchema, 'query'), ctrl.topMissedCtrl);

module.exports = router;
