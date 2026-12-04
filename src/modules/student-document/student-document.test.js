jest.mock('./student-document.model');
jest.mock('../planning/planning.goal.model', () => ({ find: jest.fn(() => ({ select: () => ({ lean: () => [] }) })) }));
jest.mock('../knowledge/knowledge.model');
jest.mock('../knowledge/knowledge.service', () => ({ getDescendantIds: jest.fn() }));
jest.mock('../student-subject/student-subject.model');
jest.mock('./student-document.extract');
jest.mock('../data-retention/learning-deletion.service', () => ({
  deletePermanently: jest.fn(),
  hasSubjectDeletion: jest.fn(),
}));

describe('replacement processing', () => {
  const service = require('./student-document.service');
  const { replaceVersionCtrl } = require('./student-document.controller');

  afterEach(() => jest.restoreAllMocks());

  it.each(['READY', 'UPLOADED'])('returns %s after the replacement is saved', async (processingStatus) => {
    const req = { params: { id: 'd1' }, user: { id: 'student1' }, file: { filename: 'new.pdf' } };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();
    const saved = { _id: 'd1', fileUrl: '/uploads/student-documents/new.pdf', processingStatus: 'UPLOADED' };
    const replace = jest.spyOn(service, 'replaceVersion').mockResolvedValue(saved);
    const analyze = jest.spyOn(service, 'analyzeDocument');
    if (processingStatus === 'READY') analyze.mockResolvedValue({ ...saved, processingStatus });
    else analyze.mockRejectedValue(new Error('Processing failed'));

    await replaceVersionCtrl(req, res, next);

    expect(replace).toHaveBeenCalledWith('d1', 'student1', req.file);
    expect(analyze).toHaveBeenCalledWith('d1', 'student1', saved.fileUrl);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: { ...saved, processingStatus } }));
    expect(next).not.toHaveBeenCalled();
  });
});

describe('protected document downloads', () => {
  const service = require('./student-document.service');
  const { downloadCtrl } = require('./student-document.controller');

  afterEach(() => jest.restoreAllMocks());

  it('opens the file only after checking document ownership and active status', async () => {
    const req = { params: { id: 'd1' }, user: { id: 'student1' } };
    const res = { download: jest.fn(), setHeader: jest.fn() };
    const next = jest.fn();
    const read = jest.spyOn(service, 'getOwned').mockResolvedValue({
      fileUrl: '/uploads/student-documents/example.pdf', originalName: 'Tài liệu.pdf', status: 'active',
    });
    await downloadCtrl(req, res, next);
    expect(read).toHaveBeenCalledWith('d1', 'student1');
    expect(res.download).toHaveBeenCalledWith(expect.stringMatching(/example\.pdf$/), 'Tài liệu.pdf', expect.any(Function));
    res.download.mockClear();
    read.mockResolvedValueOnce({ status: 'removed' });
    await downloadCtrl(req, res, next);
    expect(res.download).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 404 }));
  });
});

describe('student-document validation', () => {
  const { createSchema } = require('./student-document.validation');

  it('accepts a minimal valid document', () => {
    expect(createSchema.safeParse({ title: 'Đề cương' }).success).toBe(true);
  });

  it('rejects a document with no title', () => {
    expect(createSchema.safeParse({ title: '' }).success).toBe(false);
  });

  it('cleans up an already uploaded file before forwarding metadata validation errors', async () => {
    const fs = require('fs');
    const { validateUploadedBody } = require('../../shared/documentUpload');
    const unlink = jest.spyOn(fs.promises, 'unlink').mockResolvedValue(undefined);
    const next = jest.fn();
    try {
      await validateUploadedBody(createSchema)({ body: {}, file: { path: 'synthetic.pdf' } }, {}, next);
      expect(unlink).toHaveBeenCalledWith('synthetic.pdf');
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 400, code: 'VALIDATION_ERROR' }));
      expect(unlink.mock.invocationCallOrder[0]).toBeLessThan(next.mock.invocationCallOrder[0]);
    } finally {
      unlink.mockRestore();
    }
  });

  it('rejects an invalid documentRole', () => {
    expect(createSchema.safeParse({ title: 'Đề cương', documentRole: 'NOT_A_ROLE' }).success).toBe(false);
  });

  it('accepts a valid concept id and turns an empty string into null (no subject)', () => {
    const withConcept = createSchema.safeParse({ title: 'Đề cương', concept: '507f1f77bcf86cd799439011' });
    expect(withConcept.success).toBe(true);
    expect(withConcept.data?.concept).toBe('507f1f77bcf86cd799439011');
    const cleared = createSchema.safeParse({ title: 'Đề cương', concept: '' });
    expect(cleared.success).toBe(true);
    expect(cleared.data?.concept).toBeNull();
  });

  it('rejects a malformed concept id', () => {
    expect(createSchema.safeParse({ title: 'Đề cương', concept: 'not-an-id' }).success).toBe(false);
  });
});

