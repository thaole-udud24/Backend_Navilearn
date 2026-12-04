const mongoose = require('mongoose');
const ApiError = require('../../utils/ApiError');
const masteryService = require('../mastery/mastery.service');
const planningService = require('../planning/planning.service');
const PlanningItem = require('../planning/planning.model');
const PlanningGoal = require('../planning/planning.goal.model');
const Concept = require('../knowledge/knowledge.model');
const knowledgeService = require('../knowledge/knowledge.service');
const notificationService = require('../notification/notification.service');
const businessRuleService = require('../business-rule/business-rule.service');
const { VN_OFFSET_MS, dayRange } = require('../../utils/vnTime');
const AdaptiveActivity = require('./adaptive.model');
const { rankActivities, computePriority, buildActivity, explain } = require('./adaptive.priority');

const FIRST_PAGE = { limit: '100' }; // shortcut: only the first 100 mastery records / goals are considered

function copySessionFields(s, overrides = {}) {
  const plain = s.toObject ? s.toObject() : s;
  return {
    concept: plain.concept,
    startAt: plain.startAt,
    durationMin: plain.durationMin,
    status: plain.status,
    title: plain.title,
    chapterTitle: plain.chapterTitle,
    objectives: plain.objectives,
    note: plain.note,
    theoryContent: plain.theoryContent,
    questions: plain.questions,
    quizPassed: plain.quizPassed,
    lessonId: plain.lessonId,
    bookmarked: plain.bookmarked,
    ...overrides,
  };
}

function buildVnDayStartMs(baseDate, addDays = 0) {
  const vn = new Date(new Date(baseDate).getTime() + VN_OFFSET_MS);
  return Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate() + addDays) - VN_OFFSET_MS;
}

function vnDayOfWeek(dayStartMs) {
  return new Date(dayStartMs + VN_OFFSET_MS).getUTCDay();
}

function withVnTimeOfDay(dayStartMs, refDate, offsetMinutes = 0) {
  const vnRef = new Date(new Date(refDate).getTime() + VN_OFFSET_MS);
  const baseMin = vnRef.getUTCHours() * 60 + vnRef.getUTCMinutes() + offsetMinutes;
  const clampedMin = Math.min(Math.max(baseMin, 0), 23 * 60 + 30);
  return new Date(dayStartMs + clampedMin * 60000);
}

// Schedule unfinished sessions starting tomorrow in UTC+7, respecting goal.restDays,
// goal.minutesPerDay, and never exceeding goal.deadline when set.
function scheduleSessionsWithGoal(sortedPending, goal, now) {
  const tomorrowStartMs = buildVnDayStartMs(now, 1);
  const restSet = new Set(goal?.restDays ?? []);
  const dailyCap = goal?.minutesPerDay || 120;
  const deadlineStartMs = goal?.deadline ? dayRange(goal.deadline).start.getTime() : null;

  const validDays = [];
  if (deadlineStartMs != null) {
    const span = Math.max(0, Math.round((deadlineStartMs - tomorrowStartMs) / 86400000));
    for (let d = 0; d <= span; d += 1) {
      const dayMs = tomorrowStartMs + d * 86400000;
      if (!restSet.has(vnDayOfWeek(dayMs))) validDays.push(dayMs);
    }
    if (validDays.length === 0) validDays.push(Math.max(tomorrowStartMs, deadlineStartMs));
  }

  const dayMinutes = new Map();
  let dayIdx = 0;
  let cursorMs = tomorrowStartMs;

  // An empty day always takes the session (so one longer than the cap still lands somewhere);
  // otherwise the session must fit in what is left of the day.
  const hasRoom = (ms, minutes) => {
    const used = dayMinutes.get(ms) ?? 0;
    return used === 0 || used + minutes <= dailyCap;
  };

  // shortcut: days are filled in order and never revisited, so a gap left by a long session stays empty.
  const nextOpenDayMs = (minutes) => {
    if (validDays.length > 0) {
      while (dayIdx < validDays.length && !hasRoom(validDays[dayIdx], minutes)) dayIdx += 1;
      if (dayIdx < validDays.length) return validDays[dayIdx];
      // If all days before deadline are full, distribute remaining sessions round-robin inside validDays.
      const fallbackMs = validDays[dayIdx % validDays.length];
      dayIdx += 1;
      return fallbackMs;
    }
    while (restSet.has(vnDayOfWeek(cursorMs)) || !hasRoom(cursorMs, minutes)) {
      cursorMs += 86400000;
    }
    return cursorMs;
  };

  const sessions = sortedPending.map(({ s }) => {
    const dayMs = nextOpenDayMs(s.durationMin);
    const dayUsedBefore = dayMinutes.get(dayMs) ?? 0;
    dayMinutes.set(dayMs, dayUsedBefore + s.durationMin);
    const startAt = withVnTimeOfDay(dayMs, s.startAt, dayUsedBefore > 0 ? dayUsedBefore : 0);
    return copySessionFields(s, { startAt, status: 'planned' });
  });
  // Nothing is dropped or pushed past the deadline: what does not fit the daily cap is only measured,
  // so the student can choose (v2.1 6.3.4). shortcut: the suggested minutes/day is a lower bound
  // (sessions are not split), packing may still need a little more.
  const missingMinutes = [...dayMinutes.values()].reduce((sum, used) => sum + Math.max(0, used - dailyCap), 0);
  const totalMinutes = sortedPending.reduce((sum, { s }) => sum + s.durationMin, 0);
  const longestMinutes = Math.max(0, ...sortedPending.map(({ s }) => s.durationMin));
  const neededPerDay = Math.min(480, Math.max(longestMinutes, Math.ceil(totalMinutes / (validDays.length || Infinity))));
  return { sessions, missingMinutes, suggestedMinutesPerDay: neededPerDay > dailyCap ? neededPerDay : null };
}

