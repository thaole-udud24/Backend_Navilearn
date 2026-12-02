process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/navilearn_test';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_access_secret';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret';

jest.mock('../../shared/access-session');
jest.mock('./ai-operations.service', () => ({
  listReports: jest.fn(), resolveReport: jest.fn(), getServiceStatus: jest.fn(), requestReindex: jest.fn(),
}));

const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../../app');
const operations = require('./ai-operations.service');

const auth = (role) => ({ Authorization: `Bearer ${jwt.sign({ sub: '64b000000000000000000001', role, sid: 'test' }, process.env.JWT_ACCESS_SECRET)}` });
const id = '64b000000000000000000002';

describe('BE-AIC-07..10 admin AI operations', () => {
  beforeEach(() => jest.clearAllMocks());

  it('requires admin for reports, resolution, service status and reindex', async () => {
    for (const [method, path] of [
      ['get', '/reports'], ['patch', `/reports/${id}/resolve`],
      ['get', '/service-status'], ['post', '/reindex'],
    ]) {
      const url = `/api/v1/ai-config-items${path}`;
      expect((await request(app)[method](url)).status).toBe(401);
      expect((await request(app)[method](url).set(auth('student'))).status).toBe(403);
    }
  });

  it('validates reindex target and resolution note', async () => {
    for (const body of [{ scope: 'shared' }, { scope: 'personal', documentId: 'bad' },
      { scope: 'shared', documentId: id, conceptId: id }]) {
      expect((await request(app).post('/api/v1/ai-config-items/reindex').set(auth('admin')).send(body)).status).toBe(400);
    }
    expect((await request(app).patch(`/api/v1/ai-config-items/reports/${id}/resolve`).set(auth('admin')).send({ note: ' ' })).status).toBe(400);
    expect(operations.requestReindex).not.toHaveBeenCalled();
    expect(operations.resolveReport).not.toHaveBeenCalled();
  });

  it('routes valid admin requests to operations', async () => {
    operations.listReports.mockResolvedValue({ items: [{ _id: id }], meta: { page: 1, limit: 10, total: 1, totalPages: 1 } });
    operations.resolveReport.mockResolvedValue({ _id: id, reportStatus: 'resolved' });
    operations.getServiceStatus.mockResolvedValue({ mode: 'live' });
    operations.requestReindex.mockResolvedValue({ queued: 1 });
    expect((await request(app).get('/api/v1/ai-config-items/reports?status=open').set(auth('admin'))).body.data).toEqual([{ _id: id }]);
    expect((await request(app).patch(`/api/v1/ai-config-items/reports/${id}/resolve`).set(auth('admin')).send({ note: 'Đã kiểm tra' })).body.data.reportStatus).toBe('resolved');
    expect((await request(app).get('/api/v1/ai-config-items/service-status').set(auth('admin'))).body.data.mode).toBe('live');
    expect((await request(app).post('/api/v1/ai-config-items/reindex').set(auth('admin')).send({ scope: 'shared', documentId: id })).body.data.queued).toBe(1);
  });
});
