process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/navilearn_test';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_access_secret';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret';

const request = require('supertest');
const jwt = require('jsonwebtoken');
jest.mock('../../shared/access-session');

const app = require('../../app');
const { checkPassword } = require('./account.password.policy');
const { toCsv, escapeCell } = require('./account.csv');
const { generateOtp, sha256, safeEqual } = require('./account.crypto');
const { toAdminUser, toPublicUser } = require('./account.public');
const User = require('./account.auth.model');
const Token = require('./account.token.model');
const Session = require('./account.session.model');
const authService = require('./account.auth.service');
const adminService = require('./account.admin.service');
const Deletion = require('../data-retention/learning-deletion.model');
const otpTokens = require('./account.token.service');
const sessions = require('./account.session.service');

describe('password policy (BR-49)', () => {
  it('rejects passwords shorter than 8 and longer than 64 characters', () => {
    expect(checkPassword('Ab1')).toMatch(/tối thiểu 8/);
    expect(checkPassword('a'.repeat(65))).toMatch(/tối đa 64/);
  });

  it('accepts a long passphrase with spaces and no digits/uppercase', () => {
    expect(checkPassword('correct horse battery staple')).toBeNull();
  });

  it('rejects common passwords regardless of case', () => {
    expect(checkPassword('Password123')).toMatch(/phổ biến/);
    expect(checkPassword('12345678')).toMatch(/phổ biến/);
  });

  it('rejects a password that contains the email or the full name', () => {
    expect(checkPassword('minhnguyen2026!', { email: 'minhnguyen@gmail.com' })).toMatch(/email/);
    expect(checkPassword('xx-nguyenvanminh-xx', { fullName: 'Nguyễn Văn Minh' })).toMatch(/họ tên/);
  });
});

