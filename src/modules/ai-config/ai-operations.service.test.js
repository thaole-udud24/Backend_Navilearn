process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/navilearn_test';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_access_secret';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret';

jest.mock('../ai-assist/ai-assist.model', () => ({ find: jest.fn(), countDocuments: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../student-document/student-document.model', () => ({ countDocuments: jest.fn(), updateMany: jest.fn() }));
jest.mock('../asset/asset.model', () => ({ countDocuments: jest.fn(), updateMany: jest.fn() }));
jest.mock('../knowledge/knowledge.model', () => ({ find: jest.fn() }));
jest.mock('../../integrations/ai/usage.model', () => ({ findOne: jest.fn() }));
jest.mock('./ai-config.service', () => ({ getCurrentConfig: jest.fn() }));
jest.mock('../../shared/audit-log', () => ({ record: jest.fn() }));

const AiAssist = require('../ai-assist/ai-assist.model');
const StudentDocument = require('../student-document/student-document.model');
const Asset = require('../asset/asset.model');
const Concept = require('../knowledge/knowledge.model');
const config = require('./ai-config.service');
const audit = require('../../shared/audit-log');
const operations = require('./ai-operations.service');

const id = '64b000000000000000000002';
const admin = '64b000000000000000000001';

describe('AI operations service', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    config.getCurrentConfig.mockResolvedValue({ provider: 'gemini', model: 'test', mode: 'live', apiKeyConfigured: true, features: { doc_analysis: true } });
    audit.record.mockResolvedValue(undefined);
  });

  it('only lists reported interactions and treats older unresolved reports as open', async () => {
    AiAssist.find.mockReturnValue({ sort: () => ({ skip: () => ({ limit: () => ({ select: () => ({ lean: () => Promise.resolve([{ _id: id, reported: true }]) }) }) }) }) });
    AiAssist.countDocuments.mockResolvedValue(1);
    const result = await operations.listReports({ status: 'open', page: '1', limit: '10' });
    expect(AiAssist.find).toHaveBeenCalledWith({ reported: true, deletedAt: null, reportStatus: { $ne: 'resolved' } });
    expect(result.items[0].reportStatus).toBe('open');
  });

  it('resolves once and audits the administrator action', async () => {
    AiAssist.findOneAndUpdate.mockResolvedValue({ _id: id, reportStatus: 'resolved' });
    const result = await operations.resolveReport(id, admin, 'Đã xác minh', '127.0.0.1');
    expect(result.reportStatus).toBe('resolved');
    expect(AiAssist.findOneAndUpdate.mock.calls[0][0]).toMatchObject({ _id: id, reported: true, reportStatus: { $ne: 'resolved' } });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ actorId: admin, action: 'ai.report.resolve', targetId: id }));
  });

  it('does not queue reindex while AI is unavailable', async () => {
    config.getCurrentConfig.mockResolvedValue({ apiKeyConfigured: false, features: { doc_analysis: true } });
    await expect(operations.requestReindex({ scope: 'shared', documentId: id }, admin)).rejects.toMatchObject({ status: 503 });
    expect(Asset.updateMany).not.toHaveBeenCalled();
  });

  it('queues only eligible documents for a concept', async () => {
    Concept.find.mockReturnValue({ select: () => ({ lean: () => Promise.resolve([
      { _id: id, parentConcept: null },
      { _id: '64b000000000000000000003', parentConcept: id },
    ]) }) });
    StudentDocument.updateMany.mockResolvedValue({ matchedCount: 2 });
    const result = await operations.requestReindex({ scope: 'personal', conceptId: id }, admin);
    expect(result.queued).toBe(2);
    expect(StudentDocument.updateMany.mock.calls[0][0]).toMatchObject({ status: 'active',
      concept: { $in: [id, '64b000000000000000000003'] }, processingStatus: 'READY' });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'ai.document.reindex', meta: { scope: 'personal', count: 2 } }));
  });
});
