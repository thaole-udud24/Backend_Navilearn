const env = require('../../config/env');
const ApiError = require('../../utils/ApiError');
const mailer = require('../../integrations/mailer');
const { buildOtpVerificationEmail, buildResetLinkEmail } = require('../../integrations/mailer/templates');
const Token = require('./account.token.model');
const { generateOtp, generateOpaqueToken, sha256, safeEqual } = require('./account.crypto');

const { TOKEN_TYPES } = Token;
const MAX_OTP_ATTEMPTS = 5;
const RESET_TICKET_MINUTES = 15;

const otpHash = (userId, otp) => sha256(`${userId}:${otp}`);
const minutesFromNow = (m) => new Date(Date.now() + m * 60 * 1000);
const revisionFilter = (revision) => ({ emailRevision: revision || { $in: [null, 0] } });
const invalidResetTicket = () =>
  ApiError.badRequest('Liên kết đặt lại mật khẩu không hợp lệ hoặc đã hết hạn', 'RESET_TOKEN_INVALID');

/** Creates a fresh 6-digit OTP (replacing any older one of the same type) and returns the plain code. */
async function issueOtp(user, type, { enforceCooldown = true } = {}) {
  const scope = { user: user.id, type, ...revisionFilter(user.emailRevision) };
  if (enforceCooldown) {
    const last = await Token.findOne(scope).sort({ createdAt: -1 });
    if (last && Date.now() - last.createdAt.getTime() < env.OTP_RESEND_SECONDS * 1000) {
      throw new ApiError(
        429,
        `Vui lòng đợi ${env.OTP_RESEND_SECONDS} giây trước khi yêu cầu mã mới`,
        'OTP_COOLDOWN',
      );
    }
  }
  await Token.deleteMany(scope);
  const otp = generateOtp();
  await Token.create({
    user: user.id,
    type,
    tokenHash: otpHash(user.id, otp),
    emailRevision: user.emailRevision ?? 0,
    expiresAt: minutesFromNow(env.OTP_EXPIRES_MINUTES),
  });
  return otp;
}

/** Checks the OTP and consumes it. Wrong/expired/too many attempts all give the same OTP_INVALID error. */
async function consumeOtp(user, type, otp) {
  const invalid = () => ApiError.badRequest('Mã OTP không hợp lệ hoặc đã hết hạn', 'OTP_INVALID');
  const token = user ? await Token.findOne({ user: user.id, type, ...revisionFilter(user.emailRevision) })
    .sort({ createdAt: -1, _id: -1 }) : null;
  if (!token || token.expiresAt.getTime() <= Date.now()) throw invalid();
  if (token.attempts >= MAX_OTP_ATTEMPTS) {
    await token.deleteOne();
    throw invalid();
  }
  const stillValid = { _id: token._id, attempts: { $lt: MAX_OTP_ATTEMPTS }, expiresAt: { $gt: new Date() } };
  if (!safeEqual(token.tokenHash, otpHash(user.id, otp))) {
    await Token.updateOne(stillValid, { $inc: { attempts: 1 } });
    throw invalid();
  }
  const { deletedCount } = await Token.deleteOne(stillValid);
  if (deletedCount !== 1) throw invalid();
}

/** One-time ticket that allows exactly one password reset. Returns the plain token. */
async function issueResetTicket(user, minutes = RESET_TICKET_MINUTES) {
  await Token.deleteMany({ user: user.id, type: TOKEN_TYPES.RESET_TICKET, ...revisionFilter(user.emailRevision) });
  const plain = generateOpaqueToken();
  await Token.create({
    user: user.id,
    type: TOKEN_TYPES.RESET_TICKET,
    tokenHash: sha256(plain),
    emailRevision: user.emailRevision ?? 0,
    expiresAt: minutesFromNow(minutes),
  });
  return plain;
}

/** Reads the ticket without consuming it so account and password checks can complete first. */
async function loadResetTicket(plain) {
  const ticket = await Token.findOne({
    type: TOKEN_TYPES.RESET_TICKET, tokenHash: sha256(plain), expiresAt: { $gt: new Date() },
  });
  if (!ticket) throw invalidResetTicket();
  return ticket;
}

async function consumeResetTicket(ticket) {
  const { deletedCount } = await Token.deleteOne({
    _id: ticket._id, tokenHash: ticket.tokenHash, expiresAt: { $gt: new Date() },
  });
  if (deletedCount !== 1) throw invalidResetTicket();
}

function sendOtpMail(user, type, otp) {
  const isReset = type === TOKEN_TYPES.RESET_OTP;
  const baseUrl = env.FRONTEND_URL.replace(/\/$/, '');
  const verifyUrl = isReset
    ? `${baseUrl}/login`
    : `${baseUrl}/login?verifyEmail=${encodeURIComponent(user.email)}`;

  const { html, attachments } = buildOtpVerificationEmail({
    fullName: user.fullName,
    otp,
    expiresMinutes: env.OTP_EXPIRES_MINUTES,
    verifyUrl,
    isReset,
  });

  return mailer.sendMail({
    to: user.email,
    subject: isReset ? 'NaviLearn - Mã đặt lại mật khẩu' : 'NaviLearn - Mã xác minh email',
    text: `Xin chào ${user.fullName},\n\nMã ${isReset ? 'đặt lại mật khẩu' : 'xác minh email'} của bạn là: ${otp}\nMã có hiệu lực trong ${env.OTP_EXPIRES_MINUTES} phút. Không chia sẻ mã này với bất kỳ ai.\n\nNếu bạn không yêu cầu, hãy bỏ qua email này.`,
    html,
    attachments,
  });
}

function sendResetLinkMail(user, ticket, minutes) {
  const link = `${env.FRONTEND_URL.replace(/\/$/, '')}/login?resetToken=${ticket}`;
  const { html, attachments } = buildResetLinkEmail({
    fullName: user.fullName,
    link,
    minutes,
  });

  return mailer.sendMail({
    to: user.email,
    subject: 'NaviLearn - Đặt lại mật khẩu',
    text: `Xin chào ${user.fullName},\n\nQuản trị viên đã gửi cho bạn liên kết đặt lại mật khẩu (hiệu lực ${minutes} phút):\n${link}\n\nNếu bạn không yêu cầu, hãy bỏ qua email này.`,
    html,
    attachments,
  });
}

module.exports = {
  TOKEN_TYPES,
  issueOtp,
  consumeOtp,
  issueResetTicket,
  loadResetTicket,
  consumeResetTicket,
  revisionFilter,
  invalidResetTicket,
  sendOtpMail,
  sendResetLinkMail,
};
