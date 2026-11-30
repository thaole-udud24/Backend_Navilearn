// Real MongoDB smoke test for BE-AIC-03. Uses and removes only its own random database.
require('dotenv').config();
const dns = require('dns');
const { randomBytes } = require('crypto');
const assert = require('assert/strict');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const request = require('supertest');

const app = require('../src/app');
const configService = require('../src/modules/ai-config/ai-config.service');
const ai = require('../src/integrations/ai');
const { AuditLog } = require('../src/shared/audit-log');

const dbName = `aic_t_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
if (!process.env.MONGODB_URI || !process.env.JWT_ACCESS_SECRET) {
  throw new Error('MONGODB_URI and JWT_ACCESS_SECRET must be configured');
}

async function main() {
  dns.setServers(['8.8.8.8', '8.8.4.4', '1.1.1.1']);
  let connected = false;
  try {
    await mongoose.connect(process.env.MONGODB_URI, { dbName, serverSelectionTimeoutMS: 10000 });
    connected = true;
    const owner = new mongoose.Types.ObjectId();
    const token = (role) =>
      jwt.sign({ sub: String(owner), role, sid: 'aic-smoke' }, process.env.JWT_ACCESS_SECRET);
    const url = '/api/v1/ai-config-items/current/features/qa';

    const initial = await configService.getCurrentConfig();
    assert.equal(initial.features.qa, true);
    assert.equal((await request(app).patch(url).send({ enabled: false })).status, 401);
    assert.equal(
      (
        await request(app)
          .patch(url)
          .set('Authorization', `Bearer ${token('student')}`)
          .send({ enabled: false })
      ).status,
      403,
    );
    assert.equal(
      (
        await request(app)
          .patch(url)
          .set('Authorization', `Bearer ${token('admin')}`)
          .send({ enabled: 'false' })
      ).status,
      400,
    );

    const disabled = await request(app)
      .patch(url)
      .set('Authorization', `Bearer ${token('admin')}`)
      .send({ enabled: false });
    assert.equal(disabled.status, 200);
    assert.equal(disabled.body.data.features.qa, false);
    assert.equal(disabled.body.data.features.explain_wrong, true);
    await assert.rejects(
      ai.ask('hello', 'qa'),
      (err) => err.code === 'AI_FEATURE_DISABLED' && err.status === 503,
    );

    const current = await request(app)
      .get('/api/v1/ai-config-items/current')
      .set('Authorization', `Bearer ${token('admin')}`);
    assert.equal(current.status, 200);
    assert.equal(current.body.data.features.qa, false);

    const enabled = await request(app)
      .patch(url)
      .set('Authorization', `Bearer ${token('admin')}`)
      .send({ enabled: true });
    assert.equal(enabled.status, 200);
    assert.equal(enabled.body.data.features.qa, true);
    assert.equal(await AuditLog.countDocuments({ action: 'ai.feature.toggle', targetId: 'qa' }), 2);

    console.log('PASS MongoDB AI feature smoke: RBAC, validation, persistence, enforcement, audit');
  } finally {
    if (connected) {
      if (!/^aic_t_[0-9a-z]+_[0-9a-f]{8}$/.test(mongoose.connection.name)) {
        throw new Error('Refusing to remove a database outside the AI feature smoke test');
      }
      await mongoose.connection.dropDatabase();
    }
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(`AI feature MongoDB smoke failed: ${err.name}: ${err.message}`);
  process.exitCode = 1;
});
