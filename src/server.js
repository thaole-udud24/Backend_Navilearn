const env = require('./config/env');
const logger = require('./config/logger');
const { connectDB } = require('./config/db');
const { startDeletionRecovery } = require('./modules/data-retention/learning-deletion.service');
const app = require('./app');
const { startFallingBehindJob } = require('./modules/risk/risk.job');
const { startBackupScheduler } = require('./modules/data-retention/backup.service');
const { startAlertMonitor } = require('./modules/monitoring/system-monitor.service');
const { startDocumentAiJob } = require('./modules/student-document/document-ai.service');
const { startRiskSnapshotJob } = require('./modules/admin-analytics/risk-snapshot.service');
const { startProposalLifecycleJob } = require('./modules/planning/proposal-lifecycle.job');
const { startGoalExpiryJob } = require('./modules/planning/goal-expiry.job');
const { startVerificationReminderJob } = require('./modules/account/account.verification-reminder.job');

// Separated from app.js so tests can import app without opening a real port/DB connection.
async function start() {
  await connectDB();
  const stopDeletionRecovery = startDeletionRecovery();
  const server = app.listen(env.PORT, () => logger.info(`Server listening on port ${env.PORT}`));
  const stopFallingBehindJob = startFallingBehindJob();
  const stopBackupScheduler = startBackupScheduler(logger);
  const stopAlertMonitor = startAlertMonitor(logger);
  const stopDocumentAiJob = startDocumentAiJob();
  const stopRiskSnapshotJob = startRiskSnapshotJob();
  const stopProposalLifecycleJob = startProposalLifecycleJob();
  const stopGoalExpiryJob = startGoalExpiryJob();
  const stopVerificationReminderJob = startVerificationReminderJob();

  const shutdown = (signal) => () => {
    logger.info(`${signal} received, shutting down`);
    stopDeletionRecovery();
    stopFallingBehindJob();
    stopBackupScheduler();
    stopAlertMonitor();
    stopDocumentAiJob();
    stopRiskSnapshotJob();
    stopProposalLifecycleJob();
    stopGoalExpiryJob();
    stopVerificationReminderJob();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown('SIGINT'));
  process.on('SIGTERM', shutdown('SIGTERM'));
}

start().catch((err) => {
  logger.error({ err }, 'Failed to start server');
  process.exit(1);
});
