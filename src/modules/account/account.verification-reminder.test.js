jest.mock('./account.auth.model', () => ({
  find: jest.fn(),
  findOneAndUpdate: jest.fn(),
}));
jest.mock('./account.token.service', () => ({
  issueOtp: jest.fn(),
  sendOtpMail: jest.fn(),
}));
jest.mock('../../config/logger', () => ({
  warn: jest.fn(),
}));

const User = require('./account.auth.model');
const tokens = require('./account.token.service');
const { TOKEN_TYPES } = require('./account.token.model');
const { REMINDER_DELAY_MS, sendUnverifiedEmailReminders } = require('./account.verification-reminder.job');

describe('sendUnverifiedEmailReminders', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('reminds unverified users older than 1 hour once via atomic claim', async () => {
    const now = new Date('2026-12-06T03:00:00Z');
    const claimedUser = { id: 'u1', _id: 'u1', email: 'test@ptit.edu.vn' };
    User.find.mockReturnValue({
      select: jest.fn().mockReturnValue({
        limit: jest.fn().mockResolvedValue([{ _id: 'u1' }, { _id: 'u2' }]),
      }),
    });
    User.findOneAndUpdate
      .mockResolvedValueOnce(claimedUser)
      .mockResolvedValueOnce(null);
    tokens.issueOtp.mockResolvedValue('123456');
    tokens.sendOtpMail.mockResolvedValue();

    const sent = await sendUnverifiedEmailReminders(now);

    expect(sent).toBe(1);
    const expectedCutoff = new Date(now.getTime() - REMINDER_DELAY_MS);
    expect(User.find).toHaveBeenCalledWith(expect.objectContaining({
      isActive: true,
      emailVerified: { $ne: true },
      googleSubject: null,
      verificationReminderSentAt: null,
      createdAt: { $lte: expectedCutoff },
    }));
    expect(tokens.issueOtp).toHaveBeenCalledWith(claimedUser, TOKEN_TYPES.VERIFY_EMAIL);
    expect(tokens.sendOtpMail).toHaveBeenCalledWith(claimedUser, TOKEN_TYPES.VERIFY_EMAIL, '123456');
  });
});
