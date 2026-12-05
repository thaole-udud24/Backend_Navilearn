const {
  deriveLevel,
  nextLearningStateForAttempt,
  computeDisplayState,
  computeWeightedScore,
} = require('./mastery.service');

describe('mastery module', () => {
  it('derives level thresholds correctly with the default cut points', () => {
    expect(deriveLevel(10)).toBe('novice');
    expect(deriveLevel(40)).toBe('developing');
    expect(deriveLevel(70)).toBe('proficient');
    expect(deriveLevel(95)).toBe('mastered');
  });

  it('derives level using admin-configured thresholds (UC-BRL-10) instead of the defaults', () => {
    const thresholds = { 'mastery.developing': 20, 'mastery.proficient': 50, 'mastery.mastered': 80 };
    expect(deriveLevel(25, thresholds)).toBe('developing');
    expect(deriveLevel(85, thresholds)).toBe('mastered');
    expect(deriveLevel(10, thresholds)).toBe('novice');
  });
});

jest.mock('./mastery.model');
jest.mock('../business-rule/business-rule.service');

describe('upsertForAttempt (BR-38: no level from a single attempt)', () => {
  const MasteryItem = require('./mastery.model');
  const businessRuleService = require('../business-rule/business-rule.service');
  const { upsertForAttempt } = require('./mastery.service');

  beforeEach(() => {
    jest.resetAllMocks();
    businessRuleService.getThresholds.mockResolvedValue({
      'mastery.developing': 40,
      'mastery.proficient': 70,
      'mastery.mastered': 90,
    });
  });

  it('keeps level at novice on the 1st and 2nd attempt even with a high score', async () => {
    MasteryItem.findOne.mockResolvedValueOnce(null);
    MasteryItem.create.mockImplementationOnce(async (doc) => ({ ...doc, __v: 0 }));
    const r1 = await upsertForAttempt('owner1', 'c1', 95);
    expect(r1.level).toBe('novice');

    MasteryItem.findOne.mockResolvedValueOnce({
      ...r1,
      history: r1.history,
      save: jest.fn().mockResolvedValue(undefined),
    });
    const r2 = await upsertForAttempt('owner1', 'c1', 95);
    expect(r2.level).toBe('novice');
  });

  it('reflects the real level once the 3rd attempt is reached', async () => {
    MasteryItem.findOne.mockResolvedValueOnce({
      __v: 0,
      score: 95,
      attemptsCount: 2,
      correctCount: 2,
      history: [],
      save: jest.fn().mockResolvedValue(undefined),
    });
    const r3 = await upsertForAttempt('owner1', 'c1', 95);
    expect(r3.attemptsCount).toBe(3);
    expect(r3.level).toBe('mastered');
  });

  it('merges an attempt into the record another submission just created', async () => {
    const saved = {
      __v: 0,
      level: 'novice',
      learningState: 'PRACTICING',
      attemptsCount: 1,
      correctCount: 1,
      history: [{ score: 100, evidenceType: 'practice', at: new Date() }],
      save: jest.fn(),
    };
    MasteryItem.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce(saved);
    MasteryItem.create.mockRejectedValueOnce({ code: 11000, keyPattern: { owner: 1, concept: 1 } });

    const result = await upsertForAttempt('owner1', 'c1', 0);

    expect(result.attemptsCount).toBe(2);
    expect(result.correctCount).toBe(1);
    expect(result.score).toBe(50);
    expect(result.history.map((entry) => entry.score)).toEqual([100, 0]);
    expect(saved.save).toHaveBeenCalledTimes(1);
  });

  it('recalculates from the latest history after a concurrent update', async () => {
    const evidence = { score: 100, evidenceType: 'practice', at: new Date() };
    const stale = {
      __v: 0,
      level: 'novice',
      learningState: 'PRACTICING',
      attemptsCount: 1,
      correctCount: 1,
      history: [evidence],
      save: jest.fn().mockRejectedValue({ name: 'VersionError' }),
    };
    const latest = { ...stale, __v: 1, attemptsCount: 2, correctCount: 2, history: [evidence, evidence], save: jest.fn() };
    MasteryItem.findOne.mockResolvedValueOnce(stale).mockResolvedValueOnce(latest);

    const result = await upsertForAttempt('owner1', 'c1', 100);

    expect(result.attemptsCount).toBe(3);
    expect(result.correctCount).toBe(3);
    expect(result.score).toBe(100);
    expect(result.level).toBe('mastered');
    expect(result.history).toHaveLength(3);
    expect(latest.save).toHaveBeenCalledTimes(1);
  });
});

