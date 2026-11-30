jest.mock('../planning/planning.model', () => ({ distinct: jest.fn() }));
jest.mock('../notification/notification.model', () => ({ updateOne: jest.fn() }));
jest.mock('./risk.service', () => ({ listFallingBehindWarnings: jest.fn() }));

const PlanningItem = require('../planning/planning.model');
const NotificationItem = require('../notification/notification.model');
const riskService = require('./risk.service');
const { scanFallingBehind } = require('./risk.job');

describe('BE-RSK-02 background scan', () => {
  beforeEach(() => jest.clearAllMocks());

  it('emits each warning once using a stable key', async () => {
    PlanningItem.distinct.mockResolvedValue(['student-1']);
    riskService.listFallingBehindWarnings.mockResolvedValue([
      {
        key: 'schedule:plan-1:__plan__',
        title: 'Trễ tiến độ',
        reason: 'Bỏ lỡ buổi học',
      },
    ]);
    NotificationItem.updateOne
      .mockResolvedValueOnce({ upsertedCount: 1 })
      .mockResolvedValueOnce({ upsertedCount: 0 });

    expect((await scanFallingBehind()).notificationsCreated).toBe(1);
    expect((await scanFallingBehind()).notificationsCreated).toBe(0);
    expect(NotificationItem.updateOne).toHaveBeenCalledWith(
      { owner: 'student-1', riskWarningKey: 'schedule:plan-1:__plan__' },
      expect.objectContaining({ $setOnInsert: expect.objectContaining({ category: 'hoc_tap' }) }),
      { upsert: true },
    );
  });

  it('continues scanning other students if one fails', async () => {
    PlanningItem.distinct.mockResolvedValue(['student-1', 'student-2']);
    riskService.listFallingBehindWarnings
      .mockRejectedValueOnce(new Error('temporary DB error'))
      .mockResolvedValueOnce([]);

    await expect(scanFallingBehind()).resolves.toEqual({ studentsScanned: 2, notificationsCreated: 0 });
    expect(riskService.listFallingBehindWarnings).toHaveBeenCalledTimes(2);
  });

  it('continues with other warnings if one notification fails', async () => {
    PlanningItem.distinct.mockResolvedValue(['student-1']);
    riskService.listFallingBehindWarnings.mockResolvedValue([
      { key: 'schedule:p1:__plan__', title: 'Kế hoạch 1', reason: 'Trễ tiến độ' },
      { key: 'schedule:p2:__plan__', title: 'Kế hoạch 2', reason: 'Trễ tiến độ' },
    ]);
    NotificationItem.updateOne
      .mockRejectedValueOnce(new Error('temporary write error'))
      .mockResolvedValueOnce({ upsertedCount: 1 });

    expect((await scanFallingBehind()).notificationsCreated).toBe(1);
    expect(NotificationItem.updateOne).toHaveBeenCalledTimes(2);
  });
});