async function loadActivities(ownerId, now) {
  const { start: todayStart } = dayRange(now);
  const [{ items: masteries }, { items: goals }] = await Promise.all([
    masteryService.listForOwner(ownerId, FIRST_PAGE),
    planningService.listGoals(ownerId, { ...FIRST_PAGE, status: 'active' }),
  ]);

  const byConcept = new Map();
  const slot = (c) => {
    const id = String(c._id);
    if (!byConcept.has(id)) byConcept.set(id, { id, name: c.name });
    return byConcept.get(id);
  };
  masteries
    .filter((m) => m.concept)
    .forEach((m) => {
      slot(m.concept).mastery = m;
    });

  // Only active, non-expired goals affect priority; if a goal targets a root/parent
  // concept with leaf descendants, attach the goal to its leaf concepts so NBA never surfaces
  // an entire subject root instead of an actionable leaf concept.
  const activeGoals = goals.filter(
    (g) =>
      (!g.status || g.status === 'active') &&
      g.concept &&
      (!g.deadline || new Date(g.deadline) >= todayStart),
  );
  for (const g of activeGoals) {
    const goalConceptId = String(g.concept._id ?? g.concept);
    const leafIds = mongoose.isValidObjectId(goalConceptId)
      ? await knowledgeService.getDescendantLeafIds(goalConceptId).catch(() => [])
      : [];
    if (leafIds.length > 0) {
      const leafSet = new Set(leafIds.map(String));
      let attached = false;
      for (const [cid, entry] of byConcept.entries()) {
        if (leafSet.has(cid)) {
          if (!entry.goal) entry.goal = g;
          attached = true;
        }
      }
      if (!attached) {
        const firstLeaf = await Concept.findById(leafIds[0]).select('_id name').lean();
        if (firstLeaf) {
          const entry = slot(firstLeaf);
          if (!entry.goal) entry.goal = g;
        }
      }
    } else {
      const entry = slot(g.concept);
      if (!entry.goal) entry.goal = g;
    }
  }

  return [...byConcept.values()].map((c) => buildActivity(c, now));
}

// AP-ADP-01: pick the highest-priority concept (BR-40) and say why (BR-12).
async function nextBestAction(ownerId, now = new Date()) {
  const ranked = rankActivities(await loadActivities(ownerId, now));
  if (!ranked.length) return null;
  const top = ranked[0];
  return { concept: { id: top.id, name: top.name }, priority: top.priority, reason: explain(top) };
}

// Practice Hub P4: full priority-ranked review queue (BR-40 + BR-12).
async function priorityQueue(ownerId, now = new Date()) {
  const ranked = rankActivities(await loadActivities(ownerId, now));
  return ranked.slice(0, 20).map((item) => ({
    concept: { id: item.id, name: item.name },
    priority: item.priority,
    reason: explain(item),
    masteryScore: item.mastery?.score ?? 0,
    learningState: item.mastery?.learningState ?? 'NOT_SEEN',
  }));
}

