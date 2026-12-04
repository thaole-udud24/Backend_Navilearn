const express = require('express');
const authenticate = require('../../middlewares/authenticate');
const authorize = require('../../middlewares/authorize');
const validate = require('../../middlewares/validate');
const { ROLES } = require('../../shared/roles');
const { ok, created } = require('../../utils/response');
const asyncHandler = require('../../utils/asyncHandler');
const v = require('./backup.validation');
const service = require('./backup.service');

const router = express.Router();
router.use(authenticate, authorize(ROLES.ADMIN));

router.get('/backups', validate(v.listQuery, 'query'), asyncHandler(async (req, res) => {
  const { items, meta } = await service.listBackups(req.query);
  return ok(res, items, 'OK', meta);
}));
router.post('/backups', asyncHandler(async (req, res) =>
  created(res, await service.createBackup(req.user.id, req.ip)),
));
router.get('/backups/expired-count', asyncHandler(async (_req, res) =>
  ok(res, { count: await service.countExpired() }),
));
router.post('/backups/cleanup', asyncHandler(async (req, res) =>
  ok(res, await service.deleteExpired(req.user.id, req.ip)),
));
router.post('/backups/:id/restore', validate(v.idParams, 'params'), asyncHandler(async (req, res) =>
  ok(res, await service.restoreBackup(req.params.id, req.user.id, req.ip)),
));
router.get('/policy', asyncHandler(async (_req, res) => ok(res, await service.getPolicy())));
router.put('/policy', validate(v.policyBody), asyncHandler(async (req, res) =>
  ok(res, await service.updatePolicy(req.user.id, req.body, req.ip)),
));
router.get('/storage', asyncHandler(async (_req, res) => ok(res, await service.storage())));
router.get('/integrity', validate(v.listQuery, 'query'), asyncHandler(async (req, res) =>
  ok(res, await service.checkIntegrity(req.query)),
));

module.exports = router;
