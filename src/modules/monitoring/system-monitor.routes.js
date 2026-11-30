const express = require('express');
const authenticate = require('../../middlewares/authenticate');
const authorize = require('../../middlewares/authorize');
const validate = require('../../middlewares/validate');
const { ROLES } = require('../../shared/roles');
const { ok } = require('../../utils/response');
const asyncHandler = require('../../utils/asyncHandler');
const v = require('./system-monitor.validation');
const service = require('./system-monitor.service');

const router = express.Router();
router.use(authenticate, authorize(ROLES.ADMIN));

router.get('/health', asyncHandler(async (_req, res) => ok(res, await service.health())));
router.get('/logs', validate(v.logQuery, 'query'), asyncHandler(async (req, res) => {
  const { items, meta } = await service.logs(req.query);
  return ok(res, items, 'OK', meta);
}));
router.get('/logs/export', validate(v.logQuery, 'query'), asyncHandler(async (req, res) => {
  const csv = await service.exportLogs(req.query);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="system-logs.csv"');
  return res.send(`\uFEFF${csv}`);
}));
router.get('/metrics', asyncHandler(async (_req, res) => ok(res, await service.metrics())));
router.get('/thresholds', asyncHandler(async (_req, res) => ok(res, await service.getThresholds())));
router.put('/thresholds', validate(v.thresholdBody), asyncHandler(async (req, res) =>
  ok(res, await service.setThresholds(req.user.id, req.body, req.ip)),
));
router.get('/alerts', asyncHandler(async (_req, res) => ok(res, await service.refreshAlerts())));
router.patch('/alerts/:id/acknowledge', validate(v.alertParams, 'params'), asyncHandler(async (req, res) =>
  ok(res, await service.acknowledgeAlert(req.params.id, req.user.id, req.ip)),
));
router.get('/audit-logs', validate(v.logQuery, 'query'), asyncHandler(async (req, res) => {
  const { items, meta } = await service.auditLogs(req.query);
  return ok(res, items, 'OK', meta);
}));
router.get('/config-history', validate(v.logQuery, 'query'), asyncHandler(async (req, res) => {
  const { items, meta } = await service.auditLogs(req.query, true);
  return ok(res, items, 'OK', meta);
}));

module.exports = router;
