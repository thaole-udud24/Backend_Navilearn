const logger = require('../../config/logger');
const User = require('../account/account.auth.model');
const risk = require('../risk/risk.service');
const RiskSnapshot = require('./risk-snapshot.model');

const DAY = 86400000;

async function captureRiskSnapshot(now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const byType = {};
  let scannedStudents = 0;
  let failedStudents = 0;
  let atRiskStudents = 0;
  const cursor = User.find({ role: 'student', isActive: true }).select('_id').lean().cursor();
  for await (const student of cursor) {
    try {
      const warnings = await risk.listWarnings(student._id, now);
      scannedStudents += 1;
      const types = new Set(warnings.map((warning) => warning.type));
      if (types.size) atRiskStudents += 1;
      for (const type of types) byType[type] = (byType[type] || 0) + 1;
    } catch (error) {
      failedStudents += 1;
      logger.warn({ ownerId: student._id, errorCode: error.code || error.name }, 'Risk snapshot student scan failed');
    }
  }
  return RiskSnapshot.findOneAndUpdate({ _id: day },
    { $set: { day, byType, scannedStudents, failedStudents, atRiskStudents, completedAt: new Date() } },
    { upsert: true, new: true, runValidators: true });
}

function startRiskSnapshotJob() {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try { await captureRiskSnapshot(); }
    catch (error) { logger.error({ errorCode: error.code || error.name }, 'Daily risk snapshot failed'); }
    finally { running = false; }
  };
  void run();
  const timer = setInterval(run, DAY);
  timer.unref?.();
  return () => clearInterval(timer);
}

async function getRiskHistory({ from, to }) {
  const rows = await RiskSnapshot.find({ day: { $gte: from, $lte: to } }).sort({ day: 1 }).lean();
  const byTypeStudentDays = {};
  for (const row of rows) {
    const types = row.byType instanceof Map ? Object.fromEntries(row.byType) : row.byType || {};
    for (const [type, count] of Object.entries(types)) byTypeStudentDays[type] = (byTypeStudentDays[type] || 0) + count;
  }
  return {
    range: { from, to }, firstRecordedDay: rows[0]?.day || null,
    latest: rows.length ? rows[rows.length - 1] : null,
    days: rows.map((row) => ({ day: row.day, scannedStudents: row.scannedStudents,
      failedStudents: row.failedStudents, atRiskStudents: row.atRiskStudents })),
    byTypeStudentDays,
    partialDays: rows.filter((row) => row.failedStudents > 0).length,
  };
}

module.exports = { captureRiskSnapshot, startRiskSnapshotJob, getRiskHistory };
