const asyncHandler = require('../../utils/asyncHandler');
const { ok } = require('../../utils/response');
const service = require('./admin-insights.service');
const LoginLog = require('../account/account.loginlog.model');

const activeUsersCtrl = asyncHandler(async (req, res) => {
  const days = Number(req.query.days ?? 30);
  const unit = req.query.unit ?? 'day';
  const until = new Date();
  const since = new Date(until.getTime() - days * 86400000);
  const [result] = await LoginLog.aggregate([
    { $match: { success: true, user: { $ne: null }, createdAt: { $gte: since, $lt: until } } },
    {
      $facet: {
        total: [{ $group: { _id: '$user' } }, { $count: 'value' }],
        series: [
          {
            $group: {
              _id: {
                period: { $dateTrunc: { date: '$createdAt', unit, timezone: 'Asia/Ho_Chi_Minh', startOfWeek: 'monday' } },
                user: '$user',
              },
            },
          },
          { $group: { _id: '$_id.period', total: { $sum: 1 } } },
          { $sort: { _id: 1 } },
          { $project: { _id: 0, period: '$_id', total: 1 } },
        ],
      },
    },
  ]);
  return ok(res, { days, unit, total: result?.total[0]?.value ?? 0, series: result?.series ?? [] });
});

const subjectsCtrl = asyncHandler(async (req, res) => {
  const subjects = await service.listSubjects();
  return ok(res, subjects);
});

const learningEffectivenessCtrl = asyncHandler(async (req, res) => {
  const report = await service.learningEffectivenessReport(req.query);
  return ok(res, report);
});

const volumeCtrl = asyncHandler(async (req, res) => {
  const report = await service.volumeReport({ days: req.query.days ? Number(req.query.days) : undefined });
  return ok(res, report);
});

const topMissedCtrl = asyncHandler(async (req, res) => {
  const rows = await service.topMissedQuestions({
    limit: req.query.limit ? Number(req.query.limit) : undefined,
    concept: req.query.concept,
  });
  return ok(res, rows);
});

const exportCtrl = asyncHandler(async (req, res) => {
  const { report, ...params } = req.query;
  const csv = await service.exportReportCsv(report, {
    subjectId: params.subjectId,
    days: params.days ? Number(params.days) : undefined,
    limit: params.limit ? Number(params.limit) : undefined,
    concept: params.concept,
  });
  res.setHeader('Content-Type', 'text/csv; charset=UTF-8');
  res.setHeader('Content-Disposition', `attachment; filename="bao_cao_${report}.csv"`);
  return res.status(200).send(csv);
});

module.exports = {
  activeUsersCtrl,
  subjectsCtrl,
  learningEffectivenessCtrl,
  volumeCtrl,
  topMissedCtrl,
  exportCtrl,
};
