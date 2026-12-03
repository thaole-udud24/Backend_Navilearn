jest.mock('../../config/env', () => ({
  GEMINI_API_KEY: 'test-key',
  GEMINI_EMBEDDING_MODEL: 'test-embedding',
  NODE_ENV: 'test',
}));
jest.mock('../../integrations/ai', () => ({ embedTexts: jest.fn() }));
jest.mock('../ai-config/ai-config.service', () => ({ getCurrentConfig: jest.fn() }));
jest.mock('./student-document.model', () => ({ find: jest.fn() }));
jest.mock('../asset/asset.model', () => ({ find: jest.fn() }));

const ai = require('../../integrations/ai');
const config = require('../ai-config/ai-config.service');
const StudentDocument = require('./student-document.model');
const Asset = require('../asset/asset.model');
const { proposalFromAnswer, retrieveContext } = require('./document-ai.service');

const modelCursor = (rows) => ({ select: () => ({ lean: () => ({ cursor: () => rows }) }) });

describe('document AI', () => {
  it('retains valid prerequisites and excludes a cycle from the suggestion', () => {
    const nodes = proposalFromAnswer([
      'CHAPTER: Đồ thị', 'TOPIC: Tìm đường', 'CONCEPT: Cạnh', 'CONCEPT: Đường đi',
      'PREREQUISITE: Cạnh => Đường đi', 'PREREQUISITE: Đường đi => Cạnh',
    ].join('\n'));
    expect(nodes.find((node) => node.name === 'Đường đi').prerequisiteRefs).toEqual(['n3']);
    expect(nodes.find((node) => node.name === 'Cạnh').prerequisiteRefs).toEqual([]);
  });

  it('looks up private and published shared documents with separate permission filters', async () => {
    const owner = '507f1f77bcf86cd799439011';
    config.getCurrentConfig.mockResolvedValue({ features: { qa: true, doc_analysis: true } });
    ai.embedTexts.mockResolvedValue([[1, 0]]);
    StudentDocument.find.mockReturnValue(modelCursor([{ _id: 'owned', title: 'Owned', documentAi: { chunks: [
      { text: 'Relevant excerpt', vector: [1, 0] },
    ] } }]));
    Asset.find.mockReturnValue(modelCursor([{ _id: 'pub', title: 'Published', documentAi: { chunks: [
      { text: 'Unrelated excerpt', vector: [0, 1] },
    ] } }]));
    await expect(retrieveContext(owner, 'question')).resolves.toEqual([
      expect.objectContaining({ documentId: 'owned', text: 'Relevant excerpt', ordinal: 1 }),
    ]);
    expect(StudentDocument.find).toHaveBeenCalledWith(expect.objectContaining({ owner, status: 'active', processingStatus: 'READY' }));
    expect(Asset.find).toHaveBeenCalledWith(expect.objectContaining({ studentVisible: true, status: 'active' }));
  });

  it('limits both private and published document candidates to the selected course concepts', async () => {
    const owner = '507f1f77bcf86cd799439011';
    const concepts = ['507f1f77bcf86cd799439012', '507f1f77bcf86cd799439013'];
    config.getCurrentConfig.mockResolvedValue({ features: { qa: true, doc_analysis: true } });
    ai.embedTexts.mockResolvedValue([[1, 0]]);
    StudentDocument.find.mockReturnValue(modelCursor([]));
    Asset.find.mockReturnValue(modelCursor([]));

    await expect(retrieveContext(owner, 'question', concepts)).resolves.toEqual([]);
    expect(StudentDocument.find).toHaveBeenLastCalledWith(expect.objectContaining({ owner, concept: { $in: concepts } }));
    expect(Asset.find).toHaveBeenLastCalledWith(expect.objectContaining({ studentVisible: true, concept: { $in: concepts } }));
  });
});
