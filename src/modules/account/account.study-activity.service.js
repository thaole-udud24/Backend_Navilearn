const logger = require('../../config/logger');
const ApiError = require('../../utils/ApiError');
const { ROLES } = require('../../shared/roles');
const User = require('./account.auth.model');

const DAY_MS = 24 * 60 * 60 * 1000;
const studyDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const STREAK_BADGES = [
  { code: 'STREAK_3', name: 'Khởi động bền bỉ', thresholdDays: 3 },
  { code: 'STREAK_7', name: 'Tuần lễ vàng', thresholdDays: 7 },
  { code: 'STREAK_14', name: 'Thói quen thép', thresholdDays: 14 },
  { code: 'STREAK_30', name: 'Bậc thầy kỷ luật', thresholdDays: 30 },
];

function streakForDay(streak, today, yesterday) {
  const { current = 0, longest = 0, lastActiveDate = null } = streak ?? {};
  return {
    current: lastActiveDate === today || lastActiveDate === yesterday ? current : 0,
    longest,
    lastActiveDate,
    activeToday: lastActiveDate === today,
  };
}

async function getStreak(userId, now = new Date()) {
  const user = await User.findById(userId).select('streak').lean();
  if (!user) throw ApiError.notFound('User not found');
  return streakForDay(user.streak, studyDate.format(now), studyDate.format(now.getTime() - DAY_MS));
}

async function recordStudyActivity(userId, now = new Date()) {
  const today = studyDate.format(now);
  const yesterday = studyDate.format(now.getTime() - DAY_MS);
  const account = { _id: userId, role: ROLES.STUDENT, pendingDeletionAt: null };
  try {
    for (;;) {
      const user = await User.findOne(account).select('streak badges.code').lean();
      if (!user) return null;
      const previous = streakForDay(user.streak, today, yesterday);
      // An activity that finishes late must never move the recorded date backwards.
      if (previous.lastActiveDate > today) return previous;

      const current = previous.activeToday ? previous.current : previous.current + 1;
      const longest = Math.max(previous.longest, current);
      const lastActiveDate = today;
      const existing = new Set((user.badges ?? []).map((badge) => badge.code));
      const newlyEarned = STREAK_BADGES.filter((badge) => current >= badge.thresholdDays && !existing.has(badge.code));
      const result = { current, longest, lastActiveDate, activeToday: true, newlyEarned };
      if (previous.activeToday && newlyEarned.length === 0) return result;

      // Compare against the date read above so concurrent learning actions count only once per day.
      const filter = { ...account, 'streak.lastActiveDate': previous.lastActiveDate };
      const update = { $set: { streak: { current, longest, lastActiveDate } } };
      if (newlyEarned.length) {
        filter['badges.code'] = { $nin: newlyEarned.map((badge) => badge.code) };
        update.$push = { badges: { $each: newlyEarned.map((badge) => ({ ...badge, earnedAt: now })) } };
      }
      const saved = await User.updateOne(filter, update);
      if (saved.matchedCount) return result;
    }
  } catch (err) {
    // The action has already been saved by its caller. Keep it successful and surface the streak failure in logs.
    logger.error({ err, userId }, 'Could not record study activity');
    return null;
  }
}

module.exports = { getStreak, recordStudyActivity, STREAK_BADGES };
