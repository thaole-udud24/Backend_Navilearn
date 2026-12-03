process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/navilearn_test';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_access_secret';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret';

jest.mock('./ai-config.service', () => ({
  setFeatureEnabled: jest.fn(),
}));

const request = require('supertest');
const jwt = require('jsonwebtoken');
jest.mock('../../shared/access-session');

const app = require('../../app');
const service = require('./ai-config.service');
const { toggleFeatureSchema, featureParamsSchema } = require('./ai-config.validation');

const tokenFor = (role) =>
  jwt.sign({ sub: '64b000000000000000000001', role, sid: 'test' }, process.env.JWT_ACCESS_SECRET);
const url = '/api/v1/ai-config-items/current/features/qa';

describe('BE-AIC-03 feature toggle API', () => {
  beforeEach(() => jest.clearAllMocks());

  it('requires admin authentication', async () => {
    expect((await request(app).patch(url).send({ enabled: false })).status).toBe(401);
    expect(
      (
        await request(app)
          .patch(url)
          .set('Authorization', `Bearer ${tokenFor('student')}`)
          .send({ enabled: false })
      ).status,
    ).toBe(403);
  });

  it('rejects unknown features and non-boolean status', async () => {
    expect(featureParamsSchema.safeParse({ feature: 'not_a_feature' }).success).toBe(false);
    expect(toggleFeatureSchema.safeParse({ enabled: 'false' }).success).toBe(false);
    const unknown = await request(app)
      .patch('/api/v1/ai-config-items/current/features/not_a_feature')
      .set('Authorization', `Bearer ${tokenFor('admin')}`)
      .send({ enabled: false });
    const invalid = await request(app)
      .patch(url)
      .set('Authorization', `Bearer ${tokenFor('admin')}`)
      .send({ enabled: 'false' });
    expect(unknown.status).toBe(400);
    expect(invalid.status).toBe(400);
    expect(service.setFeatureEnabled).not.toHaveBeenCalled();
  });

  it('updates only the chosen feature and returns the config DTO', async () => {
    service.setFeatureEnabled.mockResolvedValue({ features: { qa: false, explain_wrong: true } });
    const res = await request(app)
      .patch(url)
      .set('Authorization', `Bearer ${tokenFor('admin')}`)
      .send({ enabled: false });
    expect(res.status).toBe(200);
    expect(res.body.data.features).toEqual({ qa: false, explain_wrong: true });
    expect(service.setFeatureEnabled).toHaveBeenCalledWith(
      '64b000000000000000000001',
      'qa',
      false,
      expect.any(String),
    );
  });
});
