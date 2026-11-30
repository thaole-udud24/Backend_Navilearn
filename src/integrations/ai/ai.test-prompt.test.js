jest.mock('../../config/env', () => ({
  ...jest.requireActual('../../config/env'),
  GEMINI_API_KEY: 'test-key',
}));
jest.mock('../../modules/ai-config/ai-config.service', () => ({ getCurrentConfig: jest.fn() }));
jest.mock('@google/generative-ai', () => ({ GoogleGenerativeAI: jest.fn() }));

const configService = require('../../modules/ai-config/ai-config.service');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const ai = require('./index');
const generateContent = jest.fn();
const getGenerativeModel = jest.fn(() => ({ generateContent }));

const config = (overrides = {}) => ({
  provider: 'gemini',
  model: 'test-model',
  features: { qa: true },
  limits: { maxPromptChars: 100, maxOutputTokensPerRequest: 400 },
  ...overrides,
});

describe('BE-AIC-04 provider probe', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    configService.getCurrentConfig.mockResolvedValue(config());
    GoogleGenerativeAI.mockImplementation(() => ({ getGenerativeModel }));
    generateContent.mockResolvedValue({ response: { text: () => 'response' } });
  });

  it('uses the configured model with a bounded trial output', async () => {
    const result = await ai.testPrompt('Hello');
    expect(result).toMatchObject({ answer: 'response', model: 'test-model', maxOutputTokens: 256 });
    expect(result.latencyMs).toEqual(expect.any(Number));
    expect(getGenerativeModel).toHaveBeenCalledWith({
      model: 'test-model',
      generationConfig: { maxOutputTokens: 256 },
    });
  });

  it('respects a lower configured token limit', async () => {
    configService.getCurrentConfig.mockResolvedValue(
      config({
        limits: { maxPromptChars: 100, maxOutputTokensPerRequest: 64 },
      }),
    );
    expect((await ai.testPrompt('Hello')).maxOutputTokens).toBe(64);
  });

  it('rejects disabled QA and prompt length violations before calling the provider', async () => {
    configService.getCurrentConfig.mockResolvedValue(config({ features: { qa: false } }));
    await expect(ai.testPrompt('Hello')).rejects.toMatchObject({ code: 'AI_FEATURE_DISABLED' });
    configService.getCurrentConfig.mockResolvedValue(config());
    await expect(ai.testPrompt('x'.repeat(101))).rejects.toMatchObject({ code: 'AI_PROMPT_TOO_LONG' });
    expect(GoogleGenerativeAI).not.toHaveBeenCalled();
  });

  it('returns a safe error when Gemini fails', async () => {
    generateContent.mockRejectedValueOnce(new Error('provider details'));
    await expect(ai.testPrompt('Hello')).rejects.toMatchObject({
      status: 502,
      code: 'AI_CONFIG_TEST_FAILED',
    });
  });
});
