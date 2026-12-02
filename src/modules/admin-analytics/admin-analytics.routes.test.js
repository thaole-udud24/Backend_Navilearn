process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/navilearn_test';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_access_secret';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret';

jest.mock('../../shared/access-session');
jest.mock('./admin-analytics.service', () => ({
  listSubjects: jest.fn(), getSnapshot: jest.fn(), compare: jest.fn(), createReport: jest.fn(),
  listReports: jest.fn(), getReport: jest.fn(), deleteReport: jest.fn(),
}));
jest.mock('./admin-analytics.export', () => ({ toExcel: jest.fn(), toPdf: jest.fn() }));
jest.mock('./risk-snapshot.service', () => ({ getRiskHistory: jest.fn() }));

const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../../app');
const service = require('./admin-analytics.service');
const exporter = require('./admin-analytics.export');
const riskHistory = require('./risk-snapshot.service');

const root = '/api/v1/admin-analytics';
const id = '64b000000000000000000002';
const auth = (role) => ({ Authorization: `Bearer ${jwt.sign({ sub: '64b000000000000000000001', role, sid: 'test' }, process.env.JWT_ACCESS_SECRET)}` });

describe('BE-ARP admin analytics API', () => {
  beforeEach(() => jest.clearAllMocks());

  it('only allows administrators', async () => {
    for (const path of ['/subjects', '/snapshot?from=2026-11-01&to=2026-11-30', '/risk?from=2026-11-01&to=2026-11-30', '/reports']) {
      expect((await request(app).get(root + path)).status).toBe(401);
      expect((await request(app).get(root + path).set(auth('student'))).status).toBe(403);
    }
    expect((await request(app).post(`${root}/reports`).set(auth('student')).send({})).status).toBe(403);
  });

  it('rejects invalid date ranges and report ids before touching data', async () => {
    for (const query of ['?from=2026-02-30&to=2026-03-01', '?from=2026-12-02&to=2026-12-01', '?from=2025-01-01&to=2026-12-01']) {
      expect((await request(app).get(`${root}/snapshot${query}`).set(auth('admin'))).status).toBe(400);
    }
    expect((await request(app).get(`${root}/reports/bad/export?format=pdf`).set(auth('admin'))).status).toBe(400);
    expect((await request(app).get(`${root}/reports/${id}/export?format=csv`).set(auth('admin'))).status).toBe(400);
    expect(service.getSnapshot).not.toHaveBeenCalled();
    expect((await request(app).get(`${root}/risk?from=2026-11-30&to=2026-11-01`).set(auth('admin'))).status).toBe(400);
    expect(riskHistory.getRiskHistory).not.toHaveBeenCalled();
  });

  it('returns live snapshot and saved export', async () => {
    service.getSnapshot.mockResolvedValue({ users: { registrations: 2 } });
    service.getReport.mockResolvedValue({ title: 'Report' });
    exporter.toPdf.mockResolvedValue(Buffer.from('%PDF-1.7\nexample'));
    riskHistory.getRiskHistory.mockResolvedValue({ firstRecordedDay: null, days: [] });
    const live = await request(app).get(`${root}/snapshot?from=2026-11-01&to=2026-11-30`).set(auth('admin'));
    expect(live.status).toBe(200);
    expect(live.body.data.users.registrations).toBe(2);
    expect((await request(app).get(`${root}/risk?from=2026-11-01&to=2026-11-30`).set(auth('admin'))).body.data.days).toEqual([]);
    const file = await request(app).get(`${root}/reports/${id}/export?format=pdf`).set(auth('admin'));
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toMatch(/application\/pdf/);
    expect(file.headers['content-disposition']).toContain(`${id}.pdf`);
  });
});
