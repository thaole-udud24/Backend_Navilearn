const mongoose = require('mongoose');
const ApiError = require('../../utils/ApiError');
const { parsePagination, buildMeta } = require('../../utils/pagination');
const audit = require('../../shared/audit-log');
const User = require('../account/account.auth.model');
const LoginLog = require('../account/account.loginlog.model');
const Concept = require('../knowledge/knowledge.model');
const StudentSubject = require('../student-subject/student-subject.model');
const StudentDocument = require('../student-document/student-document.model');
const Asset = require('../asset/asset.model');
const Assessment = require('../assessment/assessment.model');
const AssessmentConfig = require('../assessment-config/assessment-config.model');
const Mastery = require('../mastery/mastery.model');
const Feedback = require('../admin-report/admin-report.model');
const AiAssist = require('../ai-assist/ai-assist.model');
const QuestionIssue = require('../question-bank/question-issue-report.model');
const SavedReport = require('./admin-analytics.model');
const { getRiskHistory } = require('./risk-snapshot.service');

const dateRange = ({ from, to }) => ({ $gte: new Date(`${from}T00:00:00.000Z`),
  $lt: new Date(Date.parse(`${to}T00:00:00.000Z`) + 86400000) });
const oid = (value) => new mongoose.Types.ObjectId(value);
const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);

async function subjectScope(subjectId) {
  const concepts = await Concept.find({ deletedAt: null }).select('_id name parentConcept').lean();
  const byId = new Map(concepts.map((item) => [String(item._id), item]));
  const roots = concepts.filter((item) => !item.parentConcept);
  if (subjectId && !roots.some((item) => String(item._id) === subjectId)) throw ApiError.notFound('Không tìm thấy môn học');
  const rootOf = (conceptId) => {
    let current = byId.get(String(conceptId));
    const visited = new Set();
    while (current?.parentConcept && !visited.has(String(current._id))) {
      visited.add(String(current._id));
      current = byId.get(String(current.parentConcept));
    }
    return current && !current.parentConcept ? current : null;
  };
  const ids = subjectId ? concepts.filter((item) => String(rootOf(item._id)?._id) === subjectId).map((item) => item._id) : null;
  return { roots, rootOf, ids, selected: subjectId ? oid(subjectId) : null };
}

async function listSubjects() {
  return Concept.find({ parentConcept: null, deletedAt: null, status: 'active' })
    .select('_id name').sort({ name: 1 }).lean();
}

