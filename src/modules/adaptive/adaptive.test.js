const { parsePagination } = require('../../utils/pagination');

describe('adaptive module', () => {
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
});

describe('adaptive priority (BR-40)', () => {
  const { WEIGHTS, computePriority, rankActivities } = require('./adaptive.priority');
  const full = { mastery: 0, importance: 1, prerequisite: 1, deadline: 1, forgetting: 1, timeFit: 1 };
  const none = { mastery: 100, importance: 0, prerequisite: 0, deadline: 0, forgetting: 0, timeFit: 0 };

  it('weights sum to 1', () => {
    expect(Object.values(WEIGHTS).reduce((s, x) => s + x, 0)).toBeCloseTo(1);
  });

  it('max inputs give 1, min inputs give 0', () => {
    expect(computePriority(full)).toBeCloseTo(1);
    expect(computePriority(none)).toBeCloseTo(0);
  });

  it('matches the BR-40 formula on a mixed case', () => {
    const a = { mastery: 40, importance: 0.5, prerequisite: 1, deadline: 0.8, forgetting: 0.2, timeFit: 1 };
    // 0.3*0.6 + 0.2*0.5 + 0.15*1 + 0.2*0.8 + 0.1*0.2 + 0.05*1 = 0.66
    expect(computePriority(a)).toBeCloseTo(0.66);
  });

  it('ranks highest priority first', () => {
    const r = rankActivities([
      { id: 'low', ...none },
      { id: 'high', ...full },
    ]);
    expect(r.map((x) => x.id)).toEqual(['high', 'low']);
  });
});
jest.mock('../mastery/mastery.service');
jest.mock('../planning/planning.service');
jest.mock('../notification/notification.service');
jest.mock('./adaptive.model');
jest.mock('../planning/planning.goal.model');
// WP-14: replan() reads reschedule.max_shift_days/undo_hours to decide auto-apply vs repath.
// Default max_shift_days: 0 — every existing "repath" test below reschedules sessions by at least
// a day, so this keeps their behavior (new proposed plan) unchanged; tests for the new auto-apply
// tier override this with mockResolvedValueOnce.
jest.mock('../business-rule/business-rule.service', () => ({
  getPlanningParams: jest.fn().mockResolvedValue({
    'reschedule.max_shift_days': 0,
    'reschedule.undo_hours': 24,
  }),
}));

