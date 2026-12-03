const bcrypt = require('bcryptjs');
const env = require('../../config/env');
const ApiError = require('../../utils/ApiError');
const { ROLES } = require('../../shared/roles');
const User = require('./account.auth.model');
const LoginLog = require('./account.loginlog.model');
const { toPublicUser } = require('./account.public');
const { assertPassword } = require('./account.password.policy');
const { generateOpaqueToken } = require('./account.crypto');
const { verifyGoogleCredential } = require('./account.google');
const sessions = require('./account.session.service');
const tokens = require('./account.token.service');

const { TOKEN_TYPES } = tokens;
const GENERIC_LOGIN_ERROR = 'Invalid email or password';

const logAttempt = (user, email, success, reason, ctx) =>
  LoginLog.create({
    user: user ? user.id : null,
    email,
    success,
    reason,
    ip: ctx.ip || '',
    userAgent: String(ctx.userAgent || '').slice(0, 300),
  });

const lockMinutesLeft = (user) => Math.max(1, Math.ceil((user.lockUntil.getTime() - Date.now()) / 60000));

/** Creates the session + tokens for a user that has just proven who they are. */
async function issueLogin(user, ctx, googleIdentity) {
  const loginState = { failedAttempts: 0, lockUntil: null, lastLoginAt: new Date() };
  if (googleIdentity) {
    user = await User.findOneAndUpdate({
      _id: user.id,
      googleSubject: googleIdentity.subject,
      email: googleIdentity.email,
      ...availableAccount(),
    }, { $set: loginState }, { new: true });
    if (!user) throw googleAccountChanged();
  } else {
    Object.assign(user, loginState);
    await user.save();
  }
  const { accessToken, refreshToken } = await sessions.createSession(user, ctx);
  await logAttempt(user, user.email, true, 'ok', ctx);
  return { user: toPublicUser(user), accessToken, refreshToken };
}

/** BIZ-ACC-06 step 1: creates an unverified STUDENT account and mails an OTP. No tokens until the email is verified. */
async function register({ email, password, fullName }) {
  assertPassword(password, { email, fullName });

  let user = await User.findOne({ email });
  if (user && (user.emailVerified || user.googleSubject)) throw emailExists();

  const passwordHash = await bcrypt.hash(password, 10);
  try {
    if (user) {
      // Let unverified registrations start over without overwriting an account verified in the meantime.
      user = await User.findOneAndUpdate(
        { _id: user.id, email, emailVerified: { $ne: true }, googleSubject: null },
        { $set: { passwordHash, fullName } },
        { new: true, runValidators: true },
      );
      if (!user) throw emailExists();
    } else {
      user = await User.create({ email, passwordHash, fullName });
    }
  } catch (error) {
    if (error?.code === 11000) throw emailExists();
    throw error;
  }

  try {
    const otp = await tokens.issueOtp(user, TOKEN_TYPES.VERIFY_EMAIL);
    await tokens.sendOtpMail(user, TOKEN_TYPES.VERIFY_EMAIL, otp);
  } catch (err) {
    // Cooldown hit (re-register within seconds): the previous code is still valid, so just carry on.
    if (!(err instanceof ApiError && err.code === 'OTP_COOLDOWN')) throw err;
  }
  return { email: user.email, requiresVerification: true };
}

/** BIZ-ACC-06 step 2: verifies the OTP, activates the account and logs the user in. */
async function verifyEmail({ email, otp }, ctx) {
  const user = await User.findOne({ email });
  await tokens.consumeOtp(user, TOKEN_TYPES.VERIFY_EMAIL, otp);
  const verified = await User.findOneAndUpdate(
    { _id: user.id, email, isActive: true, emailVerified: { $ne: true }, ...tokens.revisionFilter(user.emailRevision) },
    { $set: { emailVerified: true } },
    { new: true },
  );
  if (!verified) {
    throw new ApiError(403, 'Không thể xác minh email cho tài khoản này.', 'EMAIL_VERIFICATION_UNAVAILABLE');
  }
  return issueLogin(verified, ctx);
}

