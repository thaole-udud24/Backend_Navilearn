const PlanningItem = require('../planning/planning.model');
const NotificationItem = require('../notification/notification.model');
const riskService = require('./risk.service');
const logger = require('../../config/logger');

const SCAN_INTERVAL_MS = 60 * 60 * 1000;

async function scanFallingBehind() {
  const ownerIds = await PlanningItem.distinct('owner', { status: 'active', deletedAt: null });
  let notificationsCreated = 0;

  for (const ownerId of ownerIds) {
    try {
      const warnings = await riskService.listFallingBehindWarnings(ownerId);
      for (const warning of warnings) {
        try {
          const result = await NotificationItem.updateOne(
            { owner: ownerId, riskWarningKey: warning.key },
            {
              $setOnInsert: {
                owner: ownerId,
                createdBy: ownerId,
                riskWarningKey: warning.key,
                title: warning.title.slice(0, 200),
                content: warning.reason,
                category: 'hoc_tap',
                link: '/student/risk-items',
              },
            },
            { upsert: true },
          );
          notificationsCreated += result.upsertedCount ?? 0;
        } catch (err) {
          // Two server instances may insert the same warning at once; the unique index wins.
          if (err.code !== 11000) {
            logger.error(
              { err, ownerId, warningKey: warning.key },
              'Failed to create Falling Behind notification',
            );
          }
        }
      }
    } catch (err) {
      logger.error({ err, ownerId }, 'Failed to scan Falling Behind risk for student');
    }
  }

  logger.info(
    { studentsScanned: ownerIds.length, notificationsCreated },
    'Falling Behind risk scan finished',
  );
  return { studentsScanned: ownerIds.length, notificationsCreated };
}

function startFallingBehindJob() {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await scanFallingBehind();
    } catch (err) {
      logger.error({ err }, 'Falling Behind risk scan failed');
    } finally {
      running = false;
    }
  };

  void run();
  const timer = setInterval(run, SCAN_INTERVAL_MS);
  return () => clearInterval(timer);
}

module.exports = { scanFallingBehind, startFallingBehindJob };
