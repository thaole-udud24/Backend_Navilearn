const AiUsage = require('../../integrations/ai/usage.model');
const Assessment = require('../assessment/assessment.model');

const bounds = ({ from, to }) => ({
  $gte: new Date(`${from}T00:00:00.000Z`),
  $lt: new Date(new Date(`${to}T00:00:00.000Z`).getTime() + 86400000),
});

const daysIn = ({ from, to }) => {
  const days = [];
  for (let time = Date.parse(`${from}T00:00:00.000Z`); time <= Date.parse(`${to}T00:00:00.000Z`); time += 86400000) {
    days.push(new Date(time).toISOString().slice(0, 10));
  }
  return days;
};

const getUsage = async (range) => {
  const rows = await AiUsage.aggregate([
    { $match: { createdAt: bounds(range) } },
    { $group: {
      _id: { day: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'UTC' } }, feature: { $ifNull: ['$feature', 'unknown'] } },
      requests: { $sum: 1 },
      errors: { $sum: { $cond: ['$success', 0, 1] } },
      inputTokens: { $sum: { $ifNull: ['$inputTokens', 0] } },
      outputTokens: { $sum: { $ifNull: ['$outputTokens', 0] } },
      pricedRequests: { $sum: { $cond: [{ $ne: [{ $ifNull: ['$estimatedCostUsd', null] }, null] }, 1, 0] } },
      estimatedCostUsd: { $sum: { $ifNull: ['$estimatedCostUsd', 0] } },
    } },
  ]);
  const days = daysIn(range).map((date) => {
    const entries = rows.filter((row) => row._id.day === date);
    return { date, requests: entries.reduce((n, row) => n + row.requests, 0), errors: entries.reduce((n, row) => n + row.errors, 0) };
  });
  const features = Object.values(rows.reduce((result, row) => {
    const key = row._id.feature;
    result[key] ||= { feature: key, requests: 0, errors: 0 };
    result[key].requests += row.requests;
    result[key].errors += row.errors;
    return result;
  }, {})).sort((a, b) => b.requests - a.requests);
  const totals = rows.reduce((total, row) => {
    for (const field of ['requests', 'errors', 'inputTokens', 'outputTokens', 'pricedRequests', 'estimatedCostUsd']) total[field] += row[field];
    return total;
  }, { requests: 0, errors: 0, inputTokens: 0, outputTokens: 0, pricedRequests: 0, estimatedCostUsd: 0 });
  return { range, timezone: 'UTC', retentionDays: 120, totals: { ...totals, estimatedCostUsd: totals.pricedRequests ? totals.estimatedCostUsd : null }, days, features };
};

const getHelpDistribution = async (range) => {
  const rows = await Assessment.aggregate([
    { $match: { status: 'submitted', deletedAt: null, submittedAt: bounds(range), independentCheck: { $ne: true } } },
    { $group: {
      _id: { $ifNull: ['$aiHelpLevel', 0] },
      attempts: { $sum: 1 },
      helpCount: { $sum: { $ifNull: ['$aiHelpCount', 0] } },
      ratioSum: { $sum: { $ifNull: ['$aiHelpRatio', 0] } },
      verificationRequired: { $sum: { $cond: ['$verificationRequired', 1, 0] } },
    } },
  ]);
  const total = rows.reduce((n, row) => n + row.attempts, 0);
  const levels = [0, 1, 2, 3, 4].map((level) => {
    const row = rows.find((item) => item._id === level);
    return { level, attempts: row?.attempts || 0, percent: total ? Math.round((row?.attempts || 0) * 10000 / total) / 100 : 0 };
  });
  return {
    range, timezone: 'UTC', totalAttempts: total,
    assistedAttempts: total - levels[0].attempts,
    helpCount: rows.reduce((n, row) => n + row.helpCount, 0),
    averageHelpRatio: total ? rows.reduce((n, row) => n + row.ratioSum, 0) / total : 0,
    verificationRequired: rows.reduce((n, row) => n + row.verificationRequired, 0),
    levels,
  };
};

module.exports = { getUsage, getHelpDistribution };
