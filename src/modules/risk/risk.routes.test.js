process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/navilearn_test';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_access_secret';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret';

jest.mock('./risk.service', () => ({ listWarnings: jest.fn(), dismiss: jest.fn() }));

const request = require('supertest');
const jwt = require('jsonwebtoken');
jest.mock('../../shared/access-session');

const app = require('../../app');
const service = require('./risk.service');

const tokenFor = (role, sub = '64b000000000000000000001') =>
  jwt.sign({ sub, role, sid: 'test' }, process.env.JWT_ACCESS_SECRET);

describe('GET /api/v1/risk-items/warnings', () => {
  beforeEach(() => jest.clearAllMocks());

  it('requires authentication', async () => {
    expect((await request(app).get('/api/v1/risk-items/warnings')).status).toBe(401);
  });

  it('forbids admins from reading personal risk warnings', async () => {
    const res = await request(app)
      .get('/api/v1/risk-items/warnings')
      .set('Authorization', `Bearer ${tokenFor('admin')}`);
    expect(res.status).toBe(403);
    expect(service.listWarnings).not.toHaveBeenCalled();
  });

  it('returns the current student’s warnings in the standard response DTO', async () => {
    const warning = {
      key: 'schedule:p1:__plan__',
      type: 'schedule',
      severity: 'cao',
      title: 'Trễ tiến độ',
      reason: 'Bỏ lỡ buổi học',
      actions: ['replan', 'keep', 'snooze'],
      planId: 'p1',
    };
    service.listWarnings.mockResolvedValue([warning]);
    const ownerId = '64b000000000000000000002';
    const res = await request(app)
      .get('/api/v1/risk-items/warnings')
      .set('Authorization', `Bearer ${tokenFor('student', ownerId)}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: [warning], message: 'OK' });
    expect(service.listWarnings).toHaveBeenCalledWith(ownerId);
  });
});
