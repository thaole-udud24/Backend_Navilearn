process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/navilearn_test';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_access_secret';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret';

jest.mock('./ai-config.service', () => ({ testCurrentConfig: jest.fn() }));

const request = require('supertest');
const jwt = require('jsonwebtoken');
jest.mock('../../shared/access-session');

const app = require('../../app');
const service = require('./ai-config.service');

const url = '/api/v1/ai-config-items/current/test';
const tokenFor = (role) =>
  jwt.sign({ sub: '64b000000000000000000001', role, sid: 'test' }, process.env.JWT_ACCESS_SECRET);

describe('BE-AIC-04 test current AI configuration', () => {
  beforeEach(() => jest.clearAllMocks());

  it('requires an admin session', async () => {
    expect((await request(app).post(url).send({ question: 'Hello' })).status).toBe(401);
    expect(
      (
        await request(app)
          .post(url)
          .set('Authorization', `Bearer ${tokenFor('student')}`)
          .send({ question: 'Hello' })
      ).status,
    ).toBe(403);
  });

  it('rejects an empty or oversized question and unexpected fields', async () => {
    for (const body of [
      { question: '  ' },
      { question: 'x'.repeat(2001) },
      { question: 'Hi', model: 'other' },
    ]) {
      const res = await request(app)
        .post(url)
        .set('Authorization', `Bearer ${tokenFor('admin')}`)
        .send(body);
      expect(res.status).toBe(400);
    }
    expect(service.testCurrentConfig).not.toHaveBeenCalled();
  });

  it('returns the trial result without persisting the prompt', async () => {
    const result = {
      answer: 'Xin chào',
      provider: 'gemini',
      model: 'gemini-test',
      maxOutputTokens: 256,
      latencyMs: 31,
    };
    service.testCurrentConfig.mockResolvedValue(result);
    const res = await request(app)
      .post(url)
      .set('Authorization', `Bearer ${tokenFor('admin')}`)
      .send({ question: '  Xin chào  ' });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(result);
    expect(service.testCurrentConfig).toHaveBeenCalledWith(
      '64b000000000000000000001',
      'Xin chào',
      expect.any(String),
    );
  });
});
