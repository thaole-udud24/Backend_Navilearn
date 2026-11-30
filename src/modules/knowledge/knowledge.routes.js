const express = require('express');
const multer = require('multer');
const ApiError = require('../../utils/ApiError');
const authenticate = require('../../middlewares/authenticate');
const authorize = require('../../middlewares/authorize');
const validate = require('../../middlewares/validate');
const { ROLES } = require('../../shared/roles');
const {
  createSchema,
  updateSchema,
  updateStatusSchema,
  listQuerySchema,
  idParamsSchema,
  importSchema,
  copyStructureSchema,
  importStructureSchema,
} = require('./knowledge.validation');
const ctrl = require('./knowledge.controller');

const router = express.Router();
const readUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } }).single('file');

router.use(authenticate);
router.get('/export', authorize(ROLES.ADMIN), ctrl.exportCtrl);
router.post('/import', authorize(ROLES.ADMIN), validate(importSchema), ctrl.importCtrl);
router.get('/', validate(listQuerySchema, 'query'), ctrl.listCtrl);
router.post('/', authorize(ROLES.ADMIN), validate(createSchema), ctrl.createCtrl);
router.get('/subject/:id/graph', validate(idParamsSchema, 'params'), ctrl.subjectGraphCtrl);
router.get('/:id', validate(idParamsSchema, 'params'), ctrl.getCtrl);
router.patch(
  '/:id',
  authorize(ROLES.ADMIN),
  validate(idParamsSchema, 'params'),
  validate(updateSchema),
  ctrl.updateCtrl,
);
router.patch(
  '/:id/status',
  authorize(ROLES.ADMIN),
  validate(idParamsSchema, 'params'),
  validate(updateStatusSchema),
  ctrl.updateStatusCtrl,
);
// Sample structures (a top-level concept and everything below it): admin tools.
router.get('/:id/validate', authorize(ROLES.ADMIN), validate(idParamsSchema, 'params'), ctrl.validateStructureCtrl);
router.get('/:id/structure', authorize(ROLES.ADMIN), validate(idParamsSchema, 'params'), ctrl.getStructureCtrl);
router.post('/:id/structure/read-xlsx', authorize(ROLES.ADMIN), validate(idParamsSchema, 'params'),
  (req, res, next) => readUpload(req, res, (error) => next(error ? ApiError.badRequest('Tệp XLSX tối đa 2 MB') : undefined)),
  ctrl.readStructureXlsxCtrl);
router.post('/:id/structure/import', authorize(ROLES.ADMIN), validate(idParamsSchema, 'params'),
  validate(importStructureSchema), ctrl.importStructureCtrl);
router.post(
  '/:id/copy',
  authorize(ROLES.ADMIN),
  validate(idParamsSchema, 'params'),
  validate(copyStructureSchema),
  ctrl.copyStructureCtrl,
);
router.post('/:id/deactivate-tree', authorize(ROLES.ADMIN), validate(idParamsSchema, 'params'), ctrl.deactivateStructureCtrl);
router.post('/:id/restore-tree', authorize(ROLES.ADMIN), validate(idParamsSchema, 'params'), ctrl.restoreStructureCtrl);
router.delete('/:id', authorize(ROLES.ADMIN), validate(idParamsSchema, 'params'), ctrl.removeCtrl);

module.exports = router;
