const express = require('express');
const asyncHandler = require('../../utils/asyncHandler');
const { ok } = require('../../utils/response');
const { getAnalysis } = require('./document-ai.service');
const authenticate = require('../../middlewares/authenticate');
const authorize = require('../../middlewares/authorize');
const validate = require('../../middlewares/validate');
const { ROLES } = require('../../shared/roles');
const { createDocumentUploader, validateUploadedBody } = require('../../shared/documentUpload');
const { createSchema, updateSchema, listQuerySchema, idParamsSchema } = require('./student-document.validation');
const ctrl = require('./student-document.controller');

const uploadDocument = createDocumentUploader('student-documents').single('file');

const router = express.Router();
const { permanentRemoveDocument } = require('../data-retention/learning-deletion.controller');

// Personal learning data (BR-02/BR-35): student-only, owner-scoped (see getOwned in service) —
// a student can never see or manage another student's documents, admin gets no access either.
router.use(authenticate, authorize(ROLES.STUDENT));

router.get('/', validate(listQuerySchema, 'query'), ctrl.listCtrl);
router.get('/:id', validate(idParamsSchema, 'params'), ctrl.getCtrl);
router.get('/:id/file', validate(idParamsSchema, 'params'), ctrl.downloadCtrl);
router.get('/:id/preview', validate(idParamsSchema, 'params'), ctrl.previewCtrl);
router.post('/', uploadDocument, validateUploadedBody(createSchema), ctrl.createCtrl);
router.post('/:id/analyze', validate(idParamsSchema, 'params'), ctrl.analyzeCtrl);
router.get('/:id/analysis', validate(idParamsSchema, 'params'),
  asyncHandler(async (req, res) => ok(res, await getAnalysis(req.params.id, req.user.id))));
router.post('/:id/versions', validate(idParamsSchema, 'params'), uploadDocument, ctrl.replaceVersionCtrl);
router.patch('/:id', validate(idParamsSchema, 'params'), validate(updateSchema), ctrl.updateCtrl);
router.delete('/:id', validate(idParamsSchema, 'params'), ctrl.removeCtrl);
router.post('/:id/permanent-delete', validate(idParamsSchema, 'params'), permanentRemoveDocument);

module.exports = router;