// UC-ADP-02: the student starts the current recommendation; deduplicated per day+concept.
async function startNextBestAction(ownerId, now = new Date()) {
  const action = await nextBestAction(ownerId, now);
  if (!action) throw ApiError.conflict('No current recommendation to start');
  if (mongoose.isValidObjectId(ownerId) && mongoose.isValidObjectId(action.concept.id)) {
    const { start, end } = dayRange(now);
    const existing = await AdaptiveActivity.findOne({
      owner: ownerId,
      concept: action.concept.id,
      createdAt: { $gte: start, $lt: end },
    });
    if (existing) return { activity: existing, concept: action.concept };
  }

  const activity = await AdaptiveActivity.create({
    owner: ownerId,
    createdBy: ownerId,
    concept: action.concept.id,
    priority: action.priority,
    reason: action.reason,
  });
  return { activity, concept: action.concept };
}

async function getActivePlan(ownerId, planId, now = new Date()) {
  const plan = await planningService.getOwned(planId, { id: ownerId });
  if (plan.status !== 'active') throw ApiError.conflict('Plan is not active');
  await planningService.syncMissedSessions(plan, now);
  return plan;
}

const unfinished = (plan) => plan.sessions.filter((s) => s.status !== 'done' && s.status !== 'cancelled');
const missedSessions = (plan, now) =>
  unfinished(plan).filter((s) => s.status === 'missed' || s.startAt < now);

// AP-ADP-02: does this plan need replanning?
async function checkReplan(ownerId, planId, now = new Date()) {
  const plan = await getActivePlan(ownerId, planId, now);
  const missed = missedSessions(plan, now);
  return { needed: missed.length > 0, missedCount: missed.length };
}

const DAY_MS_ADP = 86400000;

// WP-14 (BR-N06.2): cấp `reschedule` chỉ đổi `startAt` của session đã có (sửa tại chỗ, giữ nguyên
// `_id`/`seq`/mọi nội dung khác) — không tạo plan mới, không cần sinh viên xác nhận. Điều kiện tự
// áp dụng: không thiếu quỹ thời gian (shortfall) và không session nào dời quá
// `reschedule.max_shift_days` ngày so với lịch cũ.
async function tryAutoApplyReschedule(plan, sortedPending, scheduled, shortfall, now) {
  if (shortfall) return null;
  const { 'reschedule.max_shift_days': maxShiftDays, 'reschedule.undo_hours': undoHours } =
    await businessRuleService.getPlanningParams();

  const maxActualShiftDays = sortedPending.reduce((max, { s }, idx) => {
    const newStartAt = scheduled[idx]?.startAt;
    if (!newStartAt) return max;
    const shiftDays = Math.abs(new Date(newStartAt) - new Date(s.startAt)) / DAY_MS_ADP;
    return Math.max(max, shiftDays);
  }, 0);
  if (maxActualShiftDays > maxShiftDays) return null;

  // Snapshot TRƯỚC khi sửa, để undo-reschedule khôi phục đúng nguyên trạng.
  plan.undoSnapshot = plan.sessions.map((s) => (s.toObject ? s.toObject() : { ...s }));

  // `s` ở đây là CHÍNH object đang nằm trong `plan.sessions` (unfinished()/missedSessions() chỉ
  // .filter(), không copy) — sửa thẳng `s.startAt` là sửa đúng session trong plan, không cần tra
  // lại bằng `.id()` (vừa đơn giản hơn, vừa không phụ thuộc Mongoose DocumentArray cụ thể).
  sortedPending.forEach(({ s }, idx) => {
    const newStartAt = scheduled[idx]?.startAt;
    if (!newStartAt) return;
    s.startAt = newStartAt;
    s.status = 'planned'; // bỏ lỡ/quá hạn → dời lịch, không còn "missed" nữa
  });

  plan.autoApplied = true;
  plan.undoUntil = new Date(now.getTime() + undoHours * 3600000);
  await plan.save();
  return { undoUntil: plan.undoUntil };
}

