const { parsePagination } = require('../../utils/pagination');
const {
  createRuleSchema,
  updateRuleSchema,
  resetRuleSchema,
  idParamsSchema,
} = require('./business-rule.validation');
const { assertValidValue, DEFAULT_RISK_THRESHOLDS } = require('./business-rule.service');

describe('business-rule module', () => {
  it('parsePagination defaults page=1 limit=20', () => {
    const { page, limit, skip } = parsePagination({});
    expect(page).toBe(1);
    expect(limit).toBe(20);
    expect(skip).toBe(0);
  });

  it('parsePagination caps limit at 100', () => {
    const { limit } = parsePagination({ limit: '500' });
    expect(limit).toBe(100);
  });

  it('validates createRuleSchema properly', () => {
    const validData = {
      ruleCode: 'BR-15',
      name: 'Ngưỡng AI Help Ratio',
      category: 'AI',
      value: 0.7,
      defaultValue: 0.7,
      unit: '%',
      description: 'Quy tắc kiểm tra tỷ lệ trợ giúp từ AI',
    };
    const parsed = createRuleSchema.safeParse(validData);
    expect(parsed.success).toBe(true);
  });

  it('rejects createRuleSchema with missing required fields', () => {
    const invalidData = {
      name: 'Thiếu ruleCode và value',
    };
    const parsed = createRuleSchema.safeParse(invalidData);
    expect(parsed.success).toBe(false);
  });

  it('validates updateRuleSchema with partial fields and reason', () => {
    const updateData = {
      value: 0.8,
      reason: 'Nâng ngưỡng phát hiện rủi ro',
    };
    const parsed = updateRuleSchema.safeParse(updateData);
    expect(parsed.success).toBe(true);
    expect(parsed.data.reason).toBe('Nâng ngưỡng phát hiện rủi ro');
  });

  it('validates resetRuleSchema with default reason', () => {
    const parsed = resetRuleSchema.safeParse({});
    expect(parsed.success).toBe(true);
    expect(parsed.data.reason).toBe('Khôi phục về giá trị mặc định');
  });

  it('rejects BR-15 out of range', () => {
    expect(() => assertValidValue('BR-15', 1.5)).toThrow();
  });
  it('accepts BR-15 = 0.7', () => {
    expect(() => assertValidValue('BR-15', 0.7)).not.toThrow();
  });

  it('rejects NBA weights not summing to 1', () => {
    expect(() =>
      assertValidValue('BR-12-NBA-WEIGHTS', { urgency: 0.5, weakness: 0.5, prerequisite: 0.5 }),
    ).toThrow();
  });

  it('rejects non-increasing review intervals', () => {
    expect(() => assertValidValue('BR-16-INTERVALS', [1, 7, 3])).toThrow();
  });

  it('rejects malformed id', () => {
    expect(idParamsSchema.safeParse({ id: 'abc' }).success).toBe(false);
  });

  it('rejects empty value for a custom ruleCode without a validator (BR-51)', () => {
    expect(() => assertValidValue('BR-99-CUSTOM', '')).toThrow();
    expect(() => assertValidValue('BR-99-CUSTOM', undefined)).toThrow();
  });

  it('rejects a custom ruleCode value whose type differs from its defaultValue', () => {
    expect(() => assertValidValue('BR-99-CUSTOM', 'not-a-number', 10)).toThrow();
  });

  it('accepts a custom ruleCode value matching its defaultValue type', () => {
    expect(() => assertValidValue('BR-99-CUSTOM', 20, 10)).not.toThrow();
  });

  // B14: BR-17-FALLING-BEHIND is now a % completion-gap threshold (N9's schedule-risk check), not a
  // raw day count — confirm the validator was updated to match.
  it('validates BR-17-FALLING-BEHIND as a percentage (0, 100]', () => {
    expect(() => assertValidValue('BR-17-FALLING-BEHIND', 15)).not.toThrow();
    expect(() => assertValidValue('BR-17-FALLING-BEHIND', 0)).toThrow();
    expect(() => assertValidValue('BR-17-FALLING-BEHIND', 150)).toThrow();
  });

  it('exposes real default risk thresholds for B14 to seed from', () => {
    expect(DEFAULT_RISK_THRESHOLDS).toEqual({ 'risk.fallingBehindPercent': 15, 'risk.decayDays': 14 });
  });
});

describe('getRiskThresholds (B14 → N9 wiring)', () => {
  it('merges configured RISK/MASTERY rule values over the defaults', async () => {
    const service = require('./business-rule.service');
    const BusinessRule = require('./business-rule.model');
    // ensureDefaultRules now upserts per-ruleCode via bulkWrite rather than insertMany — stub it as
    // a no-op to keep this a pure unit test (no re-seeding).
    jest.spyOn(BusinessRule, 'bulkWrite').mockResolvedValue({});
    // getRiskThresholds and the getThresholds() it calls internally both query via BusinessRule.find —
    // one mock covering every rule code needed by either read keeps this a single, simple stub.
    jest.spyOn(BusinessRule, 'find').mockResolvedValue([
      { ruleCode: 'BR-17-FALLING-BEHIND', value: 25 },
      { ruleCode: 'BR-17-RETENTION-RISK', value: 10 },
      { ruleCode: 'MST-LEVEL-DEVELOPING', value: 35 },
    ]);

    const result = await service.getRiskThresholds();
    expect(result).toEqual({
      'risk.fallingBehindPercent': 25,
      'risk.decayDays': 10,
      'risk.weakMasteryPercent': 35,
    });

    BusinessRule.find.mockRestore();
    BusinessRule.bulkWrite.mockRestore();
  });
});