const emailExists = () => ApiError.conflict('Email already registered', 'EMAIL_EXISTS');

const googleLinkRequired = () => ApiError.conflict(
  'Email này đã có tài khoản NaviLearn. Hãy đăng nhập bằng email, sau đó liên kết Google.',
  'GOOGLE_ACCOUNT_LINK_REQUIRED',
);

const googleAlreadyLinked = () => ApiError.conflict(
  'Tài khoản Google hoặc tài khoản NaviLearn đã được liên kết với một tài khoản khác.',
  'GOOGLE_ACCOUNT_ALREADY_LINKED',
);

const googleAccountChanged = () => ApiError.conflict(
  'Thông tin tài khoản đã thay đổi. Vui lòng thử lại.',
  'GOOGLE_ACCOUNT_CHANGED',
);

function assertGoogleEmailMatches(user, identity) {
  if (user.email !== identity.email) {
    throw ApiError.badRequest('Email Google phải trùng với email NaviLearn.', 'GOOGLE_EMAIL_MISMATCH');
  }
}

function assertAuthoritativeEmail(identity) {
  if (!identity.authoritative) {
    throw ApiError.badRequest(
      'Hãy sử dụng địa chỉ Gmail hoặc Google Workspace cho tính năng này.',
      'GOOGLE_EMAIL_UNTRUSTED',
    );
  }
}

const availableAccount = () => ({
  isActive: true,
  emailVerified: true,
  $or: [{ lockUntil: null }, { lockUntil: { $lte: new Date() } }],
});

async function assertGoogleAccountAvailable(user, ctx) {
  if (user.lockUntil && user.lockUntil.getTime() > Date.now()) {
    if (ctx) await logAttempt(user, user.email, false, 'temp_locked', ctx);
    throw new ApiError(
      423,
      `Tài khoản tạm khóa, thử lại sau ${lockMinutesLeft(user)} phút`,
      'ACCOUNT_TEMP_LOCKED',
    );
  }
  if (!user.isActive) {
    if (ctx) await logAttempt(user, user.email, false, 'account_locked', ctx);
    throw ApiError.forbidden('Tài khoản đã bị khóa, vui lòng liên hệ quản trị viên');
  }
  if (!user.emailVerified) {
    if (ctx) await logAttempt(user, user.email, false, 'email_not_verified', ctx);
    throw new ApiError(403, 'Email chưa được xác minh', 'EMAIL_NOT_VERIFIED');
  }
}

async function loginWithGoogle(data, ctx) {
  const identity = await verifyGoogleCredential(data);
  await User.init();
  let user = await User.findOne({ googleSubject: identity.subject });

  if (!user) {
    user = await User.findOne({ email: identity.email });
    if (user && user.googleSubject !== identity.subject) throw googleLinkRequired();
  }
  if (!user) {
    assertAuthoritativeEmail(identity);

    try {
      user = await User.create({
        email: identity.email,
        fullName: identity.fullName || identity.email.split('@')[0].slice(0, 100),
        role: ROLES.STUDENT,
        emailVerified: true,
        passwordHash: await bcrypt.hash(generateOpaqueToken(), 10),
        googleSubject: identity.subject,
      });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      // A concurrent Google sign-in can win the insert. Only reuse the account if it has the same subject.
      user = await User.findOne({ googleSubject: identity.subject });
      if (!user) throw googleLinkRequired();
    }
  }

  assertGoogleEmailMatches(user, identity);
  await assertGoogleAccountAvailable(user, ctx);
  return issueLogin(user, ctx, identity);
}

async function linkGoogle(userId, sessionId, data) {
  const identity = await verifyGoogleCredential(data);
  assertAuthoritativeEmail(identity);
  await User.init();
  const user = await User.findById(userId);
  if (!user) throw ApiError.unauthorized('Session not found');
  await assertGoogleAccountAvailable(user);
  assertGoogleEmailMatches(user, identity);
  if (user.googleSubject && user.googleSubject !== identity.subject) throw googleAlreadyLinked();

  await sessions.assertActiveSession(userId, sessionId);
  try {
    const linked = await User.findOneAndUpdate({
      _id: userId,
      email: identity.email,
      ...availableAccount(),
      googleSubject: { $in: [null, identity.subject] },
    }, { $set: { googleSubject: identity.subject } }, { new: true, runValidators: true });
    if (!linked) throw googleAccountChanged();
    return toPublicUser(linked);
  } catch (error) {
    if (error?.code === 11000) throw googleAlreadyLinked();
    throw error;
  }
}