// AP-ADP-03: re-rank the unfinished sessions of a plan by BR-40 priority (BR-13). BR-N06: cấp
// `reschedule` (chỉ đổi startAt) tự áp dụng thẳng vào plan hiện tại; không đủ điều kiện thì rớt
// xuống cấp `repath` (hành vi cũ — tạo plan mới `proposed`, cần sinh viên xác nhận).
async function replan(ownerId, planId, now = new Date()) {
  const plan = await getActivePlan(ownerId, planId, now);
  const missed = missedSessions(plan, now);
  if (!missed.length) throw ApiError.conflict('No missed sessions to replan');

  const pending = unfinished(plan);
  const byId = new Map((await loadActivities(ownerId, now)).map((a) => [a.id, a]));
  const priorityOf = (s) =>
    computePriority(byId.get(String(s.concept)) || buildActivity({ id: String(s.concept) }, now));

  const sortedPending = pending.map((s) => ({ s, p: priorityOf(s) })).sort((x, y) => y.p - x.p);
  const goal =
    plan.goal && mongoose.isValidObjectId(plan.goal)
      ? await PlanningGoal.findById(plan.goal).lean()
      : null;
  const { sessions: rescheduled, missingMinutes, suggestedMinutesPerDay } = scheduleSessionsWithGoal(
    sortedPending,
    goal,
    now,
  );
  const shortfall = missingMinutes > 0 ? { missingMinutes, suggestedMinutesPerDay } : null;

  const reason =
    `${missed.length} phiên bị bỏ lỡ; ${rescheduled.length} phiên chưa học được xếp lại theo mức ưu tiên, bắt đầu từ ngày mai` +
    (shortfall ? `; thiếu ${missingMinutes} phút so với quỹ thời gian mỗi ngày` : '');

  const autoApplied = await tryAutoApplyReschedule(plan, sortedPending, rescheduled, shortfall, now);
  if (autoApplied) {
    try {
      await notificationService.create(ownerId, {
        title: 'Đã tự động dời lịch các buổi bị bỏ lỡ',
        content: `${reason} · Hoàn tác trước ${autoApplied.undoUntil.toLocaleString('vi-VN')} nếu không đồng ý.`,
        category: 'hoc_tap',
        link: '/student/planner',
      });
    } catch {
      // shortcut: notifying is secondary to the reschedule succeeding.
    }
    return { plan, reason, shortfall: null, tier: 'reschedule', undoUntil: autoApplied.undoUntil };
  }

  // Cấp repath: không tự áp dụng được (thiếu quỹ hoặc dời quá xa) → tạo đề xuất mới, cần xác nhận.
  // ADP-06: gọi replan() nhiều lần trong cùng ngày (ví dụ: cron chạy lại, SV bấm lại) phải trả về
  // CHÍNH đề xuất đã tạo hôm nay, không tạo thêm bản mới — kể cả khi bước supersede dưới đây đã
  // dọn dẹp các bản cũ, số đề xuất thực tế được tạo ra vẫn tăng lên mỗi lần gọi nếu không chặn ở đây.
  if (mongoose.isValidObjectId(ownerId) && mongoose.isValidObjectId(plan._id)) {
    const startOfDay = new Date(now);
    startOfDay.setHours(0, 0, 0, 0);
    const existingToday = await PlanningItem.findOne({
      owner: ownerId,
      status: 'proposed',
      replaces: plan._id,
      createdAt: { $gte: startOfDay },
    }).sort({ createdAt: -1 });
    if (existingToday) {
      return { plan: existingToday, reason: existingToday.reason, shortfall, tier: 'repath' };
    }
    // Supersede any previous unconfirmed proposal for the same plan.
    await PlanningItem.updateMany(
      { owner: ownerId, status: 'proposed', replaces: plan._id },
      { status: 'superseded' },
    );
  }
  const doneSessions = plan.sessions
    .filter((s) => s.status === 'done')
    .map((s) => copySessionFields(s, { status: 'done' }));
  const proposed = await planningService.create(ownerId, {
    title: `${plan.title} (điều chỉnh)`,
    status: 'proposed',
    replaces: plan._id,
    reason,
    goal: plan.goal ?? null,
    sessions: [...doneSessions, ...rescheduled],
  });

  try {
    await notificationService.create(ownerId, {
      title: 'Kế hoạch học tập được đề xuất lại',
      content: reason,
      category: 'hoc_tap',
      link: '/student/planner',
    });
  } catch {
    // shortcut: notifying is secondary to the replan succeeding.
  }

  return { plan: proposed, reason, shortfall, tier: 'repath' };
}

// WP-14 (BR-N06.3): hoàn tác MỘT LẦN một lượt tự-dời-lịch, trong hạn `undoUntil`.
async function undoReschedule(ownerId, planId) {
  const plan = await planningService.getOwned(planId, { id: ownerId });
  if (!plan.autoApplied || !plan.undoUntil) {
    throw ApiError.conflict('Kế hoạch này không có lượt tự dời lịch để hoàn tác', 'NO_AUTO_RESCHEDULE');
  }
  if (new Date() > plan.undoUntil) {
    throw new ApiError(410, 'Đã quá thời hạn hoàn tác 24 giờ, lịch hiện tại được giữ nguyên', 'UNDO_EXPIRED');
  }
  plan.sessions = plan.undoSnapshot;
  plan.undoSnapshot = undefined;
  plan.autoApplied = false;
  plan.undoUntil = null;
  await plan.save();
  return plan;
}

module.exports = {
  nextBestAction,
  priorityQueue,
  startNextBestAction,
  checkReplan,
  replan,
  undoReschedule,
};
