jest.mock('../../integrations/ai', () => ({ testPrompt: jest.fn() }));
jest.mock('../../shared/audit-log', () => ({ record: jest.fn() }));

const ai = require('../../integrations/ai');
const audit = require('../../shared/audit-log');
const service = require('./ai-config.service');

describe('BE-AIC-04 audit', () => {
  beforeEach(() => jest.clearAllMocks());

  it('records only safe metadata on success', async () => {
    ai.testPrompt.mockResolvedValue({ answer: 'secret answer', model: 'test-model', latencyMs: 12 });
    await service.testCurrentConfig('admin-1', 'private question', '127.0.0.1');
    expect(audit.record).toHaveBeenCalledWith({
      actorId: 'admin-1',
      action: 'ai.config.test',
      targetType: 'ai_config',
      targetId: 'current',
      meta: { success: true, model: 'test-model', promptChars: 16, latencyMs: 12 },
      ip: '127.0.0.1',
    });
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain('private question');
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain('secret answer');
  });

  it('records a failed test and preserves the error', async () => {
    ai.testPrompt.mockRejectedValue(Object.assign(new Error('Disabled'), { code: 'AI_FEATURE_DISABLED' }));
    await expect(service.testCurrentConfig('admin-1', 'hello')).rejects.toMatchObject({
      code: 'AI_FEATURE_DISABLED',
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        meta: { success: false, code: 'AI_FEATURE_DISABLED', promptChars: 5 },
      }),
    );
  });
});
