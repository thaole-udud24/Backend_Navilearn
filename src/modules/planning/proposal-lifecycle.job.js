const PlanningItem = require('./planning.model');
const NotificationItem = require('../notification/notification.model');
const businessRuleService = require('../business-rule/business-rule.service');
const logger = require('../../config/logger');

const SCAN_INTERVAL_MS = 5 * 60 * 1000; // 5 phút — đủ sát với mốc nhắc 5 phút (schedule.proposal_reminder_min)

// WP-12 (BR-N05.3/4): job nền — (1) đề xuất quá `proposal.expire_days` chưa phản hồi → `expired`
// (mục tiêu ở lại `draft`, không tự ý ACTIVE/REJECT); (2) đề xuất chưa phản hồi đủ
// `schedule.proposal_reminder_min` phút → nhắc trong ứng dụng một lần (dùng lại `riskWarningKey`
// làm khóa chống trùng thông báo, cùng cơ chế unique index risk.job.js đã dùng).
async function runProposalLifecycle() {
  const params = await businessRuleService.getPlanningParams();
  const expireDays = params['proposal.expire_days'];
  const reminderMin = params['schedule.proposal_reminder_min'];
  const now = Date.now();

  const expiredResult = await PlanningItem.updateMany(
    { status: 'proposed', expiresAt: { $lte: new Date(now) } },
    { status: 'expired' },
  );

  const reminderCutoff = new Date(now - reminderMin * 60000);
  const dueForReminder = await PlanningItem.find({
    status: 'proposed',
    lastReminderAt: null,
    createdAt: { $lte: reminderCutoff },
  }).select('_id owner title goal');

  let remindersSent = 0;
  for (const plan of dueForReminder) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const result = await NotificationItem.updateOne(
        { owner: plan.owner, riskWarningKey: `proposal-reminder:${plan._id}` },
        {
          $setOnInsert: {
            owner: plan.owner,
            createdBy: plan.owner,
            riskWarningKey: `proposal-reminder:${plan._id}`,
            title: `Đề xuất "${plan.title}" đang chờ bạn xác nhận`,
            content: 'Xem trước lộ trình và kế hoạch, rồi xác nhận hoặc từ chối.',
            category: 'hoc_tap',
            link: '/student/planner',
          },
        },
        { upsert: true },
      );
      if (result.upsertedCount > 0) {
        remindersSent += 1;
        // eslint-disable-next-line no-await-in-loop
        await PlanningItem.updateOne({ _id: plan._id }, { lastReminderAt: new Date() });
      }
    } catch (err) {
      if (err.code !== 11000) logger.error({ err, planId: plan._id }, 'Proposal reminder failed');
    }
  }

  logger.info(
    { expired: expiredResult.modifiedCount ?? 0, remindersSent },
    'Proposal lifecycle scan finished',
  );
  return { expired: expiredResult.modifiedCount ?? 0, remindersSent };
}

function startProposalLifecycleJob() {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await runProposalLifecycle();
    } catch (err) {
      logger.error({ err }, 'Proposal lifecycle scan failed');
    } finally {
      running = false;
    }
  };

  void run();
  const timer = setInterval(run, SCAN_INTERVAL_MS);
  return () => clearInterval(timer);
}

module.exports = { runProposalLifecycle, startProposalLifecycleJob };
