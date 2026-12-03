const { fitToBudget } = require('./fit-to-budget.service');

describe('fitToBudget (WP-09 / BR-N03)', () => {
  const items = [
    { seq: 1, priorityTier: 'core', estMinutes: 60 },
    { seq: 2, priorityTier: 'standard', estMinutes: 60 },
    { seq: 3, priorityTier: 'extended', estMinutes: 60 },
    { seq: 4, priorityTier: 'extended', estMinutes: 60 },
  ];

  it('keeps everything when the budget covers the total (AC-07 green path)', () => {
    const result = fitToBudget(items, { studyDays: 10, minutesPerDay: 60 }); // 600 min budget
    expect(result.items).toHaveLength(4);
    expect(result.fitLog).toHaveLength(0);
    expect(result.feasibility).toBe('green');
  });

  it('drops extended before standard, highest seq first (AC-07)', () => {
    const result = fitToBudget(items, { studyDays: 1, minutesPerDay: 180 }); // 180 min budget
    const keptTiers = result.items.map((i) => i.priorityTier);
    expect(keptTiers).toEqual(['core', 'standard', 'extended']); // seq 4 (extended) dropped first
    expect(result.items.some((i) => i.seq === 4)).toBe(false);
    expect(result.feasibility).toBe('yellow');
  });

  it('never drops core even when it alone exceeds the budget (AC-08 red)', () => {
    const result = fitToBudget(items, { studyDays: 1, minutesPerDay: 30 }); // 30 min budget, core alone is 60
    expect(result.items.some((i) => i.priorityTier === 'core')).toBe(true);
    expect(result.feasibility).toBe('red');
    expect(result.missingMinutes).toBe(30);
  });

  it('is pure: same input always produces the same output (AC-09)', () => {
    const budget = { studyDays: 2, minutesPerDay: 60 };
    const r1 = fitToBudget(items, budget);
    const r2 = fitToBudget(items, budget);
    expect(r1).toEqual(r2);
  });
});
