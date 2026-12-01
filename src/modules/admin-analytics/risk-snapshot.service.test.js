jest.mock('../../config/logger', () => ({ warn: jest.fn(), error: jest.fn() }));
jest.mock('../account/account.auth.model', () => ({ find: jest.fn() }));
jest.mock('../risk/risk.service', () => ({ listWarnings: jest.fn() }));
jest.mock('./risk-snapshot.model', () => ({ findOneAndUpdate: jest.fn(), find: jest.fn() }));

const User = require('../account/account.auth.model');
const risk = require('../risk/risk.service');
const Snapshot = require('./risk-snapshot.model');
const { captureRiskSnapshot, getRiskHistory } = require('./risk-snapshot.service');

describe('BE-ARP-05 daily risk statistics', () => {
  beforeEach(() => jest.clearAllMocks());

  it('counts each student once per risk type and stores aggregate counts only', async () => {
    User.find.mockReturnValue({ select: () => ({ lean: () => ({ cursor: () => [
      { _id: 'student1' }, { _id: 'student2' }, { _id: 'student3' },
    ] }) }) });
    risk.listWarnings.mockResolvedValueOnce([{ type: 'schedule' }, { type: 'schedule' }, { type: 'mastery' }])
      .mockResolvedValueOnce([{ type: 'mastery' }]).mockRejectedValueOnce(new Error('scan failed'));
    Snapshot.findOneAndUpdate.mockImplementation(async (_query, update) => update.$set);
    const result = await captureRiskSnapshot(new Date('2026-12-02T01:00:00Z'));
    expect(result).toMatchObject({ day: '2026-12-02', scannedStudents: 2, failedStudents: 1,
      atRiskStudents: 2, byType: { schedule: 1, mastery: 2 } });
    expect(Snapshot.findOneAndUpdate.mock.calls[0][1].$set).not.toHaveProperty('owner');
  });

  it('aggregates student-days in the requested period without calling them distinct students', async () => {
    Snapshot.find.mockReturnValue({ sort: () => ({ lean: () => Promise.resolve([
      { day: '2026-12-01', scannedStudents: 10, failedStudents: 0, atRiskStudents: 2, byType: { mastery: 2 } },
      { day: '2026-12-02', scannedStudents: 9, failedStudents: 1, atRiskStudents: 3, byType: { mastery: 1, schedule: 2 } },
    ]) }) });
    const result = await getRiskHistory({ from: '2026-12-01', to: '2026-12-02' });
    expect(result.byTypeStudentDays).toEqual({ mastery: 3, schedule: 2 });
    expect(result.partialDays).toBe(1);
    expect(result.latest.atRiskStudents).toBe(3);
  });
});
