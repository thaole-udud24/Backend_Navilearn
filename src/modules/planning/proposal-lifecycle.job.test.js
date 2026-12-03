jest.mock('./planning.model', () => ({ updateMany: jest.fn(), find: jest.fn(), updateOne: jest.fn() }));
jest.mock('../notification/notification.model', () => ({ updateOne: jest.fn() }));
jest.mock('../business-rule/business-rule.service', () => ({
  getPlanningParams: jest.fn().mockResolvedValue({
    'proposal.expire_days': 7,
    'schedule.proposal_reminder_min': 5,
  }),
}));

const PlanningItem = require('./planning.model');
const NotificationItem = require('../notification/notification.model');
const { runProposalLifecycle } = require('./proposal-lifecycle.job');

describe('WP-12 proposal lifecycle job (BR-N05.3/4)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    PlanningItem.updateMany.mockResolvedValue({ modifiedCount: 0 });
    PlanningItem.find.mockReturnValue({ select: () => Promise.resolve([]) });
  });

  it('expires proposed plans past expiresAt', async () => {
    PlanningItem.updateMany.mockResolvedValue({ modifiedCount: 2 });
    const result = await runProposalLifecycle();
    expect(PlanningItem.updateMany).toHaveBeenCalledWith(
      { status: 'proposed', expiresAt: { $lte: expect.any(Date) } },
      { status: 'expired' },
    );
    expect(result.expired).toBe(2);
  });

  it('sends one reminder per due plan and marks lastReminderAt', async () => {
    PlanningItem.find.mockReturnValue({
      select: () => Promise.resolve([{ _id: 'p1', owner: 'u1', title: 'Lộ trình A', goal: 'g1' }]),
    });
    NotificationItem.updateOne.mockResolvedValue({ upsertedCount: 1 });

    const result = await runProposalLifecycle();

    expect(result.remindersSent).toBe(1);
    expect(NotificationItem.updateOne).toHaveBeenCalledWith(
      { owner: 'u1', riskWarningKey: 'proposal-reminder:p1' },
      expect.objectContaining({ $setOnInsert: expect.objectContaining({ category: 'hoc_tap' }) }),
      { upsert: true },
    );
    expect(PlanningItem.updateOne).toHaveBeenCalledWith({ _id: 'p1' }, { lastReminderAt: expect.any(Date) });
  });

  it('does not mark lastReminderAt when the notification already existed (dedupe)', async () => {
    PlanningItem.find.mockReturnValue({
      select: () => Promise.resolve([{ _id: 'p1', owner: 'u1', title: 'Lộ trình A' }]),
    });
    NotificationItem.updateOne.mockResolvedValue({ upsertedCount: 0 });

    const result = await runProposalLifecycle();

    expect(result.remindersSent).toBe(0);
    expect(PlanningItem.updateOne).not.toHaveBeenCalled();
  });
});