describe('next best action (AP-ADP-01)', () => {
  const { buildActivity, explain } = require('./adaptive.priority');
  const masteryService = require('../mastery/mastery.service');
  const planningService = require('../planning/planning.service');
  const service = require('./adaptive.service');
  const now = new Date('2026-11-10T00:00:00Z');
  const inDays = (d) => new Date(now.getTime() + d * 86400000);

  it('buildActivity: no data gives neutral defaults', () => {
    expect(buildActivity({ id: 'c', name: 'C' }, now)).toMatchObject({
      mastery: 0,
      importance: 0.6,
      deadline: 0,
      forgetting: 0,
    });
  });

  it('buildActivity: deadline urgency and forgetting scale with days', () => {
    const a = buildActivity(
      {
        id: 'c',
        mastery: { score: 50, lastAttemptAt: inDays(-7) },
        goal: { importance: 5, deadline: inDays(3) },
      },
      now,
    );
    expect(a.deadline).toBeCloseTo(0.9);
    expect(a.forgetting).toBeCloseTo(0.5);
    expect(a.importance).toBe(1);
  });

  it('explain names the biggest contributor', () => {
    const base = { mastery: 100, importance: 0, prerequisite: 0, deadline: 0, forgetting: 0, timeFit: 0 };
    expect(explain({ ...base, mastery: 10 })).toMatch(/thành thạo/);
    expect(explain({ ...base, deadline: 1 })).toMatch(/hạn/);
  });

  it('picks the concept with the nearest goal over a well-known one', async () => {
    masteryService.listForOwner.mockResolvedValue({
      items: [{ concept: { _id: 'c1', name: 'A' }, score: 90, lastAttemptAt: now }],
    });
    planningService.listGoals.mockResolvedValue({
      items: [{ concept: { _id: 'c2', name: 'B' }, importance: 5, deadline: inDays(2) }],
    });
    const r = await service.nextBestAction('u1', now);
    expect(r.concept).toEqual({ id: 'c2', name: 'B' });
    expect(r.reason).toBeTruthy();
  });

  it('returns null when the student has no mastery and no goals', async () => {
    masteryService.listForOwner.mockResolvedValue({ items: [] });
    planningService.listGoals.mockResolvedValue({ items: [] });
    expect(await service.nextBestAction('u1', now)).toBeNull();
  });
});
describe('replan (AP-ADP-03)', () => {
  const masteryService = require('../mastery/mastery.service');
  const planningService = require('../planning/planning.service');
  const notificationService = require('../notification/notification.service');
  const PlanningGoal = require('../planning/planning.goal.model');
  const service = require('./adaptive.service');
  const now = new Date('2026-11-10T00:00:00Z');
  const at = (iso) => new Date(iso);
  const plan = (sessions, status = 'active') => ({
    _id: 'p1',
    title: 'W1',
    status,
    sessions,
    save: jest.fn().mockResolvedValue(undefined),
  });

  beforeEach(() => {
    masteryService.listForOwner.mockResolvedValue({
      items: [
        { concept: { _id: 'c1', name: 'A' }, score: 90, lastAttemptAt: now },
        { concept: { _id: 'c2', name: 'B' }, score: 10, lastAttemptAt: now },
      ],
    });
    planningService.listGoals.mockResolvedValue({ items: [] });
    planningService.create.mockImplementation(async (_owner, data) => data);
  });

  it('rejects a plan that is not active or has nothing missed', async () => {
    planningService.getOwned.mockResolvedValue(plan([], 'proposed'));
    await expect(service.replan('u1', 'p1', now)).rejects.toMatchObject({ status: 409 });
    planningService.getOwned.mockResolvedValue(
      plan([{ concept: 'c1', startAt: at('2026-11-12T08:00:00Z'), durationMin: 30, status: 'planned' }]),
    );
    await expect(service.replan('u1', 'p1', now)).rejects.toMatchObject({ status: 409 });
  });

  it('proposes a plan that preserves done sessions and puts the weaker concept first from tomorrow', async () => {
    planningService.getOwned.mockResolvedValue(
      plan([
        {
          concept: 'c1',
          startAt: at('2026-11-09T08:00:00Z'),
          durationMin: 30,
          status: 'planned',
          title: 'Buổi 1',
          chapterTitle: 'Chương 1',
          objectives: ['Mục tiêu 1'],
          theoryContent: 'Nội dung',
          questions: ['q1'],
          quizPassed: true,
          lessonId: 'l1',
          bookmarked: true,
        },
        { concept: 'c2', startAt: at('2026-11-12T09:30:00Z'), durationMin: 45, status: 'planned' },
        { concept: 'c1', startAt: at('2026-11-08T08:00:00Z'), durationMin: 30, status: 'done' },
      ]),
    );
    const { plan: proposed, reason } = await service.replan('u1', 'p1', now);
    expect(proposed.status).toBe('proposed');
    expect(proposed.replaces).toBe('p1');
    // done session is preserved; pending sessions are ranked weaker-first (c2 then c1)
    expect(proposed.sessions.filter((s) => s.status === 'done').map((s) => s.concept)).toEqual(['c1']);
    const pending = proposed.sessions.filter((s) => s.status === 'planned');
    expect(pending.map((s) => s.concept)).toEqual(['c2', 'c1']);
    expect(pending.map((s) => s.startAt.toISOString())).toEqual([
      '2026-11-11T09:30:00.000Z',
      '2026-11-11T08:45:00.000Z',
    ]);
    // metadata on the rescheduled session is preserved
    expect(pending[1]).toMatchObject({
      title: 'Buổi 1',
      chapterTitle: 'Chương 1',
      objectives: ['Mục tiêu 1'],
      theoryContent: 'Nội dung',
      questions: ['q1'],
      quizPassed: true,
      lessonId: 'l1',
      bookmarked: true,
    });
    expect(reason).toBeTruthy();
    expect(proposed.reason).toBe(reason);
  });

  // N13: a replan proposal is a real, meaningful event to notify the student about (BR-13/UC-ADP-03).
  it('creates a real "hoc_tap" notification for the student when a plan is replanned', async () => {
    planningService.getOwned.mockResolvedValue(
      plan([{ concept: 'c1', startAt: at('2026-11-09T08:00:00Z'), durationMin: 30, status: 'planned' }]),
    );
    await service.replan('u1', 'p1', now);
    expect(notificationService.create).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ category: 'hoc_tap', link: '/student/planner' }),
    );
  });

  it('inherits the goal link from the plan it replaces (Plan↔Goal link fix)', async () => {
    const original = plan([
      { concept: 'c1', startAt: at('2026-11-09T08:00:00Z'), durationMin: 30, status: 'planned' },
    ]);
    original.goal = 'g1';
    planningService.getOwned.mockResolvedValue(original);
    const { plan: proposed } = await service.replan('u1', 'p1', now);
    expect(proposed.goal).toBe('g1');
  });

  it('inherits a null goal for a legacy plan created before the field existed', async () => {
    planningService.getOwned.mockResolvedValue(
      plan([{ concept: 'c1', startAt: at('2026-11-09T08:00:00Z'), durationMin: 30, status: 'planned' }]),
    );
    const { plan: proposed } = await service.replan('u1', 'p1', now);
    expect(proposed.goal).toBeNull();
  });

  it('with a deadline, never packs more than goal.minutesPerDay into one day', async () => {
    PlanningGoal.findById.mockReturnValue({
      lean: () => Promise.resolve({ minutesPerDay: 90, deadline: at('2026-11-14T00:00:00Z'), restDays: [] }),
    });
    const original = plan([
      { concept: 'c2', startAt: at('2026-11-12T08:00:00Z'), durationMin: 75, status: 'planned' },
      { concept: 'c2', startAt: at('2026-11-13T08:00:00Z'), durationMin: 90, status: 'planned' },
      { concept: 'c1', startAt: at('2026-11-09T08:00:00Z'), durationMin: 30, status: 'planned' },
    ]);
    original.goal = '64b000000000000000000001';
    planningService.getOwned.mockResolvedValue(original);
    const { plan: proposed, shortfall } = await service.replan('u1', 'p1', now);
    expect(shortfall).toBeNull();
    const minutesPerVnDay = {};
    proposed.sessions.forEach((s) => {
      const day = new Date(s.startAt.getTime() + 7 * 3600000).toISOString().slice(0, 10);
      minutesPerVnDay[day] = (minutesPerVnDay[day] ?? 0) + s.durationMin;
    });
    expect(minutesPerVnDay).toEqual({ '2026-11-11': 75, '2026-11-12': 90, '2026-11-13': 30 });
  });
  it('when everything cannot fit before the deadline, keeps all sessions and reports the shortfall', async () => {
    PlanningGoal.findById.mockReturnValue({
      lean: () => Promise.resolve({ minutesPerDay: 90, deadline: at('2026-11-12T00:00:00Z'), restDays: [] }),
    });
    const original = plan([
      { concept: 'c2', startAt: at('2026-11-12T08:00:00Z'), durationMin: 90, status: 'planned' },
      { concept: 'c2', startAt: at('2026-11-12T09:00:00Z'), durationMin: 90, status: 'planned' },
      { concept: 'c2', startAt: at('2026-11-09T08:00:00Z'), durationMin: 90, status: 'planned' },
    ]);
    original.goal = '64b000000000000000000001';
    planningService.getOwned.mockResolvedValue(original);
    const { plan: proposed, reason, shortfall } = await service.replan('u1', 'p1', now);
    expect(proposed.sessions.filter((s) => s.status === 'planned')).toHaveLength(3);
    expect(shortfall).toEqual({ missingMinutes: 90, suggestedMinutesPerDay: 135 });
    expect(reason).toContain('thiếu 90 phút');
  });



  it('ignores cancelled sessions: not counted as missed, not rescheduled', async () => {
    planningService.getOwned.mockResolvedValue(
      plan([{ concept: 'c1', startAt: at('2026-11-09T08:00:00Z'), durationMin: 30, status: 'cancelled' }]),
    );
    await expect(service.checkReplan('u1', 'p1', now)).resolves.toEqual({ needed: false, missedCount: 0 });
    await expect(service.replan('u1', 'p1', now)).rejects.toMatchObject({ status: 409 });
  });

  // WP-14 (BR-N06.2): cấp `reschedule` — không thiếu quỹ, dời trong hạn mức → tự áp dụng thẳng
  // vào plan hiện tại, không tạo plan mới, không cần xác nhận.
  describe('auto-apply tier (BR-N06.2)', () => {
    const businessRuleService = require('../business-rule/business-rule.service');

    it('mutates the plan in place instead of creating a new proposed plan', async () => {
      businessRuleService.getPlanningParams.mockResolvedValueOnce({
        'reschedule.max_shift_days': 7,
        'reschedule.undo_hours': 24,
      });
      const missedSession = {
        concept: 'c1',
        startAt: at('2026-11-09T08:00:00Z'),
        durationMin: 30,
        status: 'missed',
      };
      const p = plan([missedSession]);
      planningService.getOwned.mockResolvedValue(p);
      // This describe block's outer `beforeEach` never clears call history (other tests rely on
      // accumulating it), so compare a delta instead of asserting "not called at all".
      const createCallsBefore = planningService.create.mock.calls.length;

      const result = await service.replan('u1', 'p1', now);

      expect(result.tier).toBe('reschedule');
      expect(planningService.create.mock.calls.length).toBe(createCallsBefore);
      expect(p.status).toBe('active'); // never touched — this IS the plan, not a replacement
      expect(p.autoApplied).toBe(true);
      expect(p.undoUntil).toBeInstanceOf(Date);
      expect(missedSession.status).toBe('planned'); // rescheduled, no longer "missed"
      expect(result.plan).toBe(p);
    });

    it('falls back to repath (new proposed plan) when the shift exceeds max_shift_days', async () => {
      businessRuleService.getPlanningParams.mockResolvedValueOnce({
        'reschedule.max_shift_days': 0,
        'reschedule.undo_hours': 24,
      });
      planningService.getOwned.mockResolvedValue(
        plan([{ concept: 'c1', startAt: at('2026-11-09T08:00:00Z'), durationMin: 30, status: 'missed' }]),
      );

      const result = await service.replan('u1', 'p1', now);

      expect(result.tier).toBe('repath');
      expect(result.plan.status).toBe('proposed');
      expect(planningService.create).toHaveBeenCalled();
    });

    it('falls back to repath when there is a budget shortfall, even with a tiny shift', async () => {
      businessRuleService.getPlanningParams.mockResolvedValueOnce({
        'reschedule.max_shift_days': 30,
        'reschedule.undo_hours': 24,
      });
      PlanningGoal.findById.mockReturnValue({
        lean: () => Promise.resolve({ minutesPerDay: 10, deadline: at('2026-11-11T00:00:00Z'), restDays: [] }),
      });
      const original = plan([
        { concept: 'c1', startAt: at('2026-11-09T08:00:00Z'), durationMin: 90, status: 'missed' },
      ]);
      original.goal = '64b000000000000000000001';
      planningService.getOwned.mockResolvedValue(original);

      const result = await service.replan('u1', 'p1', now);

      expect(result.tier).toBe('repath');
      expect(result.shortfall).toBeTruthy();
    });
  });
});