async function getSnapshot(filters) {
  const range = dateRange(filters);
  const scope = await subjectScope(filters.subjectId);
  const conceptMatch = scope.ids ? { concept: { $in: scope.ids } } : {};
  const enrollmentMatch = { deletedAt: null, createdAt: range,
    ...(scope.selected ? { concept: scope.selected } : {}) };
  const assessmentMatch = { deletedAt: null, status: 'submitted', submittedAt: range, ...conceptMatch };
  const masteryMatch = { deletedAt: null, ...conceptMatch };

  const [roles, registrations, activeUsers, enrollmentRows, personalDocuments, sharedDocuments,
    attemptRows, dailyAttempts, masteryRows, feedback, aiReports, questionIssues, risk] = await Promise.all([
    User.aggregate([{ $group: { _id: '$role', count: { $sum: 1 } } }]),
    User.countDocuments({ createdAt: range }),
    LoginLog.distinct('user', { success: true, user: { $ne: null }, createdAt: range }),
    StudentSubject.aggregate([{ $match: enrollmentMatch }, { $group: { _id: '$concept', enrollments: { $sum: 1 } } }]),
    StudentDocument.countDocuments({ status: 'active', deletedAt: null, createdAt: range, ...conceptMatch }),
    Asset.countDocuments({ status: 'active', deletedAt: null, createdAt: range, ...conceptMatch }),
    Assessment.aggregate([
      { $match: assessmentMatch },
      { $lookup: { from: AssessmentConfig.collection.name, localField: 'assessmentConfig', foreignField: '_id', as: 'config' } },
      { $group: { _id: { $ifNull: [{ $arrayElemAt: ['$config.kind', 0] }, 'unknown'] },
        attempts: { $sum: 1 }, passed: { $sum: { $cond: ['$passed', 1, 0] } }, scoreTotal: { $sum: '$score' } } },
    ]),
    Assessment.aggregate([
      { $match: assessmentMatch },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$submittedAt', timezone: 'UTC' } }, attempts: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]),
    Mastery.aggregate([{ $match: masteryMatch }, { $bucket: { groupBy: '$score', boundaries: [0, 30, 60, 80, 101],
      default: 'unknown', output: { count: { $sum: 1 }, scoreTotal: { $sum: '$score' } } } }]),
    Feedback.countDocuments({ deletedAt: null, createdAt: range }),
    AiAssist.countDocuments({ reported: true, deletedAt: null, reportedAt: range }),
    QuestionIssue.countDocuments({ createdAt: range }),
    getRiskHistory(filters),
  ]);

  const bySubjectMap = new Map();
  for (const row of enrollmentRows) {
    const root = row._id ? scope.rootOf(row._id) : null;
    const key = root ? String(root._id) : 'custom';
    const item = bySubjectMap.get(key) || { subjectId: root ? String(root._id) : null,
      name: root?.name || 'Môn tự tạo', enrollments: 0 };
    item.enrollments += row.enrollments;
    bySubjectMap.set(key, item);
  }
  const byKind = attemptRows.map((row) => ({ kind: row._id, attempts: row.attempts,
    passRate: row.attempts ? Math.round(row.passed * 100 / row.attempts) : 0,
    averageScore: row.attempts ? Math.round(row.scoreTotal / row.attempts * 10) / 10 : 0 }));
  const attempts = sum(attemptRows, 'attempts');
  const masteryCount = sum(masteryRows, 'count');
  return {
    filters, generatedAt: new Date(), timezone: 'UTC',
    users: { byRole: Object.fromEntries(roles.map((row) => [row._id, row.count])),
      registrations, activeUsers: activeUsers.length, scope: 'global' },
    subjects: { enrollments: sum(enrollmentRows, 'enrollments'), bySubject: [...bySubjectMap.values()].sort((a, b) => b.enrollments - a.enrollments),
      personalDocuments, sharedDocuments },
    assessments: { totalAttempts: attempts, passed: sum(attemptRows, 'passed'),
      averageScore: attempts ? Math.round(sum(attemptRows, 'scoreTotal') / attempts * 10) / 10 : 0,
      byKind, byDay: dailyAttempts.map((row) => ({ date: row._id, attempts: row.attempts })) },
    mastery: { asOfCurrent: true, total: masteryCount,
      averageScore: masteryCount ? Math.round(sum(masteryRows, 'scoreTotal') / masteryCount * 10) / 10 : 0,
      distribution: Object.fromEntries(masteryRows.map((row) => [String(row._id), row.count])) },
    support: { feedbackReports: feedback, aiAnswerReports: aiReports, questionIssueReports: questionIssues,
      scope: 'global' },
    risk: { ...risk, scope: 'global', source: 'daily-snapshots' },
  };
}

async function metricValue(metric, range, subjectId) {
  const scope = await subjectScope(subjectId);
  const date = dateRange(range);
  const conceptMatch = scope.ids ? { concept: { $in: scope.ids } } : {};
  if (metric === 'registrations') return User.countDocuments({ createdAt: date });
  if (metric === 'activeUsers') return (await LoginLog.distinct('user', { success: true, user: { $ne: null }, createdAt: date })).length;
  if (metric === 'subjectEnrollments') return StudentSubject.countDocuments({ deletedAt: null, createdAt: date,
    ...(scope.selected ? { concept: scope.selected } : {}) });
  if (metric === 'documentUploads') {
    const [personal, shared] = await Promise.all([
      StudentDocument.countDocuments({ status: 'active', deletedAt: null, createdAt: date, ...conceptMatch }),
      Asset.countDocuments({ status: 'active', deletedAt: null, createdAt: date, ...conceptMatch }),
    ]);
    return personal + shared;
  }
  if (metric === 'assessmentAttempts') return Assessment.countDocuments({ deletedAt: null, status: 'submitted', submittedAt: date, ...conceptMatch });
  return Feedback.countDocuments({ deletedAt: null, createdAt: date });
}

async function compare(query) {
  const first = { from: query.from1, to: query.to1 };
  const second = { from: query.from2, to: query.to2 };
  const [firstValue, secondValue] = await Promise.all([
    metricValue(query.metric, first, query.subjectId), metricValue(query.metric, second, query.subjectId),
  ]);
  return { metric: query.metric, subjectId: query.subjectId || null,
    periods: [{ ...first, value: firstValue }, { ...second, value: secondValue }],
    difference: secondValue - firstValue,
    percentChange: firstValue ? Math.round((secondValue - firstValue) * 10000 / firstValue) / 100 : null,
    scope: ['registrations', 'activeUsers', 'feedbackReports'].includes(query.metric) ? 'global' : 'subject-filtered' };
}

async function createReport(input, adminId, ip) {
  const { title, ...filters } = input;
  const snapshot = await getSnapshot(filters);
  const item = await SavedReport.create({ title, createdBy: adminId, filters, snapshot });
  await audit.record({ actorId: adminId, action: 'admin.analytics.create', targetType: 'admin_analytics_report',
    targetId: String(item._id), meta: { title }, ip });
  return item;
}

async function listReports(query) {
  const { page, limit, skip } = parsePagination(query);
  const [items, total] = await Promise.all([
    SavedReport.find({}).sort({ createdAt: -1 }).skip(skip).limit(limit).select('-snapshot').lean(),
    SavedReport.countDocuments({}),
  ]);
  return { items, meta: buildMeta(page, limit, total) };
}

async function getReport(id) {
  const item = await SavedReport.findById(id).lean();
  if (!item) throw ApiError.notFound('Không tìm thấy báo cáo');
  return item;
}

async function deleteReport(id, adminId, ip) {
  const item = await SavedReport.findById(id);
  if (!item) throw ApiError.notFound('Không tìm thấy báo cáo');
  await item.softDelete();
  await audit.record({ actorId: adminId, action: 'admin.analytics.delete', targetType: 'admin_analytics_report',
    targetId: id, ip });
}

module.exports = { listSubjects, getSnapshot, compare, createReport, listReports, getReport, deleteReport };
