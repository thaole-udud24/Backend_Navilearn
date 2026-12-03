const { createHash } = require('crypto');
const { OAuth2Client } = require('google-auth-library');
const env = require('../../config/env');
const ApiError = require('../../utils/ApiError');
const { safeEqual } = require('./account.crypto');
const { emailField } = require('./account.auth.validation');

const client = new OAuth2Client();

const invalidToken = () => ApiError.badRequest(
  'Không thể xác minh thông tin đăng nhập Google. Vui lòng thử lại.',
  'GOOGLE_TOKEN_INVALID',
);

async function verifyGoogleCredential({ credential, nonceVerifier }) {
  if (!env.GOOGLE_CLIENT_ID) {
    throw new ApiError(503, 'Đăng nhập Google chưa được cấu hình.', 'GOOGLE_NOT_CONFIGURED');
  }

  let payload;
  try {
    const ticket = await client.verifyIdToken({ idToken: credential, audience: env.GOOGLE_CLIENT_ID });
    payload = ticket.getPayload();
  } catch {
    throw invalidToken();
  }

  const nonce = createHash('sha256').update(nonceVerifier).digest('base64url');
  const email = emailField.safeParse(payload?.email);
  if (
    typeof payload?.sub !== 'string' || !payload.sub || payload.sub.length > 255
    || typeof payload.nonce !== 'string' || !safeEqual(payload.nonce, nonce)
    || payload.email_verified !== true || !email.success || email.data.length > 254
  ) {
    throw invalidToken();
  }

  // A verified third-party email without an hd claim may have changed hands since Google verified it.
  const authoritative = email.data.endsWith('@gmail.com') || (typeof payload.hd === 'string' && !!payload.hd.trim());
  return {
    subject: payload.sub,
    email: email.data,
    fullName: typeof payload.name === 'string' ? payload.name.trim().slice(0, 100) : '',
    authoritative,
  };
}

module.exports = { verifyGoogleCredential };
