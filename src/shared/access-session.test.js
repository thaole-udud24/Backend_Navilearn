process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/navilearn_test';
process.env.JWT_ACCESS_SECRET = 'test_access_secret';
process.env.JWT_REFRESH_SECRET = 'test_refresh_secret';

const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const authenticate = require('../middlewares/authenticate');
const authorize = require('../middlewares/authorize');
const Session = require('../modules/account/account.session.model');

const userId = '64b000000000000000000001';
const sid = '64b000000000000000000002';
const sign = (claims = {}) => jwt.sign({ sub: userId, sid, role: 'admin', ...claims }, process.env.JWT_ACCESS_SECRET);
const app = express();
app.get('/admin', authenticate, authorize('admin'), (req, res) => res.json(req.user));
app.use((err, req, res, _next) => res.status(err.status).json({ message: err.message }));

function mockSession(payload) {
  const query = {
    select: jest.fn().mockReturnThis(),
    populate: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(payload),
  };
  const findOne = jest.spyOn(Session, 'findOne').mockReturnValue(query);
  return { findOne, query };
}

afterEach(() => jest.restoreAllMocks());

it('authenticates a live session using the current verified account and role', async () => {
  const { findOne, query } = mockSession({ user: { _id: userId, role: 'admin' } });
  const response = await request(app).get('/admin').set('Authorization', `Bearer ${sign()}`);
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ id: userId, sid, role: 'admin' });
  expect(findOne).toHaveBeenCalledWith({ _id: sid, user: userId, expiresAt: { $gt: expect.any(Date) } });
  expect(query.populate).toHaveBeenCalledWith({
    path: 'user', match: { isActive: true, emailVerified: true, role: 'admin' }, select: 'role',
  });
});

it.each([null, { user: null }])('blocks a signed JWT after the session or account ceases to match: %j', async (value) => {
  mockSession(value);
  const response = await request(app).get('/admin').set('Authorization', `Bearer ${sign()}`);
  expect(response.status).toBe(401);
});

it('rejects tokens without a valid session id and known role before querying the database', async () => {
  const { findOne } = mockSession(null);
  for (const claims of [{ sid: 'legacy-missing-session' }, { role: 'other' }]) {
    const response = await request(app).get('/admin').set('Authorization', `Bearer ${sign(claims)}`);
    expect(response.status).toBe(401);
  }
  expect(findOne).not.toHaveBeenCalled();
});