describe('computeWeightedScore (BR-38: w = w_loại_bài × w_mức_AI × w_thời_gian)', () => {
  it('weighs a chapter_test evidence more than a practice evidence of the same score', () => {
    const now = new Date();
    const practiceOnly = computeWeightedScore([
      { score: 80, evidenceType: 'practice', aiLevel: 0, at: now, reason: 'initial_grading' },
      { score: 40, evidenceType: 'chapter_test', aiLevel: 0, at: now, reason: 'initial_grading' },
    ]);
    const chapterHeavier = computeWeightedScore([
      { score: 40, evidenceType: 'practice', aiLevel: 0, at: now, reason: 'initial_grading' },
      { score: 80, evidenceType: 'chapter_test', aiLevel: 0, at: now, reason: 'initial_grading' },
    ]);
    // Same two scores, swapped evidenceType: the one scoring 80 on the heavier type pulls higher.
    expect(chapterHeavier).toBeGreaterThan(practiceOnly);
  });

  it('excludes content_completed entries (no tỷ lệ đúng) from the average', () => {
    const now = new Date();
    const score = computeWeightedScore([
      { score: 70, evidenceType: 'practice', aiLevel: 0, at: now, reason: 'initial_grading' },
      { score: 0, reason: 'content_completed', at: now },
    ]);
    expect(score).toBe(70);
  });

  it('decays older evidence toward less influence (BR-38 w_thời_gian)', () => {
    const now = new Date();
    const sixtyDaysAgo = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000);
    const recentHeavy = computeWeightedScore([
      { score: 90, evidenceType: 'chapter_test', aiLevel: 0, at: now, reason: 'initial_grading' },
      { score: 10, evidenceType: 'chapter_test', aiLevel: 0, at: sixtyDaysAgo, reason: 'initial_grading' },
    ]);
    expect(recentHeavy).toBeGreaterThan(50);
  });
});

describe('nextLearningStateForAttempt (BR-39)', () => {
  it('moves LEARNING to PRACTICING on the first practice attempt', () => {
    expect(nextLearningStateForAttempt('LEARNING', { score: 30, evidenceCount: 1 })).toBe('PRACTICING');
  });

  it('does not move PRACTICING to UNDERSTOOD with only 1 evidence even at a high score', () => {
    expect(nextLearningStateForAttempt('PRACTICING', { score: 90, evidenceCount: 1 })).toBe('PRACTICING');
  });

  it('moves PRACTICING to UNDERSTOOD at score>=70 with >=2 evidence', () => {
    expect(nextLearningStateForAttempt('PRACTICING', { score: 70, evidenceCount: 2 })).toBe('UNDERSTOOD');
  });

  it('moves UNDERSTOOD to APPLIED only via an independent check scoring >=80', () => {
    expect(
      nextLearningStateForAttempt('UNDERSTOOD', { score: 79, evidenceCount: 5, independentCheck: true }),
    ).toBe('UNDERSTOOD');
    expect(
      nextLearningStateForAttempt('UNDERSTOOD', { score: 85, evidenceCount: 5, independentCheck: false }),
    ).toBe('UNDERSTOOD');
    expect(
      nextLearningStateForAttempt('UNDERSTOOD', { score: 85, evidenceCount: 5, independentCheck: true }),
    ).toBe('APPLIED');
  });

  it('a new attempt moves DECAY_RISK back to PRACTICING ("ôn lại")', () => {
    expect(nextLearningStateForAttempt('DECAY_RISK', { score: 40, evidenceCount: 5 })).toBe('PRACTICING');
  });
});

describe('computeDisplayState (BR-39 decay, read-only derivation)', () => {
  it('flags DECAY_RISK when score drops below 60, without mutating stored state', () => {
    const item = { learningState: 'UNDERSTOOD', score: 55, lastAttemptAt: new Date() };
    expect(computeDisplayState(item)).toBe('DECAY_RISK');
    expect(item.learningState).toBe('UNDERSTOOD');
  });

  it('flags DECAY_RISK when last attempt was over 14 days ago', () => {
    const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
    const item = { learningState: 'PRACTICING', score: 80, lastAttemptAt: fifteenDaysAgo };
    expect(computeDisplayState(item)).toBe('DECAY_RISK');
  });

  it('does not flag LEARNING as decay-eligible', () => {
    const item = { learningState: 'LEARNING', score: 0, lastAttemptAt: null };
    expect(computeDisplayState(item)).toBe('LEARNING');
  });

  it('keeps a healthy PRACTICING state as-is', () => {
    const item = { learningState: 'PRACTICING', score: 80, lastAttemptAt: new Date() };
    expect(computeDisplayState(item)).toBe('PRACTICING');
  });

  // B14: BR-17-RETENTION-RISK is now Admin-configurable and fed in here instead of the hardcoded
  // 14-day constant (default stays 14, so the tests above are unaffected).
  it('accepts a configurable decayDays threshold (B14 wiring)', () => {
    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    const item = { learningState: 'PRACTICING', score: 80, lastAttemptAt: tenDaysAgo };
    expect(computeDisplayState(item)).toBe('PRACTICING'); // under the default 14-day threshold
    expect(computeDisplayState(item, 7)).toBe('DECAY_RISK'); // a stricter Admin threshold catches it
  });
});
