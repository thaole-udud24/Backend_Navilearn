const dns = require('dns');
const crypto = require('crypto');
require('dotenv').config();

const mongoose = require('mongoose');
require('../src/modules/account/account.auth.model');
const SystemEvent = require('../src/shared/system-event.model');
const service = require('../src/modules/monitoring/system-monitor.service');

const dbName = `mon_t_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;

async function main() {
  dns.setServers(['8.8.8.8', '8.8.4.4', '1.1.1.1']);
  await mongoose.connect(process.env.MONGODB_URI, { dbName, serverSelectionTimeoutMS: 10000 });
  const actorId = new mongoose.Types.ObjectId();
  await SystemEvent.create([
    { level: 'info', method: 'GET', path: '/test/ok', status: 200, durationMs: 10 },
    { level: 'error', method: 'GET', path: '/test/fail', status: 500, durationMs: 100 },
  ]);
  const logs = await service.logs({ page: 1, limit: 20, level: 'error' });
  if (logs.meta.total !== 1 || logs.items[0].status !== 500) throw new Error('System log filter failed');
  const metrics = await service.metrics();
  if (metrics.requestCount !== 2 || metrics.errorRatePercent !== 50 || metrics.p95LatencyMs !== 100) {
    throw new Error('System metrics failed');
  }
  await service.setThresholds(actorId, { errorRatePercent: 10, maxP95LatencyMs: 50, maxMemoryMb: 1048576 }, '127.0.0.1');
  const alerts = await service.refreshAlerts();
  if (!alerts.some((item) => item.code === 'high_error_rate') || !alerts.some((item) => item.code === 'high_latency')) {
    throw new Error('System alerts failed');
  }
  await service.acknowledgeAlert(String(alerts[0]._id), actorId, '127.0.0.1');
  const history = await service.auditLogs({ page: 1, limit: 20 }, true);
  if (!history.items.some((item) => item.action === 'monitoring.thresholds.update')) {
    throw new Error('Configuration history failed');
  }
  console.log('System logs, metrics, alerts and config history passed');
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (mongoose.connection.readyState === 1) await mongoose.connection.db.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});
