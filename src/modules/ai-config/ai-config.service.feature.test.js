jest.mock('./ai-config.settings.model', () => ({
  findById: jest.fn(),
  findByIdAndUpdate: jest.fn(),
}));
jest.mock('../../shared/audit-log', () => ({ record: jest.fn() }));

const AiServiceSettings = require('./ai-config.settings.model');
const audit = require('../../shared/audit-log');
const service = require('./ai-config.service');
const { FEATURE_KEYS } = require('./ai-config.features');

describe('BE-AIC-03 feature settings', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    AiServiceSettings.findById.mockReturnValue({ lean: jest.fn().mockResolvedValue(null) });
    AiServiceSettings.findByIdAndUpdate.mockResolvedValue({});
  });

  it('defaults every feature to enabled for existing installations', async () => {
    const config = await service.getCurrentConfig();
    expect(Object.keys(config.features)).toEqual(FEATURE_KEYS);
    expect(Object.values(config.features).every(Boolean)).toBe(true);
  });

  it('stores one flag atomically and records the admin action', async () => {
    AiServiceSettings.findById.mockReturnValue({
      lean: jest.fn().mockResolvedValue({ features: { qa: false }, model: 'test-model' }),
    });
    const config = await service.setFeatureEnabled('admin-1', 'qa', false, '127.0.0.1');
    expect(config.features.qa).toBe(false);
    expect(config.features.explain_wrong).toBe(true);
    expect(AiServiceSettings.findByIdAndUpdate).toHaveBeenCalledWith(
      'current',
      expect.objectContaining({ $set: { 'features.qa': false, updatedBy: 'admin-1' } }),
      expect.objectContaining({ upsert: true, runValidators: true }),
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'admin-1',
        action: 'ai.feature.toggle',
        targetId: 'qa',
        meta: { enabled: false },
      }),
    );
  });

  it('rejects unknown feature codes in the service too', async () => {
    await expect(service.setFeatureEnabled('admin-1', 'unknown', false)).rejects.toMatchObject({
      status: 400,
    });
    expect(AiServiceSettings.findByIdAndUpdate).not.toHaveBeenCalled();
  });
});
