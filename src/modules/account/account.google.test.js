process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/navilearn_test';
process.env.JWT_ACCESS_SECRET = 'test_access_secret';
process.env.JWT_REFRESH_SECRET = 'test_refresh_secret';
process.env.GOOGLE_CLIENT_ID = 'test.apps.googleusercontent.com';

const { createHash } = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { OAuth2Client } = require('google-auth-library');
jest.mock('../../shared/access-session');

const app = require('../../app');
const User = require('./account.auth.model');
const Session = require('./account.session.model');
const LoginLog = require('./account.loginlog.model');
const sessionService = require('./account.session.service');
const adminService = require('./account.admin.service');
const audit = require('./account.audit.service');

const ownerId = '64b000000000000000000001';
const sessionId = '64b000000000000000000002';
const subject = '12345678901234567890';
const email = 'learner@gmail.com';
const input = { credential: 'header.payload.signature', nonceVerifier: 'n'.repeat(43) };
const bearer = jwt.sign({ sub: ownerId, role: 'student', sid: sessionId }, process.env.JWT_ACCESS_SECRET);
const claims = {
  sub: subject,
  email,
  email_verified: true,
  nonce: createHash('sha256').update(input.nonceVerifier).digest('base64url'),
  name: 'Test Learner',
};

const user = (changes = {}) => ({
  id: ownerId,
  email,
  fullName: 'Test Learner',
  role: 'student',
  isActive: true,
  emailVerified: true,
  ...changes,
});

const login = (body = input) => request(app).post('/api/v1/auth/google').send(body);
const link = () => request(app).post('/api/v1/auth/google/link').set('Authorization', `Bearer ${bearer}`).send(input);

