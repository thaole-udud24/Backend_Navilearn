const PlanningGoal = require('./planning.goal.model');
const { autoExpireGoal } = require('./planning.service');
const logger = require('../../config/logger');

const SCAN_INTERVAL_MS = 60 * 60 * 1000; // 1 giờ — hết hạn theo ngày, không cần quét dày hơn

// WP-13 (BR-N10.4): mục tiêu `active`/`paused` đã qua `deadline` mà chưa được đóng tay (`completed`)
// tự chuyển `expired`, có bản tổng kết, Plan liên quan ngừng nhắc buổi học.
async function scanExpiredGoals() {
  const dueGoals = await PlanningGoal.find({
    status: { $in: ['active', 'paused'] },
    deadline: { $lt: new Date() },
  });

  let expiredCount = 0;
  for (const goal of dueGoals) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await autoExpireGoal(goal);
      expiredCount += 1;
    } catch (err) {
      logger.error({ err, goalId: goal._id }, 'Auto-expire goal failed');
    }
  }

  logger.info({ goalsScanned: dueGoals.length, expiredCount }, 'Goal expiry scan finished');
  return { goalsScanned: dueGoals.length, expiredCount };
}

function startGoalExpiryJob() {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await scanExpiredGoals();
    } catch (err) {
      logger.error({ err }, 'Goal expiry scan failed');
    } finally {
      running = false;
    }
  };

  void run();
  const timer = setInterval(run, SCAN_INTERVAL_MS);
  return () => clearInterval(timer);
}

module.exports = { scanExpiredGoals, startGoalExpiryJob };