describe('undoReschedule (WP-14 / BR-N06.3)', () => {
  const planningService = require('../planning/planning.service');
  const service = require('./adaptive.service');

  beforeEach(() => jest.clearAllMocks());

  it('restores the pre-reschedule snapshot and clears the auto-apply markers', async () => {
    const snapshot = [{ concept: 'c1', startAt: new Date('2026-11-09T08:00:00Z'), status: 'missed' }];
    const plan = {
      autoApplied: true,
      undoUntil: new Date(Date.now() + 3600000),
      undoSnapshot: snapshot,
      sessions: [{ concept: 'c1', startAt: new Date('2026-11-11T08:00:00Z'), status: 'planned' }],
      save: jest.fn().mockResolvedValue(undefined),
    };
    planningService.getOwned.mockResolvedValue(plan);

    const result = await service.undoReschedule('u1', 'p1');

    expect(result.sessions).toBe(snapshot);
    expect(result.autoApplied).toBe(false);
    expect(result.undoUntil).toBeNull();
    expect(plan.save).toHaveBeenCalled();
  });

  it('rejects when the plan has no auto-applied reschedule to undo', async () => {
    planningService.getOwned.mockResolvedValue({ autoApplied: false, undoUntil: null });
    await expect(service.undoReschedule('u1', 'p1')).rejects.toMatchObject({ status: 409 });
  });

  it('rejects with 410 once past undoUntil', async () => {
    planningService.getOwned.mockResolvedValue({
      autoApplied: true,
      undoUntil: new Date(Date.now() - 1000),
      undoSnapshot: [],
    });
    await expect(service.undoReschedule('u1', 'p1')).rejects.toMatchObject({ status: 410 });
  });
});

