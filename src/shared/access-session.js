const { isObjectIdOrHexString } = require('mongoose');
const Session = require('../modules/account/account.session.model');
const { ROLES } = require('./roles');

async function loadSessionAccount({ sub, sid, role }) {
  if (!isObjectIdOrHexString(sub) || !isObjectIdOrHexString(sid) || !Object.values(ROLES).includes(role)) return null;

  const session = await Session.findOne({ _id: sid, user: sub, expiresAt: { $gt: new Date() } })
    .select('user')
    .populate({ path: 'user', match: { isActive: true, emailVerified: true, role }, select: 'role' })
    .lean();

  return session?.user ?? null;
}

module.exports = { loadSessionAccount };
