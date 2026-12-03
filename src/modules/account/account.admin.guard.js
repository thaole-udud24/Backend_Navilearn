const { randomUUID } = require('node:crypto');
const ApiError = require('../../utils/ApiError');
const logger = require('../../config/logger');
const { ROLES } = require('../../shared/roles');
const Deletion = require('../data-retention/learning-deletion.model');
const User = require('./account.auth.model');

const CLAIM_MS = 60_000;
const usableAdmin = { role: ROLES.ADMIN, isActive: true, emailVerified: true };
const accountChanged = () => ApiError.conflict('Thông tin tài khoản đã thay đổi. Vui lòng thử lại.', 'ACCOUNT_CHANGED');
const pendingDeletion = () => ({ isActive: false, pendingDeletionAt: new Date() });

async function applyAccountRestriction(userId, changes, expected = {}) {
  const now = new Date();
  // An expired claim stays non-countable until the record is changed, fencing its old holder.
  await User.updateMany({ 'adminRestriction.expiresAt': { $lte: now } }, { $unset: { adminRestriction: 1 } }, { timestamps: false });
  const claim = randomUUID();
  const target = await User.findOneAndUpdate(
    { ...expected, _id: userId, adminRestriction: null, pendingDeletionAt: null },
    { $set: { adminRestriction: { claim, expiresAt: new Date(now.getTime() + CLAIM_MS) } } },
    { new: true, timestamps: false },
  ).lean();
  if (!target) throw accountChanged();

  const ownClaim = { _id: userId, 'adminRestriction.claim': claim };
  try {
    if (target.role === ROLES.ADMIN && target.isActive === true && target.emailVerified === true) {
      const pending = await Deletion.distinct('target', { kind: 'account', finishedAt: null }).read('primary');
      const others = await User.countDocuments({
        ...usableAdmin, _id: { $ne: userId, $nin: pending }, adminRestriction: null, pendingDeletionAt: null,
      }).read('primary');
      if (!others) {
        throw ApiError.conflict('Hệ thống phải luôn còn ít nhất một quản trị viên đang hoạt động', 'LAST_ADMIN');
      }
    }

    const result = await User.findOneAndUpdate({
      ...expected,
      ...ownClaim,
      pendingDeletionAt: null,
      role: target.role ?? null,
      isActive: target.isActive ?? null,
      emailVerified: target.emailVerified ?? null,
    }, {
      ...changes,
      $unset: { ...changes.$unset, adminRestriction: 1 },
    }, { new: true, runValidators: true });
    if (!result) throw accountChanged();
    return result;
  } catch (error) {
    await User.updateOne(ownClaim, { $unset: { adminRestriction: 1 } }, { timestamps: false }).catch((releaseError) => {
      logger.warn({ errorCode: releaseError.code ?? releaseError.name }, 'Could not release account restriction claim');
    });
    throw error;
  }
}

async function stageAccountDeletion(user) {
  if (!user || user.pendingDeletionAt) return;
  await applyAccountRestriction(user.id, { $set: pendingDeletion() });
}

module.exports = { applyAccountRestriction, accountChanged, pendingDeletion, stageAccountDeletion };
