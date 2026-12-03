jest.mock('../../config/env', () => ({
  ...jest.requireActual('../../config/env'),
  GEMINI_API_KEY: 'test-key',
}));
jest.mock('../../modules/ai-config/ai-config.service', () => ({ getCurrentConfig: jest.fn() }));
jest.mock('@google/generative-ai', () => ({ GoogleGenerativeAI: jest.fn() }));

const configService = require('../../modules/ai-config/ai-config.service');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const ai = require('./index');

const config = (enabled) => ({
  features: { qa: enabled },
  limits: { maxPromptChars: null, maxOutputTokensPerRequest: null },
  model: 'test-model',
});

// `integrations/ai/index.js` lazily creates and caches its Gemini client the first time any test
// calls `getClient()` successfully — it is never re-created afterwards, so every test in this file
// shares this one `generateContent` mock (reassigning `GoogleGenerativeAI.mockImplementation` later
// has no effect on an already-cached client). Set it up once, up front.
const generateContent = jest.fn().mockResolvedValue({ response: { text: () => 'answer' } });
GoogleGenerativeAI.mockImplementation(() => ({ getGenerativeModel: () => ({ generateContent }) }));

describe('AI feature enforcement', () => {
  beforeEach(() => {
    configService.getCurrentConfig.mockReset();
    generateContent.mockClear();
  });

  it('blocks a disabled feature before calling Gemini', async () => {
    configService.getCurrentConfig.mockResolvedValue(config(false));
    await expect(ai.ask('hello', 'qa')).rejects.toMatchObject({ status: 503, code: 'AI_FEATURE_DISABLED' });
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('allows an enabled feature', async () => {
    configService.getCurrentConfig.mockResolvedValue(config(true));
    await expect(ai.ask('allows-enabled-feature-prompt', 'qa', 'userAllows')).resolves.toEqual({
      answer: 'answer',
    });
  });

  // WP-02 / AC-04 spirit: the in-flight dedupe cache is keyed by userId — two different users
  // sending the identical prompt+feature must each trigger their own Gemini call, not share one.
  it('dedupe cache is scoped per user: same prompt from two users calls Gemini twice', async () => {
    configService.getCurrentConfig.mockResolvedValue(config(true));

    await Promise.all([
      ai.ask('scoped-per-user-prompt', 'qa', 'userA-scoped'),
      ai.ask('scoped-per-user-prompt', 'qa', 'userB-scoped'),
    ]);

    expect(generateContent).toHaveBeenCalledTimes(2);
  });

  it('dedupe cache still collapses a second call that arrives while the first is still pending', async () => {
    configService.getCurrentConfig.mockResolvedValue(config(true));
    // The cleanup in `ask()` removes the cache entry as soon as the underlying call settles (not
    // after the full 15s window — that window only bounds how long a *pending* call is dedupe-able).
    // So this only reproduces with a Gemini call that is still unresolved when the second request
    // arrives — a deferred promise simulates that "still waiting on the network" moment.
    let resolveGemini;
    generateContent.mockImplementationOnce(
      () => new Promise((resolve) => { resolveGemini = resolve; }),
    );

    const first = ai.ask('same-user-concurrent-prompt', 'qa', 'userC-concurrent');
    await new Promise((resolve) => setTimeout(resolve, 0)); // let `first` reach the pending Gemini call
    const second = ai.ask('same-user-concurrent-prompt', 'qa', 'userC-concurrent');
    resolveGemini({ response: { text: () => 'answer' } });
    await Promise.all([first, second]);

    expect(generateContent).toHaveBeenCalledTimes(1);
  });

  // BUG_STATUS.md ISSUE-1: a raw provider error (e.g. Gemini 503) must not leak its message/shape
  // past `ask()` — callers (and the global error handler) should see a normalized ApiError.
  it('wraps a raw provider error into a 503 ApiError instead of leaking its message', async () => {
    configService.getCurrentConfig.mockResolvedValue(config(true));
    generateContent.mockRejectedValueOnce(
      new Error('[GoogleGenerativeAI Error]: ... 503 Service Unavailable ...'),
    );

    await expect(ai.ask('provider-error-prompt', 'qa', 'userD-error')).rejects.toMatchObject({
      status: 503,
      code: 'AI_PROVIDER_UNAVAILABLE',
      message: 'Dịch vụ AI tạm thời không khả dụng, vui lòng thử lại sau',
    });
  });
});