describe('csv export', () => {
  it('quotes cells with commas/quotes and neutralises spreadsheet formulas', () => {
    expect(escapeCell('a,b')).toBe('"a,b"');
    expect(escapeCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(escapeCell(null)).toBe('');
  });

  it('writes a BOM, a header row and one line per row', () => {
    const csv = toCsv([{ n: 'An' }], [{ header: 'Tên', value: (r) => r.n }]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.slice(1).trim().split('\r\n')).toEqual(['Tên', 'An']);
  });
});

describe('crypto helpers', () => {
  it('generates 6-digit OTPs', () => {
    for (let i = 0; i < 50; i += 1) expect(generateOtp()).toMatch(/^\d{6}$/);
  });

  it('compares hashes in constant time and rejects different lengths', () => {
    expect(safeEqual(sha256('a'), sha256('a'))).toBe(true);
    expect(safeEqual(sha256('a'), sha256('b'))).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});

it('restores the saved menu language with the signed-in account', () => {
  expect(toPublicUser({ locale: 'en' }).locale).toBe('en');
  expect(toPublicUser({}).locale).toBe('vi');
});

describe('admin DTO (BR-02)', () => {
  it('never exposes the password hash or tokens', () => {
    const dto = toAdminUser({
      id: '1',
      email: 'a@b.c',
      fullName: 'A',
      role: 'student',
      isActive: true,
      emailVerified: true,
      passwordHash: 'secret',
      createdAt: new Date(),
    });
    expect(JSON.stringify(dto)).not.toMatch(/secret|passwordHash|token/i);
  });
});

describe('auth routes validation (no database needed)', () => {
  it('POST /auth/register rejects a short password with 400', async () => {
    const res = await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'a@b.co', password: 'short', fullName: 'A' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  it('POST /auth/verify-email rejects a non 6-digit code with 400', async () => {
    const res = await request(app).post('/api/v1/auth/verify-email').send({ email: 'a@b.co', otp: '12ab' });
    expect(res.status).toBe(400);
  });

  it('POST /auth/reset-password requires a reset token', async () => {
    const res = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ password: 'a long enough passphrase' });
    expect(res.status).toBe(400);
  });
});

it('does not issue a session when a previously issued email OTP belongs to a locked account', async () => {
  const email = 'locked@example.com';
  const id = '64b000000000000000000001';
  const findUser = jest.spyOn(User, 'findOne').mockResolvedValue({ id, email, isActive: false });
  const update = jest.spyOn(User, 'findOneAndUpdate').mockResolvedValue(null);
  const consume = jest.spyOn(otpTokens, 'consumeOtp').mockResolvedValue(undefined);
  const issueSession = jest.spyOn(sessions, 'createSession');
  try {
    const response = await request(app).post('/api/v1/auth/verify-email').send({ email, otp: '123456' });
    expect(response.status).toBe(403);
    expect(update).toHaveBeenCalledWith(
      { _id: id, email, isActive: true, emailVerified: { $ne: true }, emailRevision: { $in: [null, 0] } },
      { $set: { emailVerified: true } },
      { new: true },
    );
    expect(issueSession).not.toHaveBeenCalled();
  } finally {
    [findUser, update, consume, issueSession].forEach((mock) => mock.mockRestore());
  }
});

describe('account state and credential transitions', () => {
  const id = '64b000000000000000000001';
  const sid = '64b000000000000000000002';
  const otherId = '64b000000000000000000003';
  const account = { id, email: 'fixture@example.com', fullName: 'Fixture Account', role: 'student', isActive: true, emailVerified: true };
  const ticket = { _id: sid, user: id, tokenHash: 'ticket-hash' };
  const reset = { resetToken: 'fixture-reset-token', password: 'a longer test passphrase' };

  afterEach(() => jest.restoreAllMocks());

  it('keeps the last verified active administrator when the only other administrator is unverified', async () => {
    const verified = { ...account, role: 'admin' };
    const unverified = { id: otherId, role: 'admin', isActive: true, emailVerified: false };
    jest.spyOn(User, 'findById').mockResolvedValue(verified);
    jest.spyOn(User, 'updateMany').mockResolvedValue({ modifiedCount: 0 });
    jest.spyOn(Deletion, 'distinct').mockReturnValue({ read: async () => [] });
    const reserve = jest.spyOn(User, 'findOneAndUpdate').mockReturnValue({ lean: async () => verified });
    const release = jest.spyOn(User, 'updateOne').mockResolvedValue({ modifiedCount: 1 });
    const count = jest.spyOn(User, 'countDocuments').mockImplementation((query) => ({
      read: async () => Number(query.emailVerified === undefined || query.emailVerified === unverified.emailVerified),
    }));

    await expect(adminService.update({ id }, id, { role: 'student' })).rejects.toMatchObject({ code: 'LAST_ADMIN' });
    expect(count).toHaveBeenCalledWith({
      role: 'admin', isActive: true, emailVerified: true,
      _id: { $ne: id, $nin: [] }, adminRestriction: null, pendingDeletionAt: null,
    });
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(
      { _id: id, 'adminRestriction.claim': expect.any(String) },
      { $unset: { adminRestriction: 1 } },
      { timestamps: false },
    );
  });

  it('rejects an OTP issued under the old email revision', async () => {
    const find = jest.spyOn(Token, 'findOne').mockReturnValue({ sort: jest.fn().mockResolvedValue(null) });
    await expect(otpTokens.consumeOtp({ ...account, emailRevision: 1 }, Token.TOKEN_TYPES.VERIFY_EMAIL, '123456'))
      .rejects.toMatchObject({ code: 'OTP_INVALID' });
    expect(find).toHaveBeenCalledWith({ user: id, type: Token.TOKEN_TYPES.VERIFY_EMAIL, emailRevision: 1 });
  });

  it('stamps new credentials with the email revision and only replaces tickets for that revision', async () => {
    const clear = jest.spyOn(Token, 'deleteMany').mockResolvedValue({ deletedCount: 0 });
    const create = jest.spyOn(Token, 'create').mockResolvedValue({});
    await otpTokens.issueOtp({ ...account, emailRevision: 2 }, Token.TOKEN_TYPES.RESET_OTP, { enforceCooldown: false });
    await otpTokens.issueResetTicket({ ...account, emailRevision: 2 });
    expect(clear).toHaveBeenNthCalledWith(1, { user: id, type: Token.TOKEN_TYPES.RESET_OTP, emailRevision: 2 });
    expect(clear).toHaveBeenNthCalledWith(2, { user: id, type: Token.TOKEN_TYPES.RESET_TICKET, emailRevision: 2 });
    expect(create).toHaveBeenNthCalledWith(1, expect.objectContaining({ emailRevision: 2, type: Token.TOKEN_TYPES.RESET_OTP }));
    expect(create).toHaveBeenNthCalledWith(2, expect.objectContaining({ emailRevision: 2, type: Token.TOKEN_TYPES.RESET_TICKET }));
  });

  it('rejects a reset ticket for the old email before consuming the ticket or updating the account', async () => {
    jest.spyOn(otpTokens, 'loadResetTicket').mockResolvedValue(ticket);
    jest.spyOn(User, 'findById').mockResolvedValue({ ...account, emailRevision: 1 });
    const consume = jest.spyOn(otpTokens, 'consumeResetTicket');
    const update = jest.spyOn(User, 'updateOne');

    await expect(authService.resetPassword(reset)).rejects.toMatchObject({ code: 'RESET_TOKEN_INVALID' });
    expect(consume).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('allows a corrected password to use a still-valid legacy reset ticket', async () => {
    jest.spyOn(otpTokens, 'loadResetTicket').mockResolvedValue(ticket);
    jest.spyOn(User, 'findById').mockResolvedValue(account);
    const remove = jest.spyOn(Token, 'deleteOne').mockResolvedValue({ deletedCount: 1 });
    const update = jest.spyOn(User, 'updateOne').mockResolvedValue({ matchedCount: 1 });
    const revoke = jest.spyOn(sessions, 'revokeAllSessions').mockResolvedValue({ deletedCount: 2 });

    await expect(authService.resetPassword({ ...reset, password: 'Password123' })).rejects.toMatchObject({ status: 400 });
    expect(remove).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    await expect(authService.resetPassword(reset)).resolves.toEqual({ reset: true });
    expect(remove).toHaveBeenCalledWith({ _id: sid, tokenHash: ticket.tokenHash, expiresAt: { $gt: expect.any(Date) } });
    expect(update).toHaveBeenCalledWith(
      { _id: id, email: account.email, emailRevision: { $in: [null, 0] } },
      { $set: expect.objectContaining({ emailVerified: true, passwordHash: expect.any(String) }) },
    );
    expect(revoke).toHaveBeenCalledWith(id);
  });

  it('rejects the second use of the same reset ticket after another request consumes it', async () => {
    jest.spyOn(Token, 'deleteOne').mockResolvedValueOnce({ deletedCount: 1 }).mockResolvedValueOnce({ deletedCount: 0 });
    await expect(otpTokens.consumeResetTicket(ticket)).resolves.toBeUndefined();
    await expect(otpTokens.consumeResetTicket(ticket)).rejects.toMatchObject({ code: 'RESET_TOKEN_INVALID' });
  });

  it('issues distinct refresh tokens and recognizes a concurrent rotation as stale', async () => {
    const previous = jwt.sign({ sub: id, role: account.role, sid }, process.env.JWT_REFRESH_SECRET, { expiresIn: '7d' });
    const hash = sha256(previous);
    jest.spyOn(Session, 'findOne').mockResolvedValue({ id: sid, tokenHash: hash });
    const update = jest.spyOn(Session, 'updateOne').mockResolvedValueOnce({ matchedCount: 1 })
      .mockResolvedValue({ matchedCount: 0 });
    jest.spyOn(Session, 'exists').mockResolvedValueOnce({ _id: sid }).mockResolvedValueOnce(null);
    const loadUser = async () => account;

    const fresh = await sessions.rotateSession(previous, loadUser);
    expect(fresh.refreshToken).not.toBe(previous);
    expect(jwt.decode(fresh.refreshToken).jti).toEqual(expect.any(String));
    expect(update).toHaveBeenCalledWith(
      { _id: sid, user: id, tokenHash: hash, expiresAt: { $gt: expect.any(Date) } },
      { $set: expect.objectContaining({ tokenHash: sha256(fresh.refreshToken) }) },
    );
    await expect(sessions.rotateSession(previous, loadUser)).rejects.toMatchObject({ status: 401, code: 'SESSION_ALREADY_REFRESHED' });
    await expect(sessions.rotateSession(previous, loadUser)).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
  });
});

// N14 "Nhắc học": giờ nhắc + ngày nghỉ mặc định, both optional (student-level DEFAULTS only).
describe('updateProfileSchema (N14 notificationHour/defaultRestDays)', () => {
  const { updateProfileSchema } = require('./account.me.validation');

  it('accepts a valid notificationHour and defaultRestDays', () => {
    const result = updateProfileSchema.safeParse({ notificationHour: 21, defaultRestDays: [0, 6] });
    expect(result.success).toBe(true);
  });

  it('rejects an out-of-range notificationHour', () => {
    expect(updateProfileSchema.safeParse({ notificationHour: 24 }).success).toBe(false);
  });

  it('rejects a defaultRestDays value outside 0-6', () => {
    expect(updateProfileSchema.safeParse({ defaultRestDays: [7] }).success).toBe(false);
  });
});

describe('access control', () => {
  const tokenFor = (role) =>
    jwt.sign({ sub: '64b000000000000000000001', role, sid: 'x' }, process.env.JWT_ACCESS_SECRET);

  it.each([
    '/admin/audit-logs?page=1.5',
    '/admin/audit-logs?page=Infinity',
    '/admin/users/64b000000000000000000001/login-logs?limit=2.5',
  ])('rejects invalid admin pagination before querying the database (%s)', async (path) => {
    const res = await request(app).get(`/api/v1${path}`).set('Authorization', `Bearer ${tokenFor('admin')}`);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  it('GET /me/profile without a token returns 401', async () => {
    const res = await request(app).get('/api/v1/me/profile');
    expect(res.status).toBe(401);
  });

  it('GET /admin/users returns 401 without a token', async () => {
    const res = await request(app).get('/api/v1/admin/users');
    expect(res.status).toBe(401);
  });

  it('GET /admin/users returns 403 for a student', async () => {
    const res = await request(app)
      .get('/api/v1/admin/users')
      .set('Authorization', `Bearer ${tokenFor('student')}`);
    expect(res.status).toBe(403);
  });

  it('PATCH /admin/users/:id rejects an invalid id with 400 before touching the database', async () => {
    const res = await request(app)
      .patch('/api/v1/admin/users/not-an-id')
      .set('Authorization', `Bearer ${tokenFor('admin')}`)
      .send({ fullName: 'X' });
    expect(res.status).toBe(400);
  });

  it('POST /admin/users/:id/lock requires a reason', async () => {
    const res = await request(app)
      .post('/api/v1/admin/users/64b000000000000000000002/lock')
      .set('Authorization', `Bearer ${tokenFor('admin')}`)
      .send({ reason: '   ' });
    expect(res.status).toBe(400);
  });
});

describe('verification email templates', () => {
  it('renders responsive verification HTML with escaped user data, OTP, and CTA', () => {
    const { buildOtpVerificationEmail } = require('../../integrations/mailer/templates');
    const { html } = buildOtpVerificationEmail({
      fullName: 'Nguyễn <script>alert(1)</script> An',
      otp: '482910',
      expiresMinutes: 10,
      verifyUrl: 'http://localhost:5173/login?verifyEmail=an%40ptit.edu.vn',
      isReset: false,
    });

    expect(html).toContain('NaviLearn');
    expect(html).toContain('482910');
    expect(html).toContain('10 phút');
    expect(html).toContain('http://localhost:5173/login?verifyEmail=an%40ptit.edu.vn');
    expect(html).toContain('Xác nhận email ngay');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('v:roundrect');
  });

  it('sendOtpMail sends both text fallback and HTML email with verifyEmail CTA', async () => {
    const mailer = require('../../integrations/mailer');
    const { sendOtpMail, TOKEN_TYPES } = require('./account.token.service');
    const sendSpy = jest.spyOn(mailer, 'sendMail').mockResolvedValue({ messageId: 'mock-id' });

    await sendOtpMail(
      { email: 'student@stu.ptit.edu.vn', fullName: 'Minh Anh' },
      TOKEN_TYPES.VERIFY_EMAIL,
      '739201',
    );

    expect(sendSpy).toHaveBeenCalledTimes(1);
    const payload = sendSpy.mock.calls[0][0];
    expect(payload.to).toBe('student@stu.ptit.edu.vn');
    expect(payload.subject).toBe('NaviLearn - Mã xác minh email');
    expect(payload.text).toContain('739201');
    expect(payload.html).toContain('Minh Anh');
    expect(payload.html).toContain('739201');
    expect(payload.html).toContain('/login?verifyEmail=student%40stu.ptit.edu.vn');
    expect(Array.isArray(payload.attachments)).toBe(true);

    sendSpy.mockRestore();
  });
});
