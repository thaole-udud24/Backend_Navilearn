process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/navilearn_test';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_access_secret';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret';

jest.mock('../account/account.auth.model', () => ({ aggregate: jest.fn(), countDocuments: jest.fn() }));
jest.mock('../account/account.loginlog.model', () => ({ distinct: jest.fn() }));
jest.mock('../knowledge/knowledge.model', () => ({ find: jest.fn() }));
jest.mock('../student-subject/student-subject.model', () => ({ aggregate: jest.fn(), countDocuments: jest.fn() }));
jest.mock('../student-document/student-document.model', () => ({ countDocuments: jest.fn() }));
jest.mock('../asset/asset.model', () => ({ countDocuments: jest.fn() }));
jest.mock('../assessment/assessment.model', () => ({ aggregate: jest.fn(), countDocuments: jest.fn() }));
jest.mock('../assessment-config/assessment-config.model', () => ({ collection: { name: 'assessmentconfigitems' } }));
jest.mock('../mastery/mastery.model', () => ({ aggregate: jest.fn() }));
jest.mock('../admin-report/admin-report.model', () => ({ countDocuments: jest.fn() }));
jest.mock('../ai-assist/ai-assist.model', () => ({ countDocuments: jest.fn() }));
jest.mock('../question-bank/question-issue-report.model', () => ({ countDocuments: jest.fn() }));
jest.mock('./admin-analytics.model', () => ({ create: jest.fn() }));
jest.mock('./risk-snapshot.service', () => ({ getRiskHistory: jest.fn() }));
jest.mock('../../shared/audit-log', () => ({ record: jest.fn() }));

const mongoose = require('mongoose');
const User = require('../account/account.auth.model');
const LoginLog = require('../account/account.loginlog.model');
const Concept = require('../knowledge/knowledge.model');
const StudentSubject = require('../student-subject/student-subject.model');
const StudentDocument = require('../student-document/student-document.model');
const Asset = require('../asset/asset.model');
const Assessment = require('../assessment/assessment.model');
const Mastery = require('../mastery/mastery.model');
const Feedback = require('../admin-report/admin-report.model');
const AiAssist = require('../ai-assist/ai-assist.model');
const QuestionIssue = require('../question-bank/question-issue-report.model');
const SavedReport = require('./admin-analytics.model');
const riskHistory = require('./risk-snapshot.service');
const service = require('./admin-analytics.service');

const subjectId = '64b000000000000000000011';
const childId = '64b000000000000000000012';
const range = { from: '2026-11-01', to: '2026-11-30', subjectId };

describe('BE-ARP live admin statistics', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Concept.find.mockReturnValue({ select: () => ({ lean: () => Promise.resolve([
      { _id: new mongoose.Types.ObjectId(subjectId), name: 'Toán', parentConcept: null },
      { _id: new mongoose.Types.ObjectId(childId), name: 'Đại số', parentConcept: new mongoose.Types.ObjectId(subjectId) },
    ]) }) });
    User.aggregate.mockResolvedValue([{ _id: 'student', count: 7 }]);
    User.countDocuments.mockResolvedValue(2);
    LoginLog.distinct.mockResolvedValue(['u1', 'u2']);
    StudentSubject.aggregate.mockResolvedValue([{ _id: new mongoose.Types.ObjectId(subjectId), enrollments: 3 }]);
    StudentDocument.countDocuments.mockResolvedValue(1);
    Asset.countDocuments.mockResolvedValue(2);
    Assessment.aggregate.mockResolvedValueOnce([{ _id: 'practice', attempts: 4, passed: 3, scoreTotal: 320 }])
      .mockResolvedValueOnce([{ _id: '2026-11-02', attempts: 4 }]);
    Mastery.aggregate.mockResolvedValue([{ _id: 60, count: 2, scoreTotal: 140 }]);
    Feedback.countDocuments.mockResolvedValue(1);
    AiAssist.countDocuments.mockResolvedValue(2);
    QuestionIssue.countDocuments.mockResolvedValue(3);
    riskHistory.getRiskHistory.mockResolvedValue({ firstRecordedDay: null, latest: null, days: [], byTypeStudentDays: {}, partialDays: 0 });
  });

  it('uses descendant concepts for subject statistics and marks current/global metrics honestly', async () => {
    const result = await service.getSnapshot(range);
    expect(result.subjects).toMatchObject({ enrollments: 3, personalDocuments: 1, sharedDocuments: 2 });
    expect(result.assessments).toMatchObject({ totalAttempts: 4, passed: 3, averageScore: 80 });
    expect(result.mastery).toMatchObject({ asOfCurrent: true, total: 2, averageScore: 70 });
    expect(result.support).toMatchObject({ aiAnswerReports: 2, scope: 'global' });
    expect(Assessment.aggregate.mock.calls[0][0][0].$match.concept.$in.map(String)).toEqual([subjectId, childId]);
    expect(Assessment.aggregate.mock.calls[0][0][0].$match.submittedAt.$lt.toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });

  it('saves a snapshot instead of recalculating exported historical reports', async () => {
    SavedReport.create.mockImplementation(async (input) => ({ _id: 'saved', ...input }));
    const item = await service.createReport({ title: 'Tháng 11', ...range }, 'admin');
    expect(item.snapshot.assessments.totalAttempts).toBe(4);
    expect(SavedReport.create).toHaveBeenCalledWith(expect.objectContaining({ title: 'Tháng 11', filters: range }));
  });
});
