jest.mock('./planning.goal.model', () => ({ find: jest.fn() }));
jest.mock('./planning.service', () => ({ autoExpireGoal: jest.fn() }));

const PlanningGoal = require('./planning.goal.model');
const { autoExpireGoal } = require('./planning.service');
const { scanExpiredGoals } = require('./goal-expiry.job');

describe('WP-13 goal expiry job (BR-N10.4)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('auto-expires every active/paused goal past its deadline', async () => {
    PlanningGoal.find.mockResolvedValue([{ _id: 'g1' }, { _id: 'g2' }]);
    autoExpireGoal.mockResolvedValue(undefined);

    const result = await scanExpiredGoals();

    expect(PlanningGoal.find).toHaveBeenCalledWith({
      status: { $in: ['active', 'paused'] },
      deadline: { $lt: expect.any(Date) },
    });
    expect(autoExpireGoal).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ goalsScanned: 2, expiredCount: 2 });
  });

  it('continues scanning other goals if one fails', async () => {
    PlanningGoal.find.mockResolvedValue([{ _id: 'g1' }, { _id: 'g2' }]);
    autoExpireGoal.mockRejectedValueOnce(new Error('db error')).mockResolvedValueOnce(undefined);

    const result = await scanExpiredGoals();

    expect(result).toEqual({ goalsScanned: 2, expiredCount: 1 });
  });
});
