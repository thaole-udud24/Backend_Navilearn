process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/navilearn_test';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_access_secret';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret';

jest.mock('./backup.service', () => ({
  listBackups: jest.fn(), createBackup: jest.fn(), deleteExpired: jest.fn(), restoreBackup: jest.fn(),
  getPolicy: jest.fn(), updatePolicy: jest.fn(), storage: jest.fn(), checkIntegrity: jest.fn(),
}));

const request = require('supertest');
const jwt = require('jsonwebtoken');
jest.mock('../../shared/access-session');

const app = require('../../app');
const service = require('./backup.service');

const tokenFor = (role) => jwt.sign(
  { sub: '64b000000000000000000001', role, sid: 'test' }, process.env.JWT_ACCESS_SECRET,
);

describe('data operations admin API', () => {
  beforeEach(() => jest.clearAllMocks());

  it('restricts backups to admins', async () => {
    expect((await request(app).get('/api/v1/data-ops/backups')).status).toBe(401);
    const student = await request(app).post('/api/v1/data-ops/backups')
      .set('Authorization', `Bearer ${tokenFor('student')}`);
    expect(student.status).toBe(403);
    expect(service.createBackup).not.toHaveBeenCalled();
  });

  it('validates policy and accepts a valid schedule', async () => {
    const url = '/api/v1/data-ops/policy';
    const bad = await request(app).put(url).set('Authorization', `Bearer ${tokenFor('admin')}`)
      .send({ retentionDays: 0, systemLogRetentionDays: 30, automaticEnabled: true, intervalHours: 24 });
    expect(bad.status).toBe(400);
    service.updatePolicy.mockResolvedValue({ retentionDays: 30, systemLogRetentionDays: 30, automaticEnabled: true, intervalHours: 24 });
    const good = await request(app).put(url).set('Authorization', `Bearer ${tokenFor('admin')}`)
      .send({ retentionDays: 30, systemLogRetentionDays: 30, automaticEnabled: true, intervalHours: 24 });
    expect(good.status).toBe(200);
    expect(service.updatePolicy).toHaveBeenCalledWith('64b000000000000000000001',
      { retentionDays: 30, systemLogRetentionDays: 30, automaticEnabled: true, intervalHours: 24 }, expect.any(String));
  });

  it('rejects malformed restore ids before touching storage', async () => {
    const result = await request(app).post('/api/v1/data-ops/backups/wrong/restore')
      .set('Authorization', `Bearer ${tokenFor('admin')}`);
    expect(result.status).toBe(400);
    expect(service.restoreBackup).not.toHaveBeenCalled();
  });

  it('returns a backup list with pagination', async () => {
    service.listBackups.mockResolvedValue({ items: [{ status: 'ready' }],
      meta: { page: 1, limit: 20, total: 1, totalPages: 1 } });
    const result = await request(app).get('/api/v1/data-ops/backups?page=1&limit=20')
      .set('Authorization', `Bearer ${tokenFor('admin')}`);
    expect(result.status).toBe(200);
    expect(result.body.data).toEqual([{ status: 'ready' }]);
  });
});
