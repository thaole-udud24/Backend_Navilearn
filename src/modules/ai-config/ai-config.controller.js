const asyncHandler = require('../../utils/asyncHandler');
const { ok } = require('../../utils/response');
const service = require('./ai-config.service');
const analytics = require('./ai-analytics.service');
const operations = require('./ai-operations.service');

const getCurrentConfigCtrl = asyncHandler(async (_req, res) => {
  return ok(res, await service.getCurrentConfig());
});

const updateCurrentConfigCtrl = asyncHandler(async (req, res) => {
  const config = await service.updateCurrentConfig(req.user.id, req.body, req.ip);
  return ok(res, config, 'AI configuration updated');
});

const toggleFeatureCtrl = asyncHandler(async (req, res) => {
  const config = await service.setFeatureEnabled(req.user.id, req.params.feature, req.body.enabled, req.ip);
  return ok(res, config, 'AI feature updated');
});

const testCurrentConfigCtrl = asyncHandler(async (req, res) => {
  const result = await service.testCurrentConfig(req.user.id, req.body.question, req.ip);
  return ok(res, result, 'AI configuration test completed');
});

const usageCtrl = asyncHandler(async (req, res) => ok(res, await analytics.getUsage(req.query)));
const helpDistributionCtrl = asyncHandler(async (req, res) => ok(res, await analytics.getHelpDistribution(req.query)));
const reportsCtrl = asyncHandler(async (req, res) => {
  const { items, meta } = await operations.listReports(req.query);
  return ok(res, items, 'OK', meta);
});
const resolveReportCtrl = asyncHandler(async (req, res) => ok(res,
  await operations.resolveReport(req.params.id, req.user.id, req.body.note, req.ip)));
const serviceStatusCtrl = asyncHandler(async (_req, res) => ok(res, await operations.getServiceStatus()));
const reindexCtrl = asyncHandler(async (req, res) => ok(res,
  await operations.requestReindex(req.body, req.user.id, req.ip)));

module.exports = {
  getCurrentConfigCtrl,
  updateCurrentConfigCtrl,
  toggleFeatureCtrl,
  testCurrentConfigCtrl,
  usageCtrl,
  helpDistributionCtrl,
  reportsCtrl,
  resolveReportCtrl,
  serviceStatusCtrl,
  reindexCtrl,
};