describe('Google sign-in', () => {
  let verifyIdToken;

  beforeEach(() => {
    verifyIdToken = jest.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockResolvedValue({ getPayload: () => claims });
    jest.spyOn(User, 'init').mockResolvedValue(User);
    jest.spyOn(LoginLog, 'create').mockResolvedValue({});
    jest.spyOn(sessionService, 'createSession').mockResolvedValue({ accessToken: 'navilearn-access', refreshToken: 'navilearn-refresh' });
  });

  afterEach(() => jest.restoreAllMocks());

  it('rejects additional client claims before calling Google', async () => {
    const response = await login({ ...input, role: 'admin' });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(verifyIdToken).not.toHaveBeenCalled();
  });

  it.each([{ nonce: 'wrong' }, { email_verified: false }])('rejects invalid signed claims: %j', async (patch) => {
    verifyIdToken.mockResolvedValue({ getPayload: () => ({ ...claims, ...patch }) });
    const response = await login();
    expect(response.status).toBe(400);
    expect(response.body.code).toBe('GOOGLE_TOKEN_INVALID');
    expect(verifyIdToken).toHaveBeenCalledWith({ idToken: input.credential, audience: process.env.GOOGLE_CLIENT_ID });
    expect(User.init).not.toHaveBeenCalled();
  });

  it('does not disclose the raw Google library error or credential', async () => {
    verifyIdToken.mockRejectedValue(new Error(input.credential));
    const response = await login();
    expect(response.status).toBe(400);
    expect(response.body.code).toBe('GOOGLE_TOKEN_INVALID');
    expect(JSON.stringify(response.body)).not.toContain(input.credential);
  });

  it('provisions a verified student and issues the regular login response', async () => {
    verifyIdToken.mockResolvedValue({ getPayload: () => ({ ...claims, role: 'admin' }) });
    const linked = user({ googleSubject: subject });
    jest.spyOn(User, 'findOne').mockResolvedValue(null);
    const create = jest.spyOn(User, 'create').mockResolvedValue(linked);
    const applyLogin = jest.spyOn(User, 'findOneAndUpdate').mockResolvedValue(linked);

    const response = await login();
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({
      user: { id: ownerId, email, fullName: linked.fullName, role: 'student', locale: 'vi', avatarUrl: null, googleLinked: true },
      accessToken: 'navilearn-access',
      refreshToken: 'navilearn-refresh',
    });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ email, emailVerified: true, role: 'student', googleSubject: subject }));
    expect(bcrypt.getRounds(create.mock.calls[0][0].passwordHash)).toBe(10);
    expect(applyLogin.mock.calls[0][0]).toEqual(expect.objectContaining({ _id: ownerId, email, isActive: true, emailVerified: true, googleSubject: subject }));
    expect(sessionService.createSession).toHaveBeenCalledWith(linked, expect.any(Object));
    expect(LoginLog.create).toHaveBeenCalledWith(expect.objectContaining({ user: ownerId, success: true }));
  });

  it('requires an explicit link when a local account uses the same email', async () => {
    jest.spyOn(User, 'findOne').mockResolvedValueOnce(null).mockResolvedValueOnce(user({ role: 'admin' }));
    const response = await login();
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('GOOGLE_ACCOUNT_LINK_REQUIRED');
    expect(sessionService.createSession).not.toHaveBeenCalled();
  });

  it('refuses to provision a Google account with a non-authoritative address', async () => {
    verifyIdToken.mockResolvedValue({ getPayload: () => ({ ...claims, email: 'learner@example.com' }) });
    jest.spyOn(User, 'findOne').mockResolvedValue(null);
    const response = await login();
    expect(response.status).toBe(400);
    expect(response.body.code).toBe('GOOGLE_EMAIL_UNTRUSTED');
  });

  it.each([
    [{ email: 'new@gmail.com' }, 400, 'GOOGLE_EMAIL_MISMATCH'],
    [{ isActive: false }, 403, 'FORBIDDEN'],
    [{ lockUntil: new Date(Date.now() + 60000) }, 423, 'ACCOUNT_TEMP_LOCKED'],
  ])('denies sign-in when the linked account changed: %j', async (patch, status, code) => {
    jest.spyOn(User, 'findOne').mockResolvedValue(user({ googleSubject: subject, ...patch }));
    const response = await login();
    expect(response.status).toBe(status);
    expect(response.body.code).toBe(code);
    expect(sessionService.createSession).not.toHaveBeenCalled();
  });

  it('requires an authenticated request to link Google', async () => {
    const response = await request(app).post('/api/v1/auth/google/link').send(input);
    expect(response.status).toBe(401);
    expect(verifyIdToken).not.toHaveBeenCalled();
  });

  it('cannot link using a JWT whose underlying session has been revoked or expired', async () => {
    jest.spyOn(User, 'findById').mockResolvedValue(user());
    const exists = jest.spyOn(Session, 'exists').mockResolvedValue(null);
    const applyLink = jest.spyOn(User, 'findOneAndUpdate');
    const response = await link();
    expect(response.status).toBe(401);
    expect(exists).toHaveBeenCalledWith({ _id: sessionId, user: ownerId, expiresAt: { $gt: expect.any(Date) } });
    expect(applyLink).not.toHaveBeenCalled();
  });

  it('links idempotently only to the current account and returns its public data', async () => {
    const linked = user({ googleSubject: subject, locale: 'en' });
    jest.spyOn(User, 'findById').mockResolvedValue(linked);
    jest.spyOn(Session, 'exists').mockResolvedValue({ _id: sessionId });
    const applyLink = jest.spyOn(User, 'findOneAndUpdate').mockResolvedValue(linked);
    const response = await link();

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({ id: ownerId, email, fullName: linked.fullName, role: 'student', locale: 'en', avatarUrl: null, googleLinked: true });
    expect(applyLink).toHaveBeenCalledWith(
      expect.objectContaining({ _id: ownerId, email, isActive: true, emailVerified: true, googleSubject: { $in: [null, subject] } }),
      { $set: { googleSubject: subject } },
      { new: true, runValidators: true },
    );
  });

  it('maps a duplicate Google subject during linking to a conflict', async () => {
    jest.spyOn(User, 'findById').mockResolvedValue(user());
    jest.spyOn(Session, 'exists').mockResolvedValue({ _id: sessionId });
    jest.spyOn(User, 'findOneAndUpdate').mockRejectedValue({ code: 11000 });
    const response = await link();
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('GOOGLE_ACCOUNT_ALREADY_LINKED');
  });

  it('clears the old Google subject in the same update when Admin changes the email', async () => {
    const newEmail = 'new@gmail.com';
    jest.spyOn(User, 'findById').mockResolvedValue(user());
    jest.spyOn(User, 'findOne').mockResolvedValue(null);
    const update = jest.spyOn(User, 'findOneAndUpdate').mockResolvedValue(user({ email: newEmail }));
    jest.spyOn(audit, 'record').mockResolvedValue({});
    await adminService.update({ id: 'admin' }, ownerId, { email: newEmail });
    expect(update).toHaveBeenCalledWith(
      { _id: ownerId, email, role: 'student', pendingDeletionAt: null },
      { $set: { email: newEmail }, $inc: { emailRevision: 1 }, $unset: { googleSubject: '' } },
      { new: true, runValidators: true },
    );
  });
});
