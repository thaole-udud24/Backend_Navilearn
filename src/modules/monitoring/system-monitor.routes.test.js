process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/navilearn_test';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_access_secret';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret';

jest.mock('./system-monitor.service', () => ({
  health: jest.fn(), logs: jest.fn(), metrics: jest.fn(), getThresholds: jest.fn(),
  setThresholds: jest.fn(), refreshAlerts: jest.fn(), acknowledgeAlert: jest.fn(),
  auditLogs: jest.fn(), exportLogs: jest.fn(),
}));

const request = require('supertest');
const jwt = require('jsonwebtoken');
jest.mock('../../shared/access-session');

const app = require('../../app');
const service = require('./system-monitor.service');

const tokenFor = (role) => jwt.sign(
  { sub: '64b000000000000000000001', role, sid: 'test' }, process.env.JWT_ACCESS_SECRET,
);

describe('system monitor admin API', () => {
  beforeEach(() => jest.clearAllMocks());

  it('restricts system logs to admins', async () => {
    expect((await request(app).get('/api/v1/system-monitor/logs')).status).toBe(401);
    const student = await request(app).get('/api/v1/system-monitor/logs')
      .set('Authorization', `Bearer ${tokenFor('student')}`);
    expect(student.status).toBe(403);
    expect(service.logs).not.toHaveBeenCalled();
  });

  it('validates filters and returns paginated logs', async () => {
    const base = request(app).get('/api/v1/system-monitor/logs')
      .set('Authorization', `Bearer ${tokenFor('admin')}`);
    expect((await base.query({ limit: 101 })).status).toBe(400);
    service.logs.mockResolvedValue({ items: [{ status: 500 }], meta: { page: 2, limit: 5, total: 1, totalPages: 1 } });
    const response = await request(app).get('/api/v1/system-monitor/logs?page=2&limit=5&level=error')
      .set('Authorization', `Bearer ${tokenFor('admin')}`);
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual([{ status: 500 }]);
    expect(service.logs).toHaveBeenCalledWith(expect.objectContaining({ page: 2, limit: 5, level: 'error' }));
  });

  it('validates threshold updates and records the actor', async () => {
    const url = '/api/v1/system-monitor/thresholds';
    const bad = await request(app).put(url).set('Authorization', `Bearer ${tokenFor('admin')}`)
      .send({ errorRatePercent: 150, maxP95LatencyMs: 1000, maxMemoryMb: 512 });
    expect(bad.status).toBe(400);
    service.setThresholds.mockResolvedValue({ errorRatePercent: 10, maxP95LatencyMs: 1000, maxMemoryMb: 512 });
    const response = await request(app).put(url).set('Authorization', `Bearer ${tokenFor('admin')}`)
      .send({ errorRatePercent: 10, maxP95LatencyMs: 1000, maxMemoryMb: 512 });
    expect(response.status).toBe(200);
    expect(service.setThresholds).toHaveBeenCalledWith(
      '64b000000000000000000001',
      { errorRatePercent: 10, maxP95LatencyMs: 1000, maxMemoryMb: 512 },
      expect.any(String),
    );
  });

  it('rejects malformed alert ids', async () => {
    const response = await request(app).patch('/api/v1/system-monitor/alerts/nope/acknowledge')
      .set('Authorization', `Bearer ${tokenFor('admin')}`);
    expect(response.status).toBe(400);
    expect(service.acknowledgeAlert).not.toHaveBeenCalled();
  });
});
