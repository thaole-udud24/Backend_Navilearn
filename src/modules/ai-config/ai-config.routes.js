const express = require('express');
const authenticate = require('../../middlewares/authenticate');
const authorize = require('../../middlewares/authorize');
const validate = require('../../middlewares/validate');
const { ROLES } = require('../../shared/roles');
const {
  createSchema,
  updateStatusSchema,
  listQuerySchema,
  idParamsSchema,
  updateCurrentConfigSchema,
  featureParamsSchema,
  toggleFeatureSchema,
  testCurrentConfigSchema,
  analyticsQuerySchema,
} = require('./ai-config.validation');
const ctrl = require('./ai-config.controller');

const router = express.Router();

router.use(authenticate);
router.get('/', validate(listQuerySchema, 'query'), ctrl.listCtrl);
router.post('/', authorize(ROLES.STUDENT), validate(createSchema), ctrl.createCtrl);
router.get('/current', authorize(ROLES.ADMIN), ctrl.getCurrentConfigCtrl);
router.patch(
  '/current',
  authorize(ROLES.ADMIN),
  validate(updateCurrentConfigSchema),
  ctrl.updateCurrentConfigCtrl,
);
router.patch(
  '/current/features/:feature',
  authorize(ROLES.ADMIN),
  validate(featureParamsSchema, 'params'),
  validate(toggleFeatureSchema),
  ctrl.toggleFeatureCtrl,
);
router.post(
  '/current/test',
  authorize(ROLES.ADMIN),
  validate(testCurrentConfigSchema),
  ctrl.testCurrentConfigCtrl,
);
router.get('/usage', authorize(ROLES.ADMIN), validate(analyticsQuerySchema, 'query'), ctrl.usageCtrl);
router.get('/help-distribution', authorize(ROLES.ADMIN), validate(analyticsQuerySchema, 'query'), ctrl.helpDistributionCtrl);
router.get('/:id', validate(idParamsSchema, 'params'), ctrl.getCtrl);
router.patch(
  '/:id/status',
  authorize(ROLES.ADMIN),
  validate(idParamsSchema, 'params'),
  validate(updateStatusSchema),
  ctrl.updateStatusCtrl,
);
router.delete('/:id', validate(idParamsSchema, 'params'), ctrl.removeCtrl);

module.exports = router;