describe('start activity (UC-ADP-02)', () => {
  const masteryService = require('../mastery/mastery.service');
  const planningService = require('../planning/planning.service');
  const Activity = require('./adaptive.model');
  const service = require('./adaptive.service');
  const now = new Date('2026-11-10T00:00:00Z');

  beforeEach(() => {
    planningService.listGoals.mockResolvedValue({ items: [] });
    Activity.create.mockImplementation(async (data) => data);
  });

  it('records the current recommendation as a started activity', async () => {
    masteryService.listForOwner.mockResolvedValue({
      items: [{ concept: { _id: 'c2', name: 'B' }, score: 10, lastAttemptAt: now }],
    });
    const r = await service.startNextBestAction('u1', now);
    expect(Activity.create).toHaveBeenCalledWith(expect.objectContaining({ owner: 'u1', concept: 'c2' }));
    expect(r.concept).toEqual({ id: 'c2', name: 'B' });
  });

  it('409 and no record when there is no recommendation', async () => {
    Activity.create.mockClear();
    masteryService.listForOwner.mockResolvedValue({ items: [] });
    await expect(service.startNextBestAction('u1', now)).rejects.toMatchObject({ status: 409 });
    expect(Activity.create).not.toHaveBeenCalled();
  });
});

describe('replan check (AP-ADP-02)', () => {
  const planningService = require('../planning/planning.service');
  const service = require('./adaptive.service');
  const now = new Date('2026-11-10T00:00:00Z');
  const session = (iso, status = 'planned') => ({
    concept: 'c1',
    startAt: new Date(iso),
    durationMin: 30,
    status,
  });
  const plan = (sessions, status = 'active') => ({ _id: 'p1', title: 'W1', status, sessions });

  it('needs replanning when a planned session is already in the past', async () => {
    planningService.getOwned.mockResolvedValue(
      plan([session('2026-11-09T08:00:00Z'), session('2026-11-12T08:00:00Z')]),
    );
    expect(await service.checkReplan('u1', 'p1', now)).toEqual({ needed: true, missedCount: 1 });
  });

  it('counts sessions marked missed, ignores done and future ones', async () => {
    planningService.getOwned.mockResolvedValue(
      plan([
        session('2026-11-12T08:00:00Z', 'missed'),
        session('2026-11-08T08:00:00Z', 'done'),
        session('2026-11-13T08:00:00Z'),
      ]),
    );
    expect(await service.checkReplan('u1', 'p1', now)).toEqual({ needed: true, missedCount: 1 });
  });

  it('no replan needed when nothing is missed; 409 when the plan is not active', async () => {
    planningService.getOwned.mockResolvedValue(plan([session('2026-11-12T08:00:00Z')]));
    expect(await service.checkReplan('u1', 'p1', now)).toEqual({ needed: false, missedCount: 0 });
    planningService.getOwned.mockResolvedValue(plan([], 'proposed'));
    await expect(service.checkReplan('u1', 'p1', now)).rejects.toMatchObject({ status: 409 });
  });
});
