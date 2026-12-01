const express = require('express');
const authenticate = require('../../middlewares/authenticate');
const authorize = require('../../middlewares/authorize');
const validate = require('../../middlewares/validate');
const asyncHandler = require('../../utils/asyncHandler');
const { ok, created, noContent } = require('../../utils/response');
const { ROLES } = require('../../shared/roles');
const service = require('./admin-analytics.service');
const { toExcel, toPdf } = require('./admin-analytics.export');
const { getRiskHistory } = require('./risk-snapshot.service');
const { rangeSchema, riskRangeSchema, comparisonSchema, createSchema, listSchema, idSchema, exportSchema } = require('./admin-analytics.validation');

const router = express.Router();
router.use(authenticate, authorize(ROLES.ADMIN));

router.get('/subjects', asyncHandler(async (_req, res) => ok(res, await service.listSubjects())));
router.get('/risk', validate(riskRangeSchema, 'query'), asyncHandler(async (req, res) => ok(res, await getRiskHistory(req.query))));
router.get('/snapshot', validate(rangeSchema, 'query'), asyncHandler(async (req, res) => ok(res, await service.getSnapshot(req.query))));
router.get('/compare', validate(comparisonSchema, 'query'), asyncHandler(async (req, res) => ok(res, await service.compare(req.query))));
router.get('/reports', validate(listSchema, 'query'), asyncHandler(async (req, res) => {
  const { items, meta } = await service.listReports(req.query);
  return ok(res, items, 'OK', meta);
}));
router.post('/reports', validate(createSchema), asyncHandler(async (req, res) =>
  created(res, await service.createReport(req.body, req.user.id, req.ip))));
router.get('/reports/:id', validate(idSchema, 'params'), asyncHandler(async (req, res) =>
  ok(res, await service.getReport(req.params.id))));
router.delete('/reports/:id', validate(idSchema, 'params'), asyncHandler(async (req, res) => {
  await service.deleteReport(req.params.id, req.user.id, req.ip);
  return noContent(res);
}));
router.get('/reports/:id/export', validate(idSchema, 'params'), validate(exportSchema, 'query'), asyncHandler(async (req, res) => {
  const report = await service.getReport(req.params.id);
  const format = req.query.format;
  const content = await (format === 'xlsx' ? toExcel(report) : toPdf(report));
  res.type(format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf');
  res.attachment(`navilearn-report-${req.params.id}.${format}`);
  return res.send(Buffer.from(content));
}));

module.exports = router;
