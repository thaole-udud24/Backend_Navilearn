// Real MongoDB smoke test for BE-RSK-01/02. Uses and removes only its own random database.
require('dotenv').config();
const dns = require('dns');
const { randomBytes } = require('crypto');
const assert = require('assert/strict');
const mongoose = require('mongoose');
const request = require('supertest');

const app = require('../src/app');
const PlanningItem = require('../src/modules/planning/planning.model');
const NotificationItem = require('../src/modules/notification/notification.model');
const riskService = require('../src/modules/risk/risk.service');
const { scanFallingBehind, startFallingBehindJob } = require('../src/modules/risk/risk.job');
const { seedSmokeAccount } = require('./smoke-account.cjs');

const dbName = `rsk_t_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
if (!process.env.MONGODB_URI || !process.env.JWT_ACCESS_SECRET) {
  throw new Error('MONGODB_URI and JWT_ACCESS_SECRET must be configured');
}

async function main() {
  dns.setServers(['8.8.8.8', '8.8.4.4', '1.1.1.1']);
  let connected = false;
  try {
    await mongoose.connect(process.env.MONGODB_URI, { dbName, serverSelectionTimeoutMS: 10000 });
    connected = true;
    await NotificationItem.init(); // Ensure the deduplication index exists before parallel scans.

    const [{ accessToken: adminToken }, { userId: owner, accessToken: studentToken }] = await Promise.all([
      seedSmokeAccount('admin'), seedSmokeAccount('student'),
    ]);
    const concept = new mongoose.Types.ObjectId();
    const yesterday = new Date(Date.now() - 86400000);
    const latePlan = await PlanningItem.create({
      owner,
      title: 'Kế hoạch kiểm thử thủ công',
      status: 'active',
      sessions: [
        { concept, startAt: yesterday, durationMin: 30, status: 'planned' },
        { concept, startAt: yesterday, durationMin: 30, status: 'done' },
        { concept, startAt: yesterday, durationMin: 30, status: 'cancelled' },
      ],
    });

    assert.equal((await request(app).get('/api/v1/risk-items/warnings')).status, 401);
    assert.equal(
      (
        await request(app)
          .get('/api/v1/risk-items/warnings')
          .set('Authorization', `Bearer ${adminToken}`)
      ).status,
      403,
    );

    const response = await request(app)
      .get('/api/v1/risk-items/warnings')
      .set('Authorization', `Bearer ${studentToken}`);
    assert.equal(response.status, 200);
    assert.equal(response.body.success, true);
    const key = `schedule:${latePlan._id}:__plan__`;
    assert(
      response.body.data.some((warning) => warning.key === key),
      'Manual plan warning missing from API',
    );

    const stopJob = startFallingBehindJob();
    try {
      let found = false;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        found = (await NotificationItem.countDocuments({ owner, riskWarningKey: key })) === 1;
        if (found) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      assert(found, 'Background job did not create a notification');
    } finally {
      stopJob();
    }
    const second = await scanFallingBehind();
    assert.equal(second.notificationsCreated, 0);
    assert.equal(await NotificationItem.countDocuments({ owner, riskWarningKey: key }), 1);

    // Push the late plan to page 2; the warning must still be visible.
    await PlanningItem.insertMany(
      Array.from({ length: 100 }, (_, i) => ({
        owner,
        title: `Kế hoạch đúng tiến độ ${i}`,
        status: 'active',
        sessions: [],
      })),
    );
    const warnings = await riskService.listFallingBehindWarnings(owner);
    assert(
      warnings.some((warning) => warning.key === key),
      'Page 2 plan warning missing',
    );

    console.log(
      'PASS MongoDB risk smoke: auth, manual plan, cancellation, job startup/deduplication, pagination',
    );
  } finally {
    if (connected) {
      if (!/^rsk_t_[0-9a-z]+_[0-9a-f]{8}$/.test(mongoose.connection.name)) {
        throw new Error('Refusing to remove a database outside the risk smoke test');
      }
      await mongoose.connection.dropDatabase();
    }
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(`Risk MongoDB smoke failed: ${err.name}: ${err.message}`);
  process.exitCode = 1;
});
