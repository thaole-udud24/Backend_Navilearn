process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/navilearn_test';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_access_secret';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret';

jest.mock('../../shared/access-session');
jest.mock('../../integrations/ai/usage.model', () => ({ aggregate: jest.fn() }));
jest.mock('../assessment/assessment.model', () => ({ aggregate: jest.fn() }));

const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../../app');
const AiUsage = require('../../integrations/ai/usage.model');
const Assessment = require('../assessment/assessment.model');

const auth = (role) => ({ Authorization: `Bearer ${jwt.sign({ sub: '64b000000000000000000001', role, sid: 'test' }, process.env.JWT_ACCESS_SECRET)}` });
const range = '?from=2026-11-01&to=2026-11-02';

describe('BE-AIC-05/06 AI analytics', () => {
  beforeEach(() => jest.clearAllMocks());

  it('restricts both reports to administrators and validates the date range', async () => {
    for (const endpoint of ['usage', 'help-distribution']) {
      const url = `/api/v1/ai-config-items/${endpoint}`;
      expect((await request(app).get(url + range)).status).toBe(401);
      expect((await request(app).get(url + range).set(auth('student'))).status).toBe(403);
      for (const query of ['?from=2026-02-30&to=2026-03-01', '?from=2026-11-03&to=2026-11-02', '?from=2026-01-01&to=2026-11-02']) {
        expect((await request(app).get(url + query).set(auth('admin'))).status).toBe(400);
      }
    }
    expect(AiUsage.aggregate).not.toHaveBeenCalled();
    expect(Assessment.aggregate).not.toHaveBeenCalled();
  });

  it('groups actual provider calls and includes days with no calls', async () => {
    AiUsage.aggregate.mockResolvedValue([
      { _id: { day: '2026-11-01', feature: 'qa' }, requests: 3, errors: 1, inputTokens: 120, outputTokens: 40, pricedRequests: 2, estimatedCostUsd: 0.02 },
    ]);
    const response = await request(app).get(`/api/v1/ai-config-items/usage${range}`).set(auth('admin'));
    expect(response.status).toBe(200);
    expect(response.body.data.totals).toMatchObject({ requests: 3, errors: 1, estimatedCostUsd: 0.02 });
    expect(response.body.data.days).toEqual([{ date: '2026-11-01', requests: 3, errors: 1 }, { date: '2026-11-02', requests: 0, errors: 0 }]);
    expect(AiUsage.aggregate.mock.calls[0][0][0].$match.createdAt.$lt.toISOString()).toBe('2026-11-03T00:00:00.000Z');
  });

  it('zero fills help levels and excludes independent checks', async () => {
    Assessment.aggregate.mockResolvedValue([{ _id: 0, attempts: 3, helpCount: 0, ratioSum: 0, verificationRequired: 0 }, { _id: 2, attempts: 1, helpCount: 4, ratioSum: 0.5, verificationRequired: 1 }]);
    const response = await request(app).get(`/api/v1/ai-config-items/help-distribution${range}`).set(auth('admin'));
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ totalAttempts: 4, assistedAttempts: 1, helpCount: 4, verificationRequired: 1, averageHelpRatio: 0.125 });
    expect(response.body.data.levels).toEqual([
      { level: 0, attempts: 3, percent: 75 }, { level: 1, attempts: 0, percent: 0 },
      { level: 2, attempts: 1, percent: 25 }, { level: 3, attempts: 0, percent: 0 }, { level: 4, attempts: 0, percent: 0 },
    ]);
    expect(Assessment.aggregate.mock.calls[0][0][0].$match.independentCheck).toEqual({ $ne: true });
  });
});
