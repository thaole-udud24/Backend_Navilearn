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

describe('AI feature enforcement', () => {
  beforeEach(() => jest.clearAllMocks());

  it('blocks a disabled feature before calling Gemini', async () => {
    configService.getCurrentConfig.mockResolvedValue(config(false));
    await expect(ai.ask('hello', 'qa')).rejects.toMatchObject({ status: 503, code: 'AI_FEATURE_DISABLED' });
    expect(GoogleGenerativeAI).not.toHaveBeenCalled();
  });

  it('allows an enabled feature', async () => {
    configService.getCurrentConfig.mockResolvedValue(config(true));
    GoogleGenerativeAI.mockImplementation(() => ({
      getGenerativeModel: () => ({ generateContent: async () => ({ response: { text: () => 'answer' } }) }),
    }));
    await expect(ai.ask('hello', 'qa')).resolves.toEqual({ answer: 'answer' });
  });
});
