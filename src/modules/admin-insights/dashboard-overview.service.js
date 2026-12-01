const env = require('../../config/env');
const User = require('../account/account.auth.model');
const LoginLog = require('../account/account.loginlog.model');
const Concept = require('../knowledge/knowledge.model');
const Asset = require('../asset/asset.model');
const StudentDocument = require('../student-document/student-document.model');
const Assessment = require('../assessment/assessment.model');
const AssessmentConfig = require('../assessment-config/assessment-config.model');
const Mastery = require('../mastery/mastery.model');
const Plan = require('../planning/planning.model');
const QuestionIssue = require('../question-bank/question-issue-report.model');
const AiAssist = require('../ai-assist/ai-assist.model');
const Feedback = require('../admin-report/admin-report.model');
const AiUsage = require('../../integrations/ai/usage.model');
const Backup = require('../data-retention/backup.model');
const { storage } = require('../data-retention/backup.service');
const monitor = require('../monitoring/system-monitor.service');
const SystemAlert = require('../monitoring/system-alert.model');
const SystemEvent = require('../../shared/system-event.model');
const { AuditLog } = require('../../shared/audit-log');
const { getRiskThresholds } = require('../business-rule/business-rule.service');

const DAY = 86400000;
const groupCounts = (rows) => Object.fromEntries(rows.map(({ _id, count }) => [_id ?? 'unknown', count]));

function counts(model, field, match) {
  return model.aggregate([
    { $match: match },
    { $group: { _id: field, count: { $sum: 1 } } },
  ]).then(groupCounts);
}

async function dashboardOverview(days) {
  const now = new Date();
  const since = new Date(now.getTime() - days * DAY);
  const submitted = { status: 'submitted', deletedAt: null, submittedAt: { $gte: since } };
  const uniqueLogins = (interval) => LoginLog.aggregate([
    { $match: { success: true, user: { $ne: null }, createdAt: { $gte: new Date(now.getTime() - interval) } } },
    { $group: { _id: '$user' } },
    { $count: 'total' },
  ]).then(([row]) => row?.total ?? 0);
  const thresholds = await getRiskThresholds();
  const [roles, active, locked, dailyUsers, weeklyUsers, registrations, subjectCount, sharedDocuments,
    personalDocuments, attempts, mastery, weak, decay, behind, aiRisk, issueCount, aiReports, feedback,
    assistance, usageRows, latestAi, health, metrics, errors, alerts, disk, backup, audits] = await Promise.all([
    counts(User, '$role', {}),
    User.countDocuments({ isActive: true, $or: [{ lockUntil: null }, { lockUntil: { $lte: now } }] }),
    User.countDocuments({ $or: [{ isActive: false }, { lockUntil: { $gt: now } }] }),
    uniqueLogins(DAY),
    uniqueLogins(7 * DAY),
    User.aggregate([
      { $match: { createdAt: { $gte: since } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'Asia/Ho_Chi_Minh' } },
        total: { $sum: 1 } } },
      { $sort: { _id: 1 } },
      { $project: { _id: 0, date: '$_id', total: 1 } },
    ]),
    Concept.countDocuments({ parentConcept: null, deletedAt: null, status: 'active' }),
    counts(Asset, '$processingStatus', { status: 'active', deletedAt: null }),
    counts(StudentDocument, '$processingStatus', { status: 'active', deletedAt: null }),
    Assessment.aggregate([
      { $match: submitted },
      { $lookup: { from: AssessmentConfig.collection.name, localField: 'assessmentConfig', foreignField: '_id', as: 'config' } },
      { $group: { _id: { $ifNull: [{ $arrayElemAt: ['$config.kind', 0] }, 'unknown'] },
        count: { $sum: 1 }, avgScore: { $avg: '$score' } } },
      { $project: { _id: 0, kind: '$_id', count: 1, avgScore: { $round: ['$avgScore', 1] } } },
    ]),
    Mastery.aggregate([
      { $match: { deletedAt: null } },
      { $bucket: { groupBy: '$score', boundaries: [0, 30, 60, 80, 101], default: 'unknown',
        output: { count: { $sum: 1 } } } },
    ]).then(groupCounts),
    Mastery.distinct('owner', { deletedAt: null, attemptsCount: { $gt: 0 }, score: { $lt: thresholds['risk.weakMasteryPercent'] } }),
    Mastery.distinct('owner', { deletedAt: null, lastAttemptAt: { $gte: new Date(0),
      $lt: new Date(now.getTime() - thresholds['risk.decayDays'] * DAY) } }),
    Plan.distinct('owner', { status: 'active', deletedAt: null,
      sessions: { $elemMatch: { status: 'planned', startAt: { $lt: now } } } }),
    Assessment.distinct('owner', { ...submitted, verificationRequired: true }),
    QuestionIssue.countDocuments({ status: 'open' }),
    AiAssist.countDocuments({ reported: true, deletedAt: null }),
    Feedback.countDocuments({ status: { $in: ['open', 'in_progress'] }, deletedAt: null }),
    counts(Assessment, '$aiHelpLevel', submitted),
    AiUsage.aggregate([
      { $match: { createdAt: { $gte: since } } },
      { $group: { _id: null, requests: { $sum: 1 }, errors: { $sum: { $cond: ['$success', 0, 1] } },
        priced: { $sum: { $cond: [{ $isNumber: '$estimatedCostUsd' }, 1, 0] } },
        cost: { $sum: '$estimatedCostUsd' } } },
    ]),
    AiUsage.findOne().sort({ createdAt: -1 }).select('success createdAt model').lean(),
    monitor.health(),
    monitor.metrics(),
    SystemEvent.find({ level: 'error' }).sort({ createdAt: -1 }).limit(5).select('status message createdAt').lean(),
    SystemAlert.find({ active: true }).sort({ updatedAt: -1 }).select('message value threshold acknowledgedAt').lean(),
    storage().catch(() => null),
    Backup.findOne({ status: 'ready' }).sort({ createdAt: -1 }).select('createdAt sizeBytes').lean(),
    AuditLog.find({ action: { $ne: 'rbac.access_denied' } }).sort({ createdAt: -1 }).limit(8)
      .select('action targetType createdAt actor').populate({ path: 'actor', select: 'fullName role', match: { role: 'admin' } }).lean(),
  ]);
  const usage = usageRows[0] ?? { requests: 0, errors: 0, priced: 0 };
  return {
    users: { roles, active, locked, dailyUsers, weeklyUsers, registrations },
    subjectCount, documents: { shared: sharedDocuments, personal: personalDocuments }, attempts, mastery,
    risk: { weak: weak.length, decay: decay.length, behind: behind.length, ai: aiRisk.length },
    pending: { questions: issueCount, ai: aiReports, feedback },
    ai: {
      requests: usage.requests, errors: usage.errors, estimatedCostUsd: usage.priced ? usage.cost : null,
      assistance, status: !env.GEMINI_API_KEY ? 'unconfigured' : !latestAi ? 'unknown' : latestAi.success ? 'ok' : 'error',
      checkedAt: latestAi?.createdAt ?? null,
    },
    system: { health, metrics, errors, alerts, disk, backup, audits: audits.filter((row) => row.actor) },
  };
}

module.exports = { dashboardOverview };
