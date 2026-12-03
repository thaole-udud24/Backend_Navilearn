const { randomUUID } = require('node:crypto');
const jwt = require('jsonwebtoken');
const { isObjectIdOrHexString } = require('mongoose');
const env = require('../../config/env');
const ApiError = require('../../utils/ApiError');
const Session = require('./account.session.model');
const { sha256, safeEqual } = require('./account.crypto');

const msFromExpires = (expires) => {
  const match = /^(\d+)([smhd])$/.exec(expires);
  if (!match) return 7 * 24 * 3600 * 1000;
  const unit = { s: 1000, m: 60000, h: 3600000, d: 86400000 }[match[2]];
  return Number(match[1]) * unit;
};

function signAccess(user, sid) {
  return jwt.sign({ sub: user.id, role: user.role, sid }, env.JWT_ACCESS_SECRET, {
    expiresIn: env.JWT_ACCESS_EXPIRES,
  });
}

function signRefresh(user, sid) {
  return jwt.sign({ sub: user.id, role: user.role, sid }, env.JWT_REFRESH_SECRET, {
    expiresIn: env.JWT_REFRESH_EXPIRES,
    jwtid: randomUUID(),
  });
}

const MAX_SESSIONS_PER_USER = 5;
const alreadyRefreshed = () => new ApiError(401, 'Phiên đăng nhập đã được làm mới.', 'SESSION_ALREADY_REFRESHED');

async function assertActiveSession(userId, sid) {
  const session = typeof sid === 'string' && /^[\da-f]{24}$/i.test(sid) && await Session.exists({
    _id: sid, user: userId, expiresAt: { $gt: new Date() },
  });
  if (!session) throw ApiError.unauthorized('Session not found');
}

/** BIZ-ACC-03: only the 5 most recent sessions are kept per user — drop the rest on new login. */
async function pruneOldSessions(userId) {
  const stale = await Session.find({ user: userId })
    .sort({ lastUsedAt: -1 })
    .skip(MAX_SESSIONS_PER_USER - 1)
    .select('_id');
  if (stale.length) await Session.deleteMany({ _id: { $in: stale.map((s) => s._id) } });
}

/** Creates a session (one per login/device) and returns its token pair. */
async function createSession(user, ctx = {}) {
  await pruneOldSessions(user.id);
  const session = await Session.create({
    user: user.id,
    tokenHash: 'pending',
    userAgent: String(ctx.userAgent || '').slice(0, 300),
    ip: ctx.ip || '',
    expiresAt: new Date(Date.now() + msFromExpires(env.JWT_REFRESH_EXPIRES)),
  });
  const refreshToken = signRefresh(user, session.id);
  session.tokenHash = sha256(refreshToken);
  await session.save();
  return { accessToken: signAccess(user, session.id), refreshToken, sessionId: session.id };
}

/** Validates a refresh token against its session and rotates it. */
async function rotateSession(refreshToken, loadUser) {
  let payload;
  try {
    payload = jwt.verify(refreshToken, env.JWT_REFRESH_SECRET);
  } catch (err) {
    throw ApiError.unauthorized('Invalid or expired refresh token');
  }
  const session = isObjectIdOrHexString(payload.sid) && isObjectIdOrHexString(payload.sub)
    ? await Session.findOne({ _id: payload.sid, user: payload.sub, expiresAt: { $gt: new Date() } })
    : null;
  if (!session) throw ApiError.unauthorized('Session not found');
  const previousHash = sha256(refreshToken);
  if (!safeEqual(session.tokenHash, previousHash)) throw alreadyRefreshed();
  const user = await loadUser(payload.sub);
  if (!user || !user.isActive || !user.emailVerified || user.role !== payload.role) {
    await session.deleteOne();
    throw ApiError.unauthorized('Session not found');
  }
  const newRefresh = signRefresh(user, session.id);
  const now = new Date();
  const refreshed = await Session.updateOne(
    { _id: session.id, user: user.id, tokenHash: previousHash, expiresAt: { $gt: now } },
    { $set: {
      tokenHash: sha256(newRefresh),
      lastUsedAt: now,
      expiresAt: new Date(now.getTime() + msFromExpires(env.JWT_REFRESH_EXPIRES)),
    } },
  );
  if (refreshed.matchedCount !== 1) {
    const rotated = await Session.exists({
      _id: session.id, user: user.id, expiresAt: { $gt: new Date() }, tokenHash: { $ne: previousHash },
    });
    if (rotated) throw alreadyRefreshed();
    throw ApiError.unauthorized('Session not found');
  }
  return { accessToken: signAccess(user, session.id), refreshToken: newRefresh };
}

/** Ends the session a refresh token belongs to. Silently ignores unknown/expired tokens (idempotent logout). */
async function endSessionByRefreshToken(refreshToken) {
  let payload;
  try {
    payload = jwt.verify(refreshToken, env.JWT_REFRESH_SECRET);
  } catch (err) {
    return;
  }
  if (isObjectIdOrHexString(payload.sid) && isObjectIdOrHexString(payload.sub)) {
    await Session.deleteOne({ _id: payload.sid, user: payload.sub });
  }
}

/** Revokes every session of a user, optionally keeping one (BR-49: password change logs out other sessions). */
const revokeAllSessions = (userId, exceptSid = null) =>
  Session.deleteMany({ user: userId, ...(exceptSid ? { _id: { $ne: exceptSid } } : {}) });

module.exports = { createSession, rotateSession, endSessionByRefreshToken, revokeAllSessions, assertActiveSession };
