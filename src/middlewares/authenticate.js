const jwt = require('jsonwebtoken');
const env = require('../config/env');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const accessSession = require('../shared/access-session');

const authenticate = asyncHandler(async (req, res, next) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) throw ApiError.unauthorized('Missing access token');

  let payload;
  try {
    payload = jwt.verify(token, env.JWT_ACCESS_SECRET);
  } catch (err) {
    throw ApiError.unauthorized('Invalid or expired access token');
  }

  const account = await accessSession.loadSessionAccount(payload);
  if (!account) throw ApiError.unauthorized('Phiên đăng nhập không tồn tại hoặc đã hết hạn');
  req.user = { id: String(account._id), role: account.role, sid: payload.sid };
  return next();
});

module.exports = authenticate;