/** Re-sends an OTP. Always answers the same way so it cannot be used to discover which emails exist. */
async function resendOtp({ email, purpose }) {
  const user = await User.findOne({ email });
  const type = purpose === 'reset' ? TOKEN_TYPES.RESET_OTP : TOKEN_TYPES.VERIFY_EMAIL;
  const eligible = user && user.isActive && (purpose === 'reset' ? true : !user.emailVerified);
  if (eligible) {
    const otp = await tokens.issueOtp(user, type); // may throw OTP_COOLDOWN (429): the caller knows the email by now
    await tokens.sendOtpMail(user, type, otp);
  }
  return { sent: true };
}

/** BIZ-ACC-13 / BR-46: email + password login with temporary lock after repeated failures. */
async function login({ email, password }, ctx) {
  const user = await User.findOne({ email });
  if (!user) {
    await logAttempt(null, email, false, 'unknown_email', ctx);
    throw ApiError.unauthorized(GENERIC_LOGIN_ERROR);
  }

  if (user.lockUntil && user.lockUntil.getTime() > Date.now()) {
    await logAttempt(user, email, false, 'temp_locked', ctx);
    throw new ApiError(
      423,
      `Tài khoản tạm khóa, thử lại sau ${lockMinutesLeft(user)} phút`,
      'ACCOUNT_TEMP_LOCKED',
    );
  }

  const match = user.passwordHash ? await bcrypt.compare(password, user.passwordHash) : false;
  if (!match) {
    // A lock that already expired starts counting from zero again.
    if (user.lockUntil) {
      user.lockUntil = null;
      user.failedAttempts = 0;
    }
    user.failedAttempts += 1;
    const nowLocked = user.failedAttempts >= env.LOGIN_MAX_ATTEMPTS;
    if (nowLocked) {
      user.lockUntil = new Date(Date.now() + env.LOGIN_LOCK_MINUTES * 60 * 1000);
      user.failedAttempts = 0;
    }
    await user.save();
    await logAttempt(user, email, false, nowLocked ? 'wrong_password_locked' : 'wrong_password', ctx);
    if (nowLocked) {
      throw new ApiError(
        423,
        `Nhập sai quá ${env.LOGIN_MAX_ATTEMPTS} lần, tài khoản tạm khóa ${env.LOGIN_LOCK_MINUTES} phút`,
        'ACCOUNT_TEMP_LOCKED',
      );
    }
    throw ApiError.unauthorized(GENERIC_LOGIN_ERROR);
  }

  if (!user.isActive) {
    await logAttempt(user, email, false, 'account_locked', ctx);
    throw ApiError.forbidden('Tài khoản đã bị khóa, vui lòng liên hệ quản trị viên');
  }
  if (!user.emailVerified) {
    await logAttempt(user, email, false, 'email_not_verified', ctx);
    throw new ApiError(403, 'Email chưa được xác minh', 'EMAIL_NOT_VERIFIED');
  }

  return issueLogin(user, ctx);
}

async function refresh({ refreshToken }) {
  return sessions.rotateSession(refreshToken, (id) => User.findById(id));
}

async function logout({ refreshToken }) {
  await sessions.endSessionByRefreshToken(refreshToken);
  return { loggedOut: true };
}

/** BIZ-ACC-09: starts the "forgot password" flow. Same answer whether or not the email exists. */
async function forgotPassword({ email }) {
  const user = await User.findOne({ email });
  if (user && user.isActive) {
    try {
      const otp = await tokens.issueOtp(user, TOKEN_TYPES.RESET_OTP);
      await tokens.sendOtpMail(user, TOKEN_TYPES.RESET_OTP, otp);
    } catch (err) {
      if (!(err instanceof ApiError && err.code === 'OTP_COOLDOWN')) throw err;
    }
  }
  return { sent: true };
}

