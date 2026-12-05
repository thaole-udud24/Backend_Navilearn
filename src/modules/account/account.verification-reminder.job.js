const User = require('./account.auth.model');
const tokens = require('./account.token.service');
const { TOKEN_TYPES } = require('./account.token.model');
const ApiError = require('../../utils/ApiError');
const logger = require('../../config/logger');

const REMINDER_DELAY_MS = 60 * 60 * 1000;
const SCAN_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Sends a single verification reminder email to unverified local accounts registered at least 1 hour ago.
 * Uses an atomic claim on `verificationReminderSentAt` so each account is reminded at most once.
 */
async function sendUnverifiedEmailReminders(now = new Date()) {
  const cutoff = new Date(now.getTime() - REMINDER_DELAY_MS);
  const candidates = await User.find({
    isActive: true,
    emailVerified: { $ne: true },
    googleSubject: null,
    verificationReminderSentAt: null,
    createdAt: { $lte: cutoff },
  })
    .select('_id')
    .limit(50);

  let sentCount = 0;
  for (const candidate of candidates) {
    const claimed = await User.findOneAndUpdate(
      { _id: candidate._id, verificationReminderSentAt: null, emailVerified: { $ne: true } },
      { $set: { verificationReminderSentAt: now } },
      { new: true },
    );
    if (!claimed) continue;

    try {
      const otp = await tokens.issueOtp(claimed, TOKEN_TYPES.VERIFY_EMAIL);
      await tokens.sendOtpMail(claimed, TOKEN_TYPES.VERIFY_EMAIL, otp);
      sentCount += 1;
    } catch (err) {
      if (!(err instanceof ApiError && err.code === 'OTP_COOLDOWN')) {
        logger.warn({ err, userId: claimed.id }, 'Failed to send 1h email verification reminder');
      }
    }
  }
  return sentCount;
}

function startVerificationReminderJob() {
  const run = () => {
    sendUnverifiedEmailReminders().catch((err) => {
      logger.warn({ err }, 'Verification reminder job tick failed');
    });
  };
  const timer = setInterval(run, SCAN_INTERVAL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

module.exports = {
  REMINDER_DELAY_MS,
  sendUnverifiedEmailReminders,
  startVerificationReminderJob,
};
