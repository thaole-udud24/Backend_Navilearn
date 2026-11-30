const mongoose = require('mongoose');
const ApiError = require('../../utils/ApiError');
const { AuditLog, record } = require('../../shared/audit-log');
const SystemEvent = require('../../shared/system-event.model');
const SystemSettings = require('./system-settings.model');
const SystemAlert = require('./system-alert.model');
const BusinessRule = require('../business-rule/business-rule.model');

const DEFAULT_THRESHOLDS = Object.freeze({ errorRatePercent: 5, maxP95LatencyMs: 2000, maxMemoryMb: 1024 });
const CONFIG_ACTIONS = [/^ai\.feature\.toggle$/, /^ai\.config\.update$/, /^monitoring\.thresholds\.update$/, /^data\..*\.update$/];

function eventFilter(query) {
  const filter = {};
  if (query.level) filter.level = query.level;
  if (query.status) filter.status = query.status;
  if (query.from || query.to) {
    filter.createdAt = {};
    if (query.from) filter.createdAt.$gte = query.from;
    if (query.to) filter.createdAt.$lte = query.to;
  }
  return filter;
}

async function logs(query) {
  const filter = eventFilter(query);
  const [items, total] = await Promise.all([
    SystemEvent.find(filter).sort({ createdAt: -1 }).skip((query.page - 1) * query.limit).limit(query.limit).lean(),
    SystemEvent.countDocuments(filter),
  ]);
  return { items, meta: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) } };
}

async function health() {
  return {
    status: mongoose.connection.readyState === 1 ? 'ok' : 'degraded',
    database: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    uptimeSeconds: Math.floor(process.uptime()),
    checkedAt: new Date(),
  };
}

async function metrics() {
  const since = new Date(Date.now() - 60 * 60 * 1000);
  const events = await SystemEvent.find({ createdAt: { $gte: since } }).select('status durationMs').lean();
  const durations = events.map((item) => item.durationMs).sort((a, b) => a - b);
  const errorCount = events.filter((item) => item.status >= 500).length;
  const memory = process.memoryUsage();
  return {
    windowMinutes: 60,
    requestCount: events.length,
    errorCount,
    errorRatePercent: events.length ? Number((100 * errorCount / events.length).toFixed(2)) : 0,
    avgLatencyMs: events.length ? Number((durations.reduce((sum, item) => sum + item, 0) / events.length).toFixed(2)) : 0,
    p95LatencyMs: durations.length ? Number(durations[Math.ceil(durations.length * 0.95) - 1].toFixed(2)) : 0,
    memoryMb: Number((memory.rss / 1048576).toFixed(2)),
    uptimeSeconds: Math.floor(process.uptime()),
  };
}

async function getThresholds() {
  const saved = await SystemSettings.findById('current').lean();
  return {
    errorRatePercent: saved?.errorRatePercent ?? DEFAULT_THRESHOLDS.errorRatePercent,
    maxP95LatencyMs: saved?.maxP95LatencyMs ?? DEFAULT_THRESHOLDS.maxP95LatencyMs,
    maxMemoryMb: saved?.maxMemoryMb ?? DEFAULT_THRESHOLDS.maxMemoryMb,
    updatedAt: saved?.updatedAt ?? null,
  };
}

async function setThresholds(actorId, input, ip) {
  const before = await getThresholds();
  await SystemSettings.findByIdAndUpdate('current', { $set: { ...input, updatedBy: actorId } }, { upsert: true, runValidators: true });
  await record({ actorId, action: 'monitoring.thresholds.update', targetType: 'system_settings', targetId: 'current', meta: { before, after: input }, ip });
  return getThresholds();
}