describe('student-document service', () => {
  const StudentDocumentItem = require('./student-document.model');
  const StudentSubjectItem = require('../student-subject/student-subject.model');
  const { getDescendantIds } = require('../knowledge/knowledge.service');
  const { deletePermanently, hasSubjectDeletion } = require('../data-retention/learning-deletion.service');
  const service = require('./student-document.service');

  beforeEach(() => {
    jest.clearAllMocks();
    hasSubjectDeletion.mockReset().mockResolvedValue(null);
  });

  it('skips automatic analysis if a newer file has already replaced the target version', async () => {
    StudentDocumentItem.findById.mockResolvedValue({
      owner: 'student1',
      fileUrl: '/uploads/student-documents/current.pdf',
      status: 'active',
    });

    await expect(
      service.analyzeDocument('d1', 'student1', '/uploads/student-documents/previous.pdf'),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('preserves upload history and clears analysis when replacing the file', async () => {
    const createdAt = new Date('2026-01-01T00:00:00Z');
    const fileUrl = '/uploads/student-documents/old.pdf';
    StudentDocumentItem.findById.mockResolvedValue({
      owner: 'student1', fileUrl, originalName: 'old.pdf', createdAt, updatedAt: createdAt, processingStatus: 'READY',
    });
    StudentDocumentItem.findOneAndUpdate.mockResolvedValue({ _id: 'd1' });
    await service.replaceVersion('d1', 'student1', {
      filename: 'new.pdf', originalname: 'new.pdf', mimetype: 'application/pdf', size: 42,
    });
    expect(StudentDocumentItem.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'd1', owner: 'student1', status: 'active', fileUrl, updatedAt: createdAt },
      expect.objectContaining({
        $push: { versions: expect.objectContaining({ fileUrl, uploadedAt: createdAt, processingStatus: 'READY' }) },
        $set: expect.objectContaining({
          fileUrl: '/uploads/student-documents/new.pdf', processingStatus: 'UPLOADED', extractedSummary: '',
        }),
      }),
      expect.any(Object),
    );
  });

  it('requeues the same analyzed file when adding it to a course', async () => {
    const item = {
      _id: 'd1', owner: 'student1', status: 'active', studentSubject: null,
      fileUrl: '/uploads/student-documents/f.pdf', processingStatus: 'READY',
      set: jest.fn(), markModified: jest.fn(), save: jest.fn().mockResolvedValue(undefined),
    };
    StudentDocumentItem.findById.mockResolvedValue(item);
    StudentDocumentItem.distinct.mockResolvedValue([]);
    StudentSubjectItem.findOne.mockResolvedValue({ _id: 'course1', concept: null });

    await expect(service.update('d1', 'student1', { studentSubject: 'course1' })).resolves.toMatchObject({
      studentSubject: 'course1', quotaSlot: 1, fileUrl: item.fileUrl, processingStatus: 'READY',
    });
    expect(item.set).toHaveBeenCalledWith('documentAi', undefined);
    expect(item.markModified).toHaveBeenCalledWith('documentAi');
    expect(item.$where).toEqual({ owner: 'student1', status: 'active', studentSubject: null });
  });

  it('includes older unassigned documents tagged to concepts under the selected course', async () => {
    StudentSubjectItem.findOne.mockResolvedValue({ _id: 'course1', concept: 'root' });
    getDescendantIds.mockResolvedValue(['root', 'chapter']);
    StudentDocumentItem.find.mockReturnValue({ sort: () => ({ skip: () => ({
      limit: () => ({ populate: async () => [] }),
    }) }) });
    StudentDocumentItem.countDocuments.mockResolvedValue(0);

    await service.list('student1', { studentSubject: 'course1' });
    expect(StudentDocumentItem.find).toHaveBeenCalledWith(expect.objectContaining({
      $or: [{ studentSubject: 'course1' }, { studentSubject: null, concept: { $in: ['root', 'chapter'] } }],
    }));
  });

  it('create stores the uploaded file metadata', async () => {
    StudentDocumentItem.countDocuments.mockResolvedValue(0);
    StudentDocumentItem.create.mockResolvedValue({ _id: 'd1' });
    const file = { filename: 'f.pdf', originalname: 'De cuong.pdf', mimetype: 'application/pdf', size: 1024 };
    await service.create('student1', { title: 'Đề cương' }, file);
    expect(StudentDocumentItem.create).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: 'student1',
        title: 'Đề cương',
        // WP-10: documentRole is now guessed from the title (classifyDocumentRole) when not given
        // explicitly — "Đề cương" correctly classifies as SYLLABUS, not the old blind SUPPLEMENT default.
        documentRole: 'SYLLABUS',
        fileUrl: '/uploads/student-documents/f.pdf',
        originalName: 'De cuong.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1024,
      }),
    );
  });

  it('rejects a new upload as soon as permanent course deletion is recorded', async () => {
    StudentSubjectItem.findOne.mockResolvedValue({ _id: 'course1', concept: null });
    hasSubjectDeletion.mockResolvedValue({ _id: 'deletion1' });
    const file = { filename: 'f.pdf', originalname: 'f.pdf', mimetype: 'application/pdf', size: 1024 };

    await expect(service.create('student1', { title: 'Document', studentSubject: 'course1' }, file))
      .rejects.toMatchObject({ code: 'SUBJECT_DELETING', status: 409 });

    expect(hasSubjectDeletion).toHaveBeenCalledWith('student1', 'course1');
    expect(StudentDocumentItem.create).not.toHaveBeenCalled();
  });

  it('registers cleanup when an in-flight upload is saved after course deletion starts', async () => {
    const fs = require('fs');
    const { createCtrl } = require('./student-document.controller');
    const unlink = jest.spyOn(fs.promises, 'unlink').mockResolvedValue(undefined);
    StudentSubjectItem.findOne.mockResolvedValue({ _id: 'course1', concept: null });
    StudentDocumentItem.distinct.mockResolvedValue([]);
    StudentDocumentItem.create.mockResolvedValue({ _id: 'd1', owner: 'student1', studentSubject: 'course1' });
    hasSubjectDeletion.mockResolvedValueOnce(null).mockResolvedValueOnce({ _id: 'deletion1' });
    const file = { path: 'synthetic.pdf', filename: 'f.pdf', originalname: 'f.pdf', mimetype: 'application/pdf', size: 1024 };
    const next = jest.fn();

    try {
      await createCtrl({ body: { title: 'Document', studentSubject: 'course1' }, user: { id: 'student1' }, file }, {}, next);

      expect(StudentDocumentItem.create).toHaveBeenCalledWith(expect.objectContaining({ studentSubject: 'course1' }));
      expect(deletePermanently).toHaveBeenCalledWith('document', 'd1', 'student1');
      expect(unlink).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ code: 'SUBJECT_DELETING', status: 409 }));
    } finally {
      unlink.mockRestore();
    }
  });

  it('keeps a committed file when the post-save deletion check cannot reach the database', async () => {
    const fs = require('fs');
    const { createCtrl } = require('./student-document.controller');
    const unlink = jest.spyOn(fs.promises, 'unlink').mockResolvedValue(undefined);
    const error = new Error('deletion lookup failed');
    StudentSubjectItem.findOne.mockResolvedValue({ _id: 'course1', concept: null });
    StudentDocumentItem.distinct.mockResolvedValue([]);
    StudentDocumentItem.create.mockResolvedValue({ _id: 'd1', owner: 'student1', studentSubject: 'course1' });
    hasSubjectDeletion.mockResolvedValueOnce(null).mockRejectedValueOnce(error);
    const file = { path: 'synthetic.pdf', filename: 'f.pdf', originalname: 'f.pdf', mimetype: 'application/pdf', size: 1024 };
    const next = jest.fn();

    try {
      await createCtrl({ body: { title: 'Document', studentSubject: 'course1' }, user: { id: 'student1' }, file }, {}, next);
      expect(next).toHaveBeenCalledWith(error);
      expect(unlink).not.toHaveBeenCalled();
    } finally {
      unlink.mockRestore();
    }
  });

  it('reverts a late course assignment without deleting the original document', async () => {
    const item = {
      _id: 'd1', owner: 'student1', status: 'active', studentSubject: null, concept: 'catalog1',
      set: jest.fn(), markModified: jest.fn(), save: jest.fn(),
    };
    StudentDocumentItem.findById.mockResolvedValue(item);
    StudentDocumentItem.distinct.mockResolvedValue([]);
    StudentSubjectItem.findOne.mockResolvedValue({ _id: 'course1', concept: null });
    hasSubjectDeletion.mockResolvedValueOnce(null).mockResolvedValueOnce({ _id: 'deletion1' });

    await expect(service.update('d1', 'student1', { studentSubject: 'course1' }))
      .rejects.toMatchObject({ code: 'SUBJECT_DELETING', status: 409 });

    expect(StudentDocumentItem.updateOne).toHaveBeenCalledWith(
      { _id: 'd1', owner: 'student1', studentSubject: 'course1', status: 'active', deletedAt: null },
      { $set: { studentSubject: null, concept: 'catalog1', knowledgeNode: null }, $unset: { quotaSlot: 1 } },
    );
    expect(deletePermanently).not.toHaveBeenCalled();
  });

  it('create rejects once the per-owner cap is reached', async () => {
    StudentDocumentItem.countDocuments.mockResolvedValue(30);
    const file = { filename: 'f.pdf', originalname: 'f.pdf', mimetype: 'application/pdf', size: 1024 };
    await expect(service.create('student1', { title: 'X' }, file)).rejects.toMatchObject({
      code: 'DOCUMENT_LIMIT_REACHED',
    });
    expect(StudentDocumentItem.create).not.toHaveBeenCalled();
  });

  it('getOwned rejects when the document belongs to another student', async () => {
    StudentDocumentItem.findById.mockResolvedValue({ owner: 'other-student' });
    await expect(service.getOwned('d1', 'student1')).rejects.toThrow();
  });

  it('remove sets status to removed, not a hard delete', async () => {
    const item = { owner: 'student1', status: 'active', save: jest.fn().mockResolvedValue(undefined) };
    StudentDocumentItem.findById.mockResolvedValue(item);
    await service.remove('d1', 'student1');
    expect(item.status).toBe('removed');
    expect(item.save).toHaveBeenCalled();
  });

  it('update changes allowed fields only, scoped to the owner', async () => {
    const item = { owner: 'student1', save: jest.fn().mockResolvedValue(undefined) };
    StudentDocumentItem.findById.mockResolvedValue(item);
    await service.update('d1', 'student1', { title: 'New title' });
    expect(item.title).toBe('New title');
    expect(item.save).toHaveBeenCalled();
  });

  it('create stores the given concept (subject tag), defaulting to null', async () => {
    StudentDocumentItem.countDocuments.mockResolvedValue(0);
    StudentDocumentItem.create.mockResolvedValue({ _id: 'd1' });
    const file = { filename: 'f.pdf', originalname: 'f.pdf', mimetype: 'application/pdf', size: 1024 };
    await service.create('student1', { title: 'X', concept: 'concept1' }, file);
    expect(StudentDocumentItem.create).toHaveBeenCalledWith(expect.objectContaining({ concept: 'concept1' }));

    await service.create('student1', { title: 'Y' }, file);
    expect(StudentDocumentItem.create).toHaveBeenCalledWith(expect.objectContaining({ concept: null }));
  });

  it('update sets or clears the concept', async () => {
    const item = {
      owner: 'student1', concept: 'concept1', set: jest.fn(), markModified: jest.fn(),
      save: jest.fn().mockResolvedValue(undefined),
    };
    StudentDocumentItem.findById.mockResolvedValue(item);
    await service.update('d1', 'student1', { concept: null });
    expect(item.concept).toBeNull();
  });

  it('list filters by concept and populates its name', async () => {
    const chain = {
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      populate: jest.fn().mockResolvedValue([]),
    };
    StudentDocumentItem.find.mockReturnValue(chain);
    StudentDocumentItem.countDocuments.mockResolvedValue(0);

    await service.list('student1', { concept: 'concept1' });
    expect(StudentDocumentItem.find).toHaveBeenCalledWith(
      expect.objectContaining({ owner: 'student1', status: 'active', concept: 'concept1' }),
    );
    expect(chain.populate).toHaveBeenCalledWith(expect.arrayContaining([{ path: 'concept', select: 'name' }]));
  });

  it('analyzeDocument matches active concepts and sets processingStatus READY', async () => {
    const Concept = require('../knowledge/knowledge.model');
    const { extractDocumentText } = require('./student-document.extract');
    extractDocumentText.mockResolvedValueOnce('Vật chất và ý thức: nội dung được trích xuất.');
    const doc = {
      _id: 'd1',
      owner: 'student1',
      title: 'Đề cương Vật chất và Ý thức',
      documentRole: 'SYLLABUS',
      tags: ['Triết học'],
      fileUrl: '/uploads/student-documents/missing.pdf',
      save: jest.fn().mockResolvedValue(undefined),
    };
    const populatedChain = {
      populate: jest.fn().mockReturnThis(),
    };
    populatedChain.populate.mockReturnValueOnce(populatedChain).mockResolvedValueOnce(doc);
    StudentDocumentItem.findById.mockReturnValueOnce(doc).mockReturnValueOnce(populatedChain);

    const conceptChain = {
      select: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([
        { _id: 'c1', name: 'Vật chất' },
        { _id: 'c2', name: 'Kinh tế chính trị' },
      ]),
    };
    Concept.find.mockReturnValue(conceptChain);

    await service.analyzeDocument('d1', 'student1');
    expect(doc.processingStatus).toBe('READY');
    expect(doc.textChunks).toEqual(['Vật chất và ý thức: nội dung được trích xuất.']);
    expect(doc.suggestedConcepts).toEqual(['c1']);
    expect(doc.detectedTopics).toContain('Vật chất');
    expect(doc.save).toHaveBeenCalled();
  });

  it('does not index metadata as document text when extraction fails', async () => {
    const { extractDocumentText } = require('./student-document.extract');
    extractDocumentText.mockRejectedValueOnce(new Error('Invalid PDF'));
    const doc = {
      owner: 'student1',
      title: 'A document with a title',
      fileUrl: '/uploads/student-documents/missing.pdf',
      textChunks: ['stale content'],
      save: jest.fn().mockResolvedValue(undefined),
    };
    StudentDocumentItem.findById.mockResolvedValueOnce(doc);
    const result = await service.analyzeDocument('d1', 'student1');
    expect(result).toMatchObject({ processingStatus: 'FAILED_NO_TEXT', textChunks: [], extractedSummary: '' });
  });

  it('searches indexed text only within active documents owned by the requester', async () => {
    StudentDocumentItem.find.mockReturnValue({
      sort: () => ({ skip: () => ({ limit: () => ({ populate: async () => [] }) }) }),
    });
    StudentDocumentItem.countDocuments.mockResolvedValue(0);

    await service.list('student1', { contentSearch: '"đại số" -ma trận' });
    const filter = {
      owner: 'student1',
      status: 'active',
      processingStatus: 'READY',
      $text: { $search: 'đại số ma trận' },
    };
    expect(StudentDocumentItem.find).toHaveBeenCalledWith(filter);
    expect(StudentDocumentItem.countDocuments).toHaveBeenCalledWith(filter);
  });
});
