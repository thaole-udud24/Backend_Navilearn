process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/navilearn_test';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_access_secret';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret';

const User = require('./account.auth.model');
const Deletion = require('../data-retention/learning-deletion.model');
const { applyAccountRestriction } = require('./account.admin.guard');

const firstId = '64b000000000000000000001';
const secondId = '64b000000000000000000002';
const admin = { role: 'admin', isActive: true, emailVerified: true };

function accountFixture(accounts, { pending = [], beforeWrite = async () => {} } = {}) {
  const state = new Map(accounts.map((entry) => [entry._id, { ...entry }]));
  jest.spyOn(Deletion, 'distinct').mockReturnValue({ read: async () => pending });
  jest.spyOn(User, 'updateMany').mockImplementation(async (filter) => {
    for (const row of state.values()) {
      if (row.adminRestriction?.expiresAt <= filter['adminRestriction.expiresAt'].$lte) delete row.adminRestriction;
    }
    return { acknowledged: true };
  });
  jest.spyOn(User, 'findOneAndUpdate').mockImplementation((filter, mutation) => {
    const row = state.get(filter._id);
    if (mutation.$set.adminRestriction) {
      if (!row || row.adminRestriction || row.pendingDeletionAt) return { lean: async () => null };
      row.adminRestriction = mutation.$set.adminRestriction;
      return { lean: async () => ({ ...row }) };
    }
    return (async () => {
      await beforeWrite(row, state);
      const matches = row && row.adminRestriction?.claim === filter['adminRestriction.claim']
        && row.role === filter.role && row.isActive === filter.isActive && row.emailVerified === filter.emailVerified;
      if (!matches) return null;
      Object.assign(row, mutation.$set);
      delete row.adminRestriction;
      return row;
    })();
  });
  jest.spyOn(User, 'countDocuments').mockImplementation((filter) => ({
    read: async () => [...state.values()].filter((row) => row._id !== filter._id.$ne && !filter._id.$nin.includes(row._id)
      && row.role === filter.role && row.isActive === filter.isActive && row.emailVerified === filter.emailVerified
      && (filter.adminRestriction !== null || !row.adminRestriction)
      && (filter.pendingDeletionAt !== null || !row.pendingDeletionAt)).length,
  }));
  jest.spyOn(User, 'updateOne').mockImplementation(async (filter) => {
    const row = state.get(filter._id);
    if (row?.adminRestriction?.claim === filter['adminRestriction.claim']) delete row.adminRestriction;
    return { acknowledged: true };
  });
  return state;
}

describe('standalone Mongo admin invariant', () => {
  afterEach(() => jest.restoreAllMocks());

  it('permits a normal demotion when another verified active administrator remains', async () => {
    accountFixture([{ _id: firstId, ...admin }, { _id: secondId, ...admin }]);
    await expect(applyAccountRestriction(firstId, { $set: { role: 'student' } })).resolves.toMatchObject({ role: 'student' });
  });

  it.each([
    [{ isActive: false }, { isActive: false }],
    [{ role: 'student' }, { isActive: false, pendingDeletionAt: new Date() }],
  ])('keeps a usable administrator when two restrictions overlap', async (first, second) => {
    const state = accountFixture([{ _id: firstId, ...admin }, { _id: secondId, ...admin }]);
    const results = await Promise.allSettled([
      applyAccountRestriction(firstId, { $set: first }),
      applyAccountRestriction(secondId, { $set: second }),
    ]);
    expect(results.some(({ status, reason }) => status === 'rejected' && reason.code === 'LAST_ADMIN')).toBe(true);
    expect([...state.values()].some((row) => row.role === 'admin' && row.isActive && row.emailVerified)).toBe(true);
  });

  it('fences a stale owner after expiry cleanup makes its record eligible again', async () => {
    const state = accountFixture([{ _id: firstId, ...admin }, { _id: secondId, ...admin }], {
      beforeWrite: async (row) => {
        if (row._id !== firstId) return;
        row.adminRestriction.expiresAt = new Date(0);
        await applyAccountRestriction(secondId, { $set: { role: 'student' } });
      },
    });
    await expect(applyAccountRestriction(firstId, { $set: { role: 'student' } })).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' });
    expect(state.get(firstId)).toMatchObject(admin);
    expect(state.get(secondId).role).toBe('student');
  });

  it('blocks a write if the target becomes usable after reservation', async () => {
    const state = accountFixture([{ _id: firstId, ...admin, emailVerified: false }], {
      beforeWrite: async (row) => { row.emailVerified = true; },
    });
    await expect(applyAccountRestriction(firstId, { $set: { isActive: false } })).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' });
    expect(state.get(firstId)).toMatchObject(admin);
  });

  it('does not count a legacy pending deletion receipt as a usable administrator', async () => {
    const state = accountFixture([{ _id: firstId, ...admin }, { _id: secondId, ...admin }], { pending: [secondId] });
    await expect(applyAccountRestriction(firstId, { $set: { isActive: false } })).rejects.toMatchObject({ code: 'LAST_ADMIN' });
    expect(state.get(firstId)).toMatchObject(admin);
  });
});