async function refreshAlerts() {
  const [stats, thresholds] = await Promise.all([metrics(), getThresholds()]);
  const checks = [
    ['high_error_rate', stats.errorRatePercent, thresholds.errorRatePercent, 'Tỷ lệ lỗi vượt ngưỡng'],
    ['high_latency', stats.p95LatencyMs, thresholds.maxP95LatencyMs, 'Độ trễ P95 vượt ngưỡng'],
    ['high_memory', stats.memoryMb, thresholds.maxMemoryMb, 'Bộ nhớ vượt ngưỡng'],
  ];
  for (const [code, value, threshold, message] of checks) {
    if (value > threshold) {
      const existing = await SystemAlert.findOne({ code });
      if (!existing || !existing.active) {
        await SystemAlert.findOneAndUpdate({ code }, { $set: { level: 'warning', message, value, threshold, active: true, acknowledgedAt: null, acknowledgedBy: null } }, { upsert: true });
      } else {
        await SystemAlert.updateOne({ code }, { $set: { value, threshold } });
      }
    } else {
      await SystemAlert.updateOne({ code, active: true }, { $set: { active: false } });
    }
  }
  return SystemAlert.find({ active: true }).sort({ updatedAt: -1 }).lean();
}

async function acknowledgeAlert(id, actorId, ip) {
  const alert = await SystemAlert.findOneAndUpdate(
    { _id: id, active: true, acknowledgedAt: null },
    { $set: { acknowledgedAt: new Date(), acknowledgedBy: actorId } },
    { new: true },
  );
  if (!alert) throw ApiError.notFound('Active unacknowledged alert not found');
  await record({ actorId, action: 'monitoring.alert.acknowledge', targetType: 'system_alert', targetId: id, ip });
  return alert;
}

async function auditLogs(query, configOnly = false) {
  const filter = {};
  if (configOnly) filter.action = { $in: CONFIG_ACTIONS };
  if (query.from || query.to) {
    filter.createdAt = {};
    if (query.from) filter.createdAt.$gte = query.from;
    if (query.to) filter.createdAt.$lte = query.to;
  }
  const [items, total] = await Promise.all([
    configOnly
      ? AuditLog.find(filter).sort({ createdAt: -1 }).populate('actor', 'email fullName').lean()
      : AuditLog.find(filter).sort({ createdAt: -1 }).skip((query.page - 1) * query.limit).limit(query.limit).populate('actor', 'email fullName').lean(),
    AuditLog.countDocuments(filter),
  ]);
  if (configOnly) {
    const rules = await BusinessRule.find({ 'history.0': { $exists: true } })
      .select('ruleCode name history').populate('history.changedBy', 'email fullName').lean();
    const ruleEntries = rules.flatMap((rule) => rule.history
      .filter((entry) => (!query.from || entry.changedAt >= query.from) && (!query.to || entry.changedAt <= query.to))
      .map((entry) => ({
        action: 'business_rule.update', targetType: 'business_rule', targetId: rule.ruleCode,
        meta: { name: rule.name, oldValue: entry.oldValue, newValue: entry.newValue, reason: entry.reason },
        actor: entry.changedBy, createdAt: entry.changedAt,
      })));
    const all = [...items, ...ruleEntries].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return {
      items: all.slice((query.page - 1) * query.limit, query.page * query.limit),
      meta: { page: query.page, limit: query.limit, total: total + ruleEntries.length, totalPages: Math.ceil((total + ruleEntries.length) / query.limit) },
    };
  }
  return { items, meta: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) } };
}

function csvCell(value) {
  const raw = String(value ?? '').replace(/^[\s]*[=+@-]/, "'$&");
  return `"${raw.replace(/"/g, '""')}"`;
}

async function exportLogs(query) {
  const filter = eventFilter(query);
  const records = await SystemEvent.find(filter).sort({ createdAt: -1 }).limit(10000).lean();
  return ['createdAt,level,method,path,status,durationMs,errorCode', ...records.map((item) =>
    [item.createdAt?.toISOString(), item.level, item.method, item.path, item.status, item.durationMs, item.message].map(csvCell).join(','),
  )].join('\r\n');
}

let alertScanBusy = false;
function startAlertMonitor(logger) {
  const scan = async () => {
    if (alertScanBusy) return;
    alertScanBusy = true;
    try { await refreshAlerts(); }
    catch (error) { logger.error({ err: error }, 'System alert scan failed'); }
    finally { alertScanBusy = false; }
  };
  const timer = setInterval(scan, 5 * 60 * 1000);
  timer.unref();
  void scan();
  return () => clearInterval(timer);
}

module.exports = { logs, health, metrics, getThresholds, setThresholds, refreshAlerts, acknowledgeAlert,
  auditLogs, exportLogs, startAlertMonitor };
