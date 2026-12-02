const { randomBytes } = require('node:crypto');
const bcrypt = require('bcryptjs');
const User = require('../src/modules/account/account.auth.model');
const { createSession } = require('../src/modules/account/account.session.service');

async function seedSmokeAccount(role) {
  const user = await User.create({
    email: `${role}@smoke.example`,
    fullName: `Smoke ${role}`,
    passwordHash: await bcrypt.hash(randomBytes(24).toString('hex'), 4),
    role,
    emailVerified: true,
  });
  const { accessToken } = await createSession(user);
  return { userId: user._id, accessToken };
}

module.exports = { seedSmokeAccount };
