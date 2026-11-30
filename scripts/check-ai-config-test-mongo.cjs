// Real MongoDB + HTTP smoke test for BE-AIC-04. Gemini is stubbed; no external AI request is sent.
require('dotenv').config();
process.env.GEMINI_API_KEY = 'local-smoke-test-key';

const dns = require('dns');
const { randomBytes } = require('crypto');
const assert = require('assert/strict');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const request = require('supertest');
const { GoogleGenerativeAI } = require('@google/generative-ai');

let modelOptions;
GoogleGenerativeAI.prototype.getGenerativeModel = function getGenerativeModel(options) {
  modelOptions = options;
  return { generateContent: async () => ({ response: { text: () => 'Câu trả lời thử' } }) };
};

const app = require('../src/app');
const AiServiceSettings = require('../src/modules/ai-config/ai-config.settings.model');
const { AuditLog } = require('../src/shared/audit-log');

const dbName = `aic4_t_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
if (!process.env.MONGODB_URI || !process.env.JWT_ACCESS_SECRET) {
  throw new Error('MONGODB_URI and JWT_ACCESS_SECRET must be configured');
}

async function main() {
  dns.setServers(['8.8.8.8', '8.8.4.4', '1.1.1.1']);
  let connected = false;
  try {
    await mongoose.connect(process.env.MONGODB_URI, { dbName, serverSelectionTimeoutMS: 10000 });
    connected = true;
    await AiServiceSettings.create({
      _id: 'current',
      model: 'gemini-smoke',
      maxPromptChars: 100,
      maxOutputTokensPerRequest: 64,
      features: { qa: true },
    });

    const adminId = new mongoose.Types.ObjectId();
    const token = jwt.sign(
      { sub: String(adminId), role: 'admin', sid: 'aic4-smoke' },
      process.env.JWT_ACCESS_SECRET,
    );
    const url = '/api/v1/ai-config-items/current/test';
    const success = await request(app)
      .post(url)
      .set('Authorization', `Bearer ${token}`)
      .send({ question: 'Xin chào' });
    assert.equal(success.status, 200);
    assert.equal(success.body.data.answer, 'Câu trả lời thử');
    assert.equal(success.body.data.model, 'gemini-smoke');
    assert.equal(success.body.data.maxOutputTokens, 64);
    assert.deepEqual(modelOptions, { model: 'gemini-smoke', generationConfig: { maxOutputTokens: 64 } });

    await AiServiceSettings.updateOne({ _id: 'current' }, { $set: { 'features.qa': false } });
    const disabled = await request(app)
      .post(url)
      .set('Authorization', `Bearer ${token}`)
      .send({ question: 'Xin chào' });
    assert.equal(disabled.status, 503);
    assert.equal(disabled.body.code, 'AI_FEATURE_DISABLED');

    const logs = await AuditLog.find({ action: 'ai.config.test' }).lean();
    assert.equal(logs.length, 2);
    assert.equal(logs.filter((entry) => entry.meta.success).length, 1);
    assert.equal(logs.filter((entry) => !entry.meta.success).length, 1);
    assert(!JSON.stringify(logs).includes('Xin chào'));
    assert(!JSON.stringify(logs).includes('Câu trả lời thử'));

    console.log('PASS MongoDB AI config test smoke: current model/limits, feature gate, audit privacy');
  } finally {
    if (connected) {
      if (!/^aic4_t_[0-9a-z]+_[0-9a-f]{8}$/.test(mongoose.connection.name)) {
        throw new Error('Refusing to remove a database outside the AIC-04 smoke test');
      }
      await mongoose.connection.dropDatabase();
    }
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(`AI config test MongoDB smoke failed: ${err.name}: ${err.message}`);
  process.exitCode = 1;
});
