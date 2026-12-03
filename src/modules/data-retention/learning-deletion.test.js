jest.mock('node:fs/promises', () => ({ unlink: jest.fn().mockResolvedValue(undefined) }));
jest.mock('./learning-deletion.model', () => ({ find: jest.fn(), collection: { name: 'learningdeletions' } }));

const path = require('node:path');
const fs = require('node:fs/promises');
const Deletion = require('./learning-deletion.model');
const StudentDocument = require('../student-document/student-document.model');
const StudentSubject = require('../student-subject/student-subject.model');
const PersonalConcept = require('../knowledge/knowledge.personal.model');
const Goal = require('../planning/planning.goal.model');
const { replayDeletions } = require('./learning-deletion.service');

it('removes a deleted document and both versions from a restored database, scoped to its owner', async () => {
  const receipt = { _id: 'receipt1', kind: 'document', target: 'doc1', owner: 'owner1' };
  Deletion.find.mockReturnValue({ sort: () => ({ lean: () => ({ cursor: () => [receipt] }) }) });
  const docs = {
    find: jest.fn(() => [{ _id: 'doc1', owner: 'owner1' }]),
    findOneAndUpdate: jest.fn().mockResolvedValue({
      _id: 'doc1', owner: 'owner1', fileUrl: '/uploads/student-documents/current.pdf',
      versions: [{ fileUrl: '/uploads/student-documents/previous.docx' }],
    }),
    deleteOne: jest.fn(),
  };
  const goals = { updateMany: jest.fn() };
  const journal = { updateOne: jest.fn() };
  const db = {
    collection: (name) => ({
      [StudentDocument.collection.name]: docs,
      [Goal.collection.name]: goals,
      [Deletion.collection.name]: journal,
    })[name] ?? { deleteMany: jest.fn() },
  };
  const root = path.resolve('restored-uploads');
  await replayDeletions(db, root);

  expect(docs.find).toHaveBeenCalledWith({ _id: 'doc1', owner: 'owner1' }, expect.any(Object));
  expect(docs.findOneAndUpdate).toHaveBeenCalledWith(
    { _id: 'doc1', owner: 'owner1' },
    { $set: { status: 'removed' } },
    expect.objectContaining({ returnDocument: 'before' }),
  );
  expect(docs.findOneAndUpdate.mock.invocationCallOrder[0]).toBeLessThan(fs.unlink.mock.invocationCallOrder[0]);
  expect(docs.deleteOne).toHaveBeenCalledWith({ _id: 'doc1', owner: 'owner1' });
  expect(goals.updateMany).toHaveBeenCalledWith({ owner: 'owner1', documentIds: 'doc1' }, { $pull: { documentIds: 'doc1' } });
  expect(fs.unlink).toHaveBeenCalledWith(path.join(root, 'student-documents', 'current.pdf'));
  expect(fs.unlink).toHaveBeenCalledWith(path.join(root, 'student-documents', 'previous.docx'));
  expect(journal.updateOne).toHaveBeenCalledWith({ _id: 'receipt1' }, { $setOnInsert: receipt }, { upsert: true });
});

it('preserves shared catalog progress when an old duplicate course still exists', async () => {
  const receipt = { _id: 'receipt1', kind: 'subject', target: 'subject1', owner: 'owner1' };
  Deletion.find.mockReturnValue({ sort: () => ({ lean: () => ({ cursor: () => [receipt] }) }) });
  const subjects = {
    findOne: jest.fn().mockResolvedValueOnce({ concept: 'catalog1' }).mockResolvedValueOnce({ _id: 'subject2' }),
    deleteOne: jest.fn(),
  };
  const docs = { find: jest.fn(() => []) };
  const goals = { deleteMany: jest.fn() };
  const db = {
    collection: (name) => ({
      [StudentSubject.collection.name]: subjects,
      [StudentDocument.collection.name]: docs,
      [PersonalConcept.collection.name]: { distinct: jest.fn().mockResolvedValue([]), deleteMany: jest.fn() },
      [Goal.collection.name]: goals,
      [Deletion.collection.name]: { updateOne: jest.fn() },
    })[name] ?? { deleteMany: jest.fn() },
  };

  await replayDeletions(db, 'restored-uploads');

  expect(docs.find).toHaveBeenCalledWith({ owner: 'owner1', $or: [{ studentSubject: 'subject1' }] }, expect.any(Object));
  expect(subjects.deleteOne).toHaveBeenCalledWith({ _id: 'subject1', owner: 'owner1' });
  expect(goals.deleteMany).not.toHaveBeenCalled();
});

it('reapplies subject deletion to documents even when the subject is already gone', async () => {
  const receipt = { _id: 'receipt1', kind: 'subject', target: 'subject1', owner: 'owner1' };
  Deletion.find.mockReturnValue({ sort: () => ({ lean: () => ({ cursor: () => [receipt] }) }) });
  const docs = { find: jest.fn(() => []) };
  const db = {
    collection: (name) => ({
      [StudentSubject.collection.name]: { findOne: jest.fn().mockResolvedValue(null) },
      [StudentDocument.collection.name]: docs,
      [Deletion.collection.name]: { updateOne: jest.fn() },
    })[name],
  };

  await replayDeletions(db, 'restored-uploads');

  expect(docs.find).toHaveBeenCalledWith({ owner: 'owner1', studentSubject: 'subject1' }, expect.any(Object));
});