/** Exchanges a correct reset OTP for a one-time reset token. */
async function verifyResetOtp({ email, otp }) {
  const user = await User.findOne({ email });
  await tokens.consumeOtp(user, TOKEN_TYPES.RESET_OTP, otp);
  const resetToken = await tokens.issueResetTicket(user);
  return { resetToken };
}

/** Sets a new password with a reset token (from OTP verification or from an admin-sent link). BR-49 applies. */
async function resetPassword({ resetToken, password }) {
  const ticket = await tokens.loadResetTicket(resetToken);
  const user = await User.findById(ticket.user);
  if (!user || (ticket.emailRevision ?? 0) !== (user.emailRevision ?? 0)) throw tokens.invalidResetTicket();
  assertPassword(password, { email: user.email, fullName: user.fullName });
  const passwordHash = await bcrypt.hash(password, 10);
  await tokens.consumeResetTicket(ticket);

  // An email change during validation must not let a ticket for the old address verify the new one.
  const updated = await User.updateOne(
    { _id: user.id, email: user.email, ...tokens.revisionFilter(user.emailRevision) },
    { $set: { passwordHash, failedAttempts: 0, lockUntil: null, emailVerified: true } },
  );
  if (updated.matchedCount !== 1) throw tokens.invalidResetTicket();
  await sessions.revokeAllSessions(user.id);
  return { reset: true };
}

async function verifyGoogleIdToken(idToken) {
  if (!env.GOOGLE_CLIENT_ID) {
    throw new ApiError(503, 'Đăng nhập Google chưa được cấu hình', 'GOOGLE_AUTH_NOT_CONFIGURED');
  }
  const url = `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw ApiError.unauthorized('Xác thực Google không hợp lệ', 'GOOGLE_TOKEN_INVALID');
  }
  const payload = await res.json();
  const verified = payload.email_verified === true || payload.email_verified === 'true';
  if (payload.aud !== env.GOOGLE_CLIENT_ID || !verified || !payload.email || !payload.sub) {
    throw ApiError.unauthorized('Token Google không hợp lệ hoặc email chưa xác minh', 'GOOGLE_TOKEN_INVALID');
  }
  return {
    googleId: String(payload.sub),
    email: String(payload.email).trim().toLowerCase(),
    fullName: String(payload.name || payload.email.split('@')[0]).trim().slice(0, 100),
    avatarUrl: payload.picture ? String(payload.picture) : null,
  };
}

/** Signs in or creates a verified STUDENT account from a Google ID token. */
async function googleAuth({ idToken }, ctx, verifier = verifyGoogleIdToken) {
  const profile = await verifier(idToken);
  let user = await User.findOne({ $or: [{ googleId: profile.googleId }, { email: profile.email }] });

  if (user) {
    if (!user.isActive) {
      await logAttempt(user, profile.email, false, 'account_locked', ctx);
      throw ApiError.forbidden('Tài khoản đã bị khóa, vui lòng liên hệ quản trị viên');
    }
    if (!user.googleId) user.googleId = profile.googleId;
    if (!user.emailVerified) user.emailVerified = true;
    if (!user.avatarUrl && profile.avatarUrl) user.avatarUrl = profile.avatarUrl;
  } else {
    user = await User.create({
      email: profile.email,
      fullName: profile.fullName,
      googleId: profile.googleId,
      authProvider: 'google',
      emailVerified: true,
      avatarUrl: profile.avatarUrl,
    });
  }

  return issueLogin(user, ctx);
}

async function me(userId) {
  const user = await User.findById(userId);
  if (!user) throw ApiError.notFound('User not found');
  return toPublicUser(user);
}

module.exports = {
  register,
  verifyEmail,
  resendOtp,
  login,
  loginWithGoogle,
  linkGoogle,
  refresh,
  logout,
  forgotPassword,
  verifyResetOtp,
  resetPassword,
  me,
};
