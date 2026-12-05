jest.mock('./account.auth.model', () => ({
  findById: jest.fn(),
  findOne: jest.fn(),
  updateOne: jest.fn(),
}));

const User = require('./account.auth.model');
const { getStreak, recordStudyActivity } = require('./account.study-activity.service');

const beforeMidnight = new Date('2026-12-04T16:59:59Z');
const afterMidnight = new Date('2026-12-04T17:00:00Z');
const streak = { current: 2, longest: 2, lastActiveDate: '2026-12-04' };

function queryResult(value) {
  return { select: () => ({ lean: async () => value }) };
}

beforeEach(() => {
  jest.resetAllMocks();
  User.findById.mockReturnValue(queryResult({ streak }));
  User.findOne.mockReturnValue(queryResult({ streak, badges: [] }));
  User.updateOne.mockResolvedValue({ matchedCount: 1 });
});

it('uses midnight in Vietnam to determine whether the student studied today', async () => {
  await expect(getStreak('student', beforeMidnight)).resolves.toMatchObject({ current: 2, activeToday: true });
  await expect(getStreak('student', afterMidnight)).resolves.toMatchObject({ current: 2, activeToday: false });
});

it('awards the next day and its badge together', async () => {
  await expect(recordStudyActivity('student', afterMidnight)).resolves.toMatchObject({
    current: 3, longest: 3, lastActiveDate: '2026-12-05', activeToday: true,
  });
  expect(User.updateOne).toHaveBeenCalledWith(
    expect.objectContaining({ 'streak.lastActiveDate': '2026-12-04' }),
    {
      $set: { streak: { current: 3, longest: 3, lastActiveDate: '2026-12-05' } },
      $push: { badges: { $each: [expect.objectContaining({ code: 'STREAK_3' })] } },
    },
  );
});

it('does not add a day or a badge after a concurrent action already recorded them', async () => {
  User.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
  User.findOne
    .mockReturnValueOnce(queryResult({ streak, badges: [] }))
    .mockReturnValueOnce(queryResult({
      streak: { current: 3, longest: 3, lastActiveDate: '2026-12-05' },
      badges: [{ code: 'STREAK_3' }],
    }));
  await expect(recordStudyActivity('student', afterMidnight)).resolves.toMatchObject({
    current: 3, newlyEarned: [],
  });
  expect(User.updateOne).toHaveBeenCalledTimes(1);
});

it('starts over after a missed day and preserves the record', async () => {
  const later = new Date('2026-12-06T17:00:00Z');
  await expect(getStreak('student', later)).resolves.toMatchObject({ current: 0, longest: 2 });
  await expect(recordStudyActivity('student', later)).resolves.toMatchObject({
    current: 1, longest: 2, lastActiveDate: '2026-12-07',
  });
});
