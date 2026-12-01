jest.mock('node:fs/promises', () => ({ unlink: jest.fn().mockResolvedValue(undefined) }));
jest.mock('./learning-deletion.model', () => ({ find: jest.fn(), collection: { name: 'learningdeletions' } }));

const path = require('node:path');
const fs = require('node:fs/promises');
const Deletion = require('./learning-deletion.model');
const StudentDocument = require('../student-document/student-document.model');
const Goal = require('../planning/planning.goal.model');
const { replayDeletions } = require('./learning-deletion.service');

it('removes a deleted document and both versions from a restored database, scoped to its owner', async () => {
  const receipt = { _id: 'receipt1', kind: 'document', target: 'doc1', owner: 'owner1' };
  Deletion.find.mockReturnValue({ sort: () => ({ lean: () => ({ cursor: () => [receipt] }) }) });
  const docs = {
    find: jest.fn(() => [{
      _id: 'doc1', owner: 'owner1', fileUrl: '/uploads/student-documents/current.pdf',
      versions: [{ fileUrl: '/uploads/student-documents/previous.docx' }],
    }]),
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
  expect(docs.deleteOne).toHaveBeenCalledWith({ _id: 'doc1', owner: 'owner1' });
  expect(goals.updateMany).toHaveBeenCalledWith({ owner: 'owner1', documentIds: 'doc1' }, { $pull: { documentIds: 'doc1' } });
  expect(fs.unlink).toHaveBeenCalledWith(path.join(root, 'student-documents', 'current.pdf'));
  expect(fs.unlink).toHaveBeenCalledWith(path.join(root, 'student-documents', 'previous.docx'));
  expect(journal.updateOne).toHaveBeenCalledWith({ _id: 'receipt1' }, { $setOnInsert: receipt }, { upsert: true });
});
