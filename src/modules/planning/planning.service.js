const ApiError = require('../../utils/ApiError');
const { parsePagination, buildMeta } = require('../../utils/pagination');
const PlanningItem = require('./planning.model');
const PlanningGoal = require('./planning.goal.model');
const QuestionItem = require('../question-bank/question-bank.model');
const StudentDocumentItem = require('../student-document/student-document.model');
const StudentSubjectItem = require('../student-subject/student-subject.model');
const AssetItem = require('../asset/asset.model');
const knowledgeService = require('../knowledge/knowledge.service');
const Concept = require('../knowledge/knowledge.model');
const PersonalConcept = require('../knowledge/knowledge.personal.model');
const businessRuleService = require('../business-rule/business-rule.service');
const { recordStudyActivity } = require('../account/account.study-activity.service');
const { resolveSubjectConceptIds } = require('../../shared/subjectFilter');
const { dayRange } = require('../../utils/vnTime');

const QUIZ_PASS_SCORE = 70;

// Auto-mark overdue scheduled sessions (planned before today in UTC+7) as `missed` so
// stageStatusMap unlocks subsequent stages and overdue metrics stay accurate without a cron job.
async function syncMissedSessions(plans, now = new Date()) {
  const list = Array.isArray(plans) ? plans : [plans];
  const { start: todayStart } = dayRange(now);
  await Promise.all(
    list.map(async (plan) => {
      if (!plan || plan.status !== 'active' || !Array.isArray(plan.sessions)) return;
      let changed = false;
      for (const s of plan.sessions) {
        if (s.status === 'planned' && new Date(s.startAt) < todayStart) {
          s.status = 'missed';
          changed = true;
        }
      }
      if (changed && typeof plan.save === 'function') {
        await plan.save();
      }
    }),
  );
}

// Chặng (stage) lock/unlock, derived — never persisted — from the sessions already stored, sorted
// chronologically: the first session is always open; each later one unlocks once the one before it
// is resolved (done, cancelled or missed all count — a missed/cancelled session must not permanently
// block the rest of the roadmap). Returns sessionId -> 'locked' | 'available' | 'completed'.
function stageStatusMap(sessions) {
  // WP-01 hotfix (ISS-11): order by the immutable `seq` assigned at creation time, not by
  // `startAt` — otherwise rescheduling session B to before session A would itself change which
  // stage is "current", even though the roadmap's content/order never changed. A plan created
  // before `seq` existed has it `null` on every session; for those (only) fall back to the old
  // startAt-based order so they keep working until the backfill script runs.
  const hasSeq = sessions.every((s) => s.seq != null);
  const ordered = hasSeq
    ? [...sessions].sort((a, b) => a.seq - b.seq)
    : [...sessions].sort((a, b) => new Date(a.startAt) - new Date(b.startAt));
  let previousResolved = true;
  const map = new Map();
  for (const s of ordered) {
    const stageStatus = s.status === 'done' ? 'completed' : previousResolved ? 'available' : 'locked';
    map.set(String(s._id), stageStatus);
    previousResolved = s.status !== 'planned';
  }
  return map;
}

// Attaches the derived `stageStatus` to a plan's sessions right before it leaves the service layer —
// callers that still need to .save() the Mongoose document must do so BEFORE calling this.
function withStageStatus(item) {
  const plain = item.toObject ? item.toObject() : item;
  const statusById = stageStatusMap(plain.sessions ?? []);
  plain.sessions = (plain.sessions ?? []).map((s) => ({
    ...s,
    stageStatus: statusById.get(String(s._id)),
  }));
  return plain;
}

// WP-01 hotfix: give every session that doesn't have a `seq` yet the next free number, in the
// order they already appear (that order IS the intended stage order at creation/carry-over time).
// Shared by create(), addSession() and confirm()'s done-session carry-over so `seq` is always
// complete on save, regardless of which path added the session.
function assignMissingSeq(sessions) {
  if (!sessions || sessions.length === 0) return;
  let nextSeq = sessions.reduce((max, s) => (s.seq != null && s.seq > max ? s.seq : max), 0) + 1;
  for (const s of sessions) {
    if (s.seq == null) {
      s.seq = nextSeq;
      nextSeq += 1;
    }
  }
}

// `goalId` (raw, from an untrusted request body — e.g. the manual "Tự thiết kế" create) is verified
// owned before being trusted; callers that already resolved+verified the goal themselves (template
// apply, AI generation, adaptive replan — see those services) pass the ready-to-use `goal` field
// directly instead, skipping the redundant re-check.
// Chống bấm đôi (doc §3.0.2 điểm 7): a double-click/retry on "tạo lộ trình" (AI, mẫu Admin, or a
// manual proposal) must not leave the student with two 'proposed' plans for the same goal. No
// client-sent idempotency_key exists yet, so this dedupes on the one thing that's actually
// identical across a resend: same owner + same goal, created moments ago.
const DUPLICATE_PLAN_WINDOW_MS = 10_000;

async function create(ownerId, { goalId, goal, ...data }) {
  let goalRef = goal ?? null;
  if (goalId) {
    await getOwnedGoal(goalId, { id: ownerId });
    goalRef = goalId;
  }
  if (goalRef && data.status === 'proposed') {
    // Must also match `replaces` (or its absence): a replan() proposal (replaces = that plan's id)
    // and an unrelated fresh "tạo lộ trình mới" for the same goal (replaces = null) are two
    // different, both-legitimate requests — deduping only on (owner, goal) would wrongly return
    // one in place of the other if they land within the same short window.
    const recent = await PlanningItem.findOne({
      owner: ownerId,
      goal: goalRef,
      status: 'proposed',
      replaces: data.replaces ?? null,
      createdAt: { $gte: new Date(Date.now() - DUPLICATE_PLAN_WINDOW_MS) },
    }).sort({ createdAt: -1 });
    if (recent) return withStageStatus(recent);
  }
  assignMissingSeq(data.sessions);
  // WP-12 (BR-N05.3): một đề xuất có hạn — quá `proposal.expire_days` chưa phản hồi thì tự hết hạn.
  let expiresAt = null;
  if (data.status === 'proposed') {
    const { 'proposal.expire_days': expireDays } = await businessRuleService.getPlanningParams();
    expiresAt = new Date(Date.now() + expireDays * 86400000);
  }
  const item = await PlanningItem.create({
    owner: ownerId,
    createdBy: ownerId,
    goal: goalRef,
    expiresAt,
    ...data,
  });

  return withStageStatus(item);
}

async function getPlanGoal(plan) {
  return plan.goal
    ? PlanningGoal.findById(plan.goal).select('owner concept subjectId').lean()
    : null;
}

// Real curriculum-coverage %: distinct real leaf Concepts the plan's sessions carry, over the total
// leaf Concept count of the goal's subject subtree (business doc §2/§4.9.1 "Phạm vi & giả định" —
// `uncovered_knowledge_ids[]`). Only a session whose `concept` IS a genuine leaf of that subtree
// counts — a session still carrying the goal's root subject concept (ad-hoc template step with no
// lesson, or an AI session the generator couldn't validly tag) does NOT count as covering anything,
// so this can legitimately read 0% rather than being inflated. Returns null (not 0%) when it can't
// be computed at all: no goal link (legacy plan), goal has no concept, or the subject has no
// recorded knowledge tree yet — never faking a number without real data behind it.
async function computeCoverageForConcept(plan, concept) {
  if (!concept) return null;
  const leafIds = await knowledgeService.getDescendantLeafIds(concept);
  if (!leafIds.length) return null;
  const leafSet = new Set(leafIds.map(String));
  const coveredLeafIds = new Set(
    (plan.sessions ?? []).map((s) => String(s.concept)).filter((c) => leafSet.has(c)),
  );
  return {
    coveredLeafCount: coveredLeafIds.size,
    totalLeafCount: leafIds.length,
    percent: Math.round((coveredLeafIds.size / leafIds.length) * 100),
  };
}

async function computeCoverage(plan) {
  const goal = await getPlanGoal(plan);
  return computeCoverageForConcept(plan, goal?.concept);
}

async function withCoverage(plain) {
  plain.coverage = await computeCoverage(plain);
  return plain;
}

async function excludeDeletedGoalPlans(ownerId) {
  const deletedGoalIds = await PlanningGoal.distinct('_id', { owner: ownerId, deletedAt: { $ne: null } });
  return deletedGoalIds.length ? { goal: { $nin: deletedGoalIds } } : {};
}

async function listForOwner(ownerId, query, requester) {
  const { page, limit, skip } = parsePagination(query);
  const subjectIds = await resolveSubjectConceptIds(query.subjectId, requester);
  const filter = {
    owner: ownerId,
    ...await excludeDeletedGoalPlans(ownerId),
    ...(query.status ? { status: query.status } : {}),
  };
  if (query.concept && subjectIds) {
    filter['sessions.concept'] = subjectIds.some((id) => String(id) === String(query.concept))
      ? query.concept
      : null;
  } else if (query.concept) {
    filter['sessions.concept'] = query.concept;
  } else if (subjectIds) {
    const goalIds = (
      await PlanningGoal.find({ owner: ownerId, concept: { $in: subjectIds } }).select('_id').lean()
    ).map((g) => g._id);
    filter.$or = [{ 'sessions.concept': { $in: subjectIds } }, { goal: { $in: goalIds } }];
  }
  const [items, total] = await Promise.all([
    PlanningItem.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
    PlanningItem.countDocuments(filter),
  ]);
  await syncMissedSessions(items);
  return {
    items: await Promise.all(items.map(withStageStatus).map(withCoverage)),
    meta: buildMeta(page, limit, total),
  };
}

// Personal learning data (BR-02/BR-35): owner only, admin gets no access.
async function getOwned(id, requester) {
  const item = await PlanningItem.findById(id);
  if (!item) throw ApiError.notFound('Plan not found');
  if (String(item.owner) !== String(requester.id)) throw ApiError.forbidden('Not the owner of this plan');
  return item;
}

async function getSessionNoteContexts(plan, goal) {
  const courseConcept = goal?.subjectId ?? goal?.concept;
  if (!courseConcept || String(goal.owner) !== String(plan.owner) || !plan.sessions.length) return new Map();

  const subjects = await StudentSubjectItem.find({ owner: plan.owner, concept: courseConcept }).select('_id').lean();
  if (!subjects.length) return new Map();

  const nodes = await PersonalConcept.find({
    owner: plan.owner,
    studentSubject: { $in: subjects.map((subject) => subject._id) },
    sourceConcept: { $in: [...new Set(plan.sessions.map((session) => String(session.concept)))] },
  }).select('_id sourceConcept status').lean();

  const nodesByConcept = new Map();
  for (const node of nodes) {
    const sourceId = String(node.sourceConcept);
    nodesByConcept.set(sourceId, nodesByConcept.has(sourceId) ? null : node);
  }
  return nodesByConcept;
}

async function getOwnedForResponse(id, requester) {
  const item = await getOwned(id, requester);
  await syncMissedSessions(item);
  const plan = withStageStatus(item);
  const goal = await getPlanGoal(plan);
  const [coverage, nodesByConcept] = await Promise.all([
    computeCoverageForConcept(plan, goal?.concept),
    getSessionNoteContexts(plan, goal),
  ]);
  plan.coverage = coverage;
  plan.sessions = plan.sessions.map((session) => {
    const node = nodesByConcept.get(String(session.concept));
    return {
      ...session,
      personalConceptId: node ? String(node._id) : null,
      personalConceptStatus: node?.status ?? null,
    };
  });
  return plan;
}

async function confirm(id, requester, { acceptRisk } = {}) {
  const item = await getOwned(id, requester);
  if (item.status !== 'proposed') throw ApiError.conflict('Plan is not awaiting confirmation');
  if (item.feasibility === 'red' && !acceptRisk) {
    throw new ApiError(422, 'Bạn cần xác nhận chấp nhận rủi ro để tiếp tục', 'RISK_NOT_ACCEPTED');
  }
  if (acceptRisk) item.acceptRisk = true;
  if (item.replaces) {
    const replaced = await PlanningItem.findOne({ _id: item.replaces, owner: item.owner });
    // `undefined` only happens in unit-test mocks that don't stub findOne; real Mongoose returns `null` when missing.
    if (replaced === null || (replaced && replaced.status !== 'active')) {
      throw ApiError.conflict('Original plan is no longer active');
    }
    // Preserve any sessions already marked `done` on the original plan so BR-11 history is never lost.
    if (replaced) {
      const existingKeys = new Set(
        (item.sessions ?? []).map((s) => `${String(s.concept)}:${new Date(s.startAt).getTime()}:${s.status}`),
      );
      const doneFromOld = (replaced.sessions ?? []).filter((s) => s.status === 'done');
      for (const s of doneFromOld) {
        const key = `${String(s.concept)}:${new Date(s.startAt).getTime()}:done`;
        if (!existingKeys.has(key)) {
          // Drop the old plan's own `seq` — it was only ever unique within that plan, so keeping it
          // could collide with a `seq` this (new) plan already assigned one of its own sessions.
          // assignMissingSeq below appends it after this plan's own max, which is all that matters:
          // a `done` session is always 'completed' in stageStatusMap() regardless of position.
          const carried = s.toObject ? s.toObject() : { ...s };
          carried.seq = null;
          item.sessions.push(carried);
        }
      }
      assignMissingSeq(item.sessions);
    }
  }
  item.status = 'active';
  item.expiresAt = null;
  item.updatedBy = requester.id;
  await item.save();
  if (item.replaces)
    await PlanningItem.updateOne({ _id: item.replaces, owner: item.owner }, { status: 'superseded' });

  return withStageStatus(item);
}

// WP-12 (BR-N05.2): từ chối đề xuất — KHÔNG gọi lại AI; chỉ ghi lý do. Gợi ý điều chỉnh cụ thể
// theo lý do (hạ quỹ dự kiến khi too_heavy, v.v.) để riêng cho tầng gọi (controller/FE) quyết định
// có tạo lại ngay hay không — service chỉ chịu trách nhiệm đổi trạng thái đúng.
// WP-12/BR-N05.2: "too_heavy" auto-regenerates a lighter proposal (-20% budget) from the same
// catalog template, deliberately bypassing build-proposal's AI fallback so rejecting never
// triggers a new AiRequest. "too_little_time"/"wrong_scope" need no server-side generation — the
// client branches its own flow (increase minutes/push deadline, or back to scope step) off
// `rejectReason` alone.
async function regenerateLighterProposal(ownerId, goalId) {
  const goal = await getOwnedGoal(goalId, { id: ownerId });
  const scopeIds = (goal.scopeKnowledgeIds?.length ? goal.scopeKnowledgeIds : [goal.subjectId || goal.concept])
    .filter(Boolean)
    .map(String);
  const PlanTemplateItem = require('../plan-template/plan-template.model');
  const template = await PlanTemplateItem.findOne({ status: 'published', concept: { $in: scopeIds } }).sort({
    updatedAt: -1,
  });
  if (!template || !goal.studyDays || !goal.minutesPerDay) return null;
  const planTemplateService = require('../plan-template/plan-template.service');
  const lighterBudget = {
    studyDays: goal.studyDays,
    minutesPerDay: Math.max(10, Math.round(goal.minutesPerDay * 0.8)),
  };
  return planTemplateService.apply(ownerId, template._id, goalId, lighterBudget);
}

async function reject(id, requester, { reason, note } = {}) {
  const item = await getOwned(id, requester);
  if (item.status !== 'proposed') throw ApiError.conflict('Plan is not awaiting confirmation');
  item.status = 'rejected';
  item.rejectReason = reason || 'other';
  item.rejectNote = note ?? null;
  item.updatedBy = requester.id;
  await item.save();
  if (item.rejectReason === 'too_heavy' && item.goal) {
    await regenerateLighterProposal(requester.id, item.goal)
      // eslint-disable-next-line no-console
      .catch((err) => console.error('[reject] regenerateLighterProposal failed', err)); // không chặn việc từ chối nếu tạo lại đề xuất lỗi
  }
  return withStageStatus(item);
}

// A planned session whose start has passed counts as missed (same rule as ADP's missedSessions).
const effectiveStatus = (s, now) => (s.status === 'planned' && s.startAt < now ? 'missed' : s.status);

// UC-PLN-01/02: sessions of the student's active plans, flat and sorted, for calendar and history views.
// shortcut: not paginated and not filterable by subject; a calendar needs the whole window.
async function listSessions(ownerId, { from, to, status, subjectId }, now = new Date(), requester) {
  const subjectIds = await resolveSubjectConceptIds(subjectId, requester);
  const allowedSet = subjectIds ? new Set(subjectIds.map(String)) : null;
  // `paused` plans (paused/closed goal) stay in the calendar and history; they are never auto-missed.
  const plans = await PlanningItem.find({ owner: ownerId, status: { $in: ['active', 'paused'] }, ...await excludeDeletedGoalPlans(ownerId) });
  await syncMissedSessions(plans, now);
  return plans
    .flatMap((p) =>
      p.sessions
        .filter((s) => !allowedSet || (s.concept && allowedSet.has(String(s.concept))))
        .map((s) => ({
          id: s._id,
          planId: p._id,
          planTitle: p.title,
          concept: s.concept,
          startAt: s.startAt,
          durationMin: s.durationMin,
        status: effectiveStatus(s, now),
        note: s.note,
      })),
    )
    .filter((s) => (!from || s.startAt >= from) && (!to || s.startAt < to) && (!status || s.status === status))
    .sort((a, b) => a.startAt - b.startAt);
}

// v2.1 §4.9.2: Phân rã mỗi buổi học thành các loại nhiệm vụ chuẩn theo tỷ lệ thời gian.
function buildTaskBreakdown(s) {
  const dur = Math.max(5, s.durationMin || 30);
  const hasTheory = Boolean(s.theoryContent && s.theoryContent.trim());
  const hasQuiz = (s.questions?.length ?? 0) > 0;

  if (hasTheory && hasQuiz) {
    const theoryMin = Math.max(5, Math.round(dur * 0.45));
    const exerciseMin = Math.max(5, Math.round(dur * 0.4));
    const checkMin = Math.max(1, dur - theoryMin - exerciseMin);
    return {
      taskType: 'MIXED',
      breakdown: [
        { type: 'THEORY', label: 'Học lý thuyết trọng tâm', minutes: theoryMin },
        { type: 'EXERCISE', label: 'Luyện bài tập vận dụng', minutes: exerciseMin },
        { type: 'QUICK_CHECK', label: 'Kiểm tra nhanh', minutes: checkMin },
      ],
    };
  }
  if (hasTheory) {
    return {
      taskType: 'THEORY',
      breakdown: [{ type: 'THEORY', label: 'Học lý thuyết trọng tâm', minutes: dur }],
    };
  }
  if (hasQuiz) {
    return {
      taskType: 'EXERCISE',
      breakdown: [{ type: 'EXERCISE', label: 'Luyện bài tập vận dụng', minutes: dur }],
    };
  }
  return {
    taskType: 'REVIEW_PREV',
    breakdown: [{ type: 'REVIEW_PREV', label: 'Ôn lại kiến thức', minutes: dur }],
  };
}

function toTask(plan, s) {
  const { taskType, breakdown } = buildTaskBreakdown(s);
  return {
    planId: plan._id,
    sessionId: s._id,
    concept: s.concept,
    title: s.title,
    chapterTitle: s.chapterTitle,
    durationMin: s.durationMin,
    status: s.status,
    quizPassed: s.quizPassed,
    startAt: s.startAt,
    questions: s.questions,
    hasQuiz: (s.questions?.length ?? 0) > 0,
    taskType,
    breakdown,
  };
}

// "Kế hoạch ngày" (B8 "Hôm nay"): derived grouping of the student's active-plan sessions whose
// startAt falls on one calendar day — no schema change, just a read-side view over sessions[].
async function getDailyPlan(ownerId, { date, subjectId } = {}, requester) {
  const { start, end } = dayRange(date ? new Date(date) : new Date());
  const subjectIds = await resolveSubjectConceptIds(subjectId, requester);
  const allowedSet = subjectIds ? new Set(subjectIds.map(String)) : null;
  const plans = await PlanningItem.find({ owner: ownerId, status: 'active', ...await excludeDeletedGoalPlans(ownerId) });
  await syncMissedSessions(plans);
  const tasks = plans
    .flatMap((p) =>
      p.sessions
        .filter(
          (s) =>
            s.startAt >= start &&
            s.startAt < end &&
            (!allowedSet || (s.concept && allowedSet.has(String(s.concept)))),
        )
        .map((s) => toTask(p, s)),
    )
    .sort((a, b) => a.startAt - b.startAt);
  const totalMinutes = tasks.reduce((sum, t) => sum + (t.durationMin || 0), 0);
  const completedMinutes = tasks
    .filter((t) => t.status === 'done')
    .reduce((sum, t) => sum + (t.durationMin || 0), 0);
  return { date: start, totalMinutes, completedMinutes, tasks };
}

// Lightweight extension of getDailyPlan for a calendar/week view: same filter, grouped per day.
async function getDailyPlanRange(ownerId, { from, to, subjectId }, requester) {
  const { start } = dayRange(new Date(from));
  const { end } = dayRange(new Date(to));
  const subjectIds = await resolveSubjectConceptIds(subjectId, requester);
  const allowedSet = subjectIds ? new Set(subjectIds.map(String)) : null;
  const plans = await PlanningItem.find({ owner: ownerId, status: 'active', ...await excludeDeletedGoalPlans(ownerId) });
  await syncMissedSessions(plans);
  const byDate = new Map();
  for (const p of plans) {
    for (const s of p.sessions) {
      if (s.startAt < start || s.startAt >= end) continue;
      if (allowedSet && (!s.concept || !allowedSet.has(String(s.concept)))) continue;
      const key = dayRange(s.startAt).start.toISOString();
      if (!byDate.has(key)) byDate.set(key, []);
      byDate.get(key).push(toTask(p, s));
    }
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, tasks]) => ({ date: new Date(date), tasks: tasks.sort((a, b) => a.startAt - b.startAt) }));
}

async function getActive(id, requester) {
  const item = await getOwned(id, requester);
  if (item.status !== 'active') throw ApiError.conflict('Kế hoạch này không còn hoạt động', 'PLAN_NOT_ACTIVE');
  return item;
}

const endAt = (s) => new Date(new Date(s.startAt).getTime() + s.durationMin * 60000);

// UC-PLN-03/05: a session may not overlap another live session of the same plan.
// shortcut: checks one plan only, not the student's other plans; widen when plans can coexist.
function assertNoOverlap(item, candidate, selfId) {
  const clash = item.sessions.some(
    (s) =>
      String(s._id) !== String(selfId) &&
      s.status !== 'cancelled' &&
      new Date(s.startAt) < endAt(candidate) &&
      new Date(candidate.startAt) < endAt(s),
  );
  if (clash) throw ApiError.conflict('Session overlaps another session');
}

async function addSession(id, requester, data) {
  const item = await getActive(id, requester);
  assertNoOverlap(item, data);
  item.sessions.push(data);
  assignMissingSeq(item.sessions);
  item.updatedBy = requester.id;
  await item.save();
  return withStageStatus(item);
}

async function updateSession(id, sessionId, requester, data) {
  const item = await getActive(id, requester);
  const session = item.sessions.find((s) => String(s._id) === sessionId);
  if (!session) throw ApiError.notFound('Session not found');
  const { status, note, ...rest } = data;
  const { bookmarked, ...timing } = rest;
  const reschedules = Object.keys(timing).length > 0;
  if (bookmarked !== undefined) session.bookmarked = bookmarked;
  // UC-PLN-05/06/07: only a scheduled session can be moved, cancelled or completed.
  if ((reschedules || status) && session.status !== 'planned')
    throw ApiError.conflict('Session is not scheduled');
  // Chặng (stage) gate, enforced server-side, not just hidden in the UI: can't complete a session
  // whose previous stage is still unresolved.
  if (status === 'done' && stageStatusMap(item.sessions).get(sessionId) === 'locked') {
    throw ApiError.conflict('Cần hoàn thành buổi học trước đó', 'STAGE_LOCKED');
  }
  // UC-PLN-04: notes are for sessions that are done (or being completed in this same request).
  if (note !== undefined && (status || session.status) !== 'done')
    throw ApiError.conflict('Session is not done');
  // UC-PLN-TPL-03: a session with an attached quiz can't be completed until it's passed.
  if (status === 'done' && (session.questions?.length ?? 0) > 0 && !session.quizPassed) {
    throw ApiError.conflict('Complete the attached quiz before marking this session done');
  }
  if (reschedules)
    assertNoOverlap(
      item,
      { startAt: session.startAt, durationMin: session.durationMin, ...timing },
      sessionId,
    );

  Object.assign(session, data);
  item.updatedBy = requester.id;
  await item.save();
  if (status === 'done') {
    await recordStudyActivity(requester.id);
  }
  return withStageStatus(item);
}

// UC-PLN-TPL-03: grades the session's attached quiz with a simple pass/fail threshold; passing
// unlocks "done" for that session (see updateSession above).
async function submitSessionQuiz(id, sessionId, requester, answers) {
  const item = await getActive(id, requester);
  const session = item.sessions.find((s) => String(s._id) === sessionId);
  if (!session) throw ApiError.notFound('Session not found');
  if (!session.questions?.length) throw ApiError.conflict('This session has no quiz attached');
  if (stageStatusMap(item.sessions).get(sessionId) === 'locked') {
    throw ApiError.conflict('Cần hoàn thành buổi học trước đó', 'STAGE_LOCKED');
  }

  const questions = await QuestionItem.find({ _id: { $in: session.questions } });
  const correctCount = answers.reduce((count, { questionId, selectedOptionIndex }) => {
    const question = questions.find((q) => String(q._id) === questionId);
    return question?.options?.[selectedOptionIndex]?.isCorrect ? count + 1 : count;
  }, 0);
  const totalCount = questions.length;
  const scorePercent = totalCount ? Math.round((correctCount / totalCount) * 100) : 0;
  const passed = scorePercent >= QUIZ_PASS_SCORE;

  if (passed && !session.quizPassed) {
    session.quizPassed = true;
    item.updatedBy = requester.id;
    await item.save();
  }
  if (passed) {
    await recordStudyActivity(requester.id);
  }
  return { scorePercent, passed, correctCount, totalCount };
}

async function removeSession(id, sessionId, requester) {
  const item = await getActive(id, requester);
  if (!item.sessions.some((s) => String(s._id) === sessionId)) throw ApiError.notFound('Session not found');
  item.sessions = item.sessions.filter((s) => String(s._id) !== sessionId);
  item.updatedBy = requester.id;
  await item.save();
}

async function remove(id, requester) {
  const item = await getOwned(id, requester);
  if (item.status === 'active') {
    throw ApiError.conflict('Kế hoạch đang hoạt động, không được phép xóa', 'PLAN_IN_USE');
  }
  await item.softDelete();
}

// A goal may only attach the owner's own documents — never another student's.
async function assertOwnedDocuments(ownerId, documentIds) {
  if (!documentIds || documentIds.length === 0) return;
  const count = await StudentDocumentItem.countDocuments({
    _id: { $in: documentIds },
    owner: ownerId,
    status: 'active',
  });
  if (count !== documentIds.length) {
    throw ApiError.badRequest('Một hoặc nhiều tài liệu không hợp lệ', 'INVALID_DOCUMENT_IDS');
  }
}

// Step 3 "Kho chung": shared AssetItem docs are admin-owned, not owner-scoped — just confirm each
// one is a real, still-active asset.
async function assertActiveAssets(assetIds) {
  if (!assetIds || assetIds.length === 0) return;
  const count = await AssetItem.countDocuments({ _id: { $in: assetIds }, status: 'active' });
  if (count !== assetIds.length) {
    throw ApiError.badRequest('Một hoặc nhiều tài liệu dùng chung không hợp lệ', 'INVALID_ASSET_IDS');
  }
}

// Phase C step 2: once startDate+deadline are known, studyDays is always RE-DERIVED from them
// (ignoring any raw studyDays sent by the client) so it can never drift from the actual date range.
// Goals with no startDate (legacy, or other callers) keep behaving as before — studyDays as-sent.
function applyDerivedStudyDays(target) {
  if (target.startDate && target.deadline) {
    const derived = PlanningGoal.deriveStudyDays(target.startDate, target.deadline, target.restDays ?? []);
    if (derived != null) target.studyDays = derived;
  }
  return target;
}

// A goal's date range, used only for the overlap check below. Goals created before `startDate`
// existed derive a reasonable start from `deadline - studyDays` (calendar days).
function goalDateRange(goal) {
  if (!goal || !goal.deadline) return null;
  const end = PlanningGoal.dateOnly(goal.deadline);
  if (goal.startDate) return { start: PlanningGoal.dateOnly(goal.startDate), end };
  if (goal.studyDays) {
    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - (goal.studyDays - 1));
    return { start, end };
  }
  return null;
}

function overlapDaysOf(rangeA, rangeB) {
  const start = rangeA.start > rangeB.start ? rangeA.start : rangeB.start;
  const end = rangeA.end < rangeB.end ? rangeA.end : rangeB.end;
  return Math.max(Math.round((end - start) / 86400000) + 1, 0);
}

// Phase C step 2 "overlap warning": does this (draft) goal's proposed date range + minutesPerDay
// clash with any of the student's OTHER active goals? Returns null when there's nothing to warn
// about, otherwise { subjects, totalMinutesPerDay, overlapDays } for the draft-save response.
// shortcut: when more than one other goal overlaps, `overlapDays` is the widest single overlapping
// range, not the exact union of days across all of them — upgrade if goals routinely stack 3+ deep.
async function checkGoalOverlap(ownerId, candidate, excludeId) {
  const candidateRange = goalDateRange(candidate);
  if (!candidateRange || !candidate.minutesPerDay) return null;

  const others =
    (await PlanningGoal.find({
      owner: ownerId,
      status: 'active',
      ...(excludeId ? { _id: { $ne: excludeId } } : {}),
    }).populate('concept', 'name')) ?? [];

  const hits = [];
  for (const other of others) {
    const otherRange = goalDateRange(other);
    if (!otherRange || !other.minutesPerDay) continue;
    const overlapDays = overlapDaysOf(candidateRange, otherRange);
    if (overlapDays > 0) {
      const subject = other.concept && typeof other.concept === 'object' ? other.concept.name : other.title;
      hits.push({ subject, minutesPerDay: other.minutesPerDay, overlapDays });
    }
  }
  if (hits.length === 0) return null;

  return {
    subjects: hits.map((h) => h.subject),
    totalMinutesPerDay: candidate.minutesPerDay + hits.reduce((sum, h) => sum + h.minutesPerDay, 0),
    overlapDays: Math.max(...hits.map((h) => h.overlapDays)),
  };
}

// WP-06 (đặc tả v2.2 §2.1): `concept` (cũ) và `subjectId`+`scopeKnowledgeIds[]` (mới) đồng bộ
// 2 chiều ngay tại service layer — mọi nơi khác trong codebase vẫn đọc `goal.concept` y nguyên,
// không cần sửa theo (ai-assist.generateStudyPlan, adaptive, plan-template.apply...).
function syncGoalScopeFields(target) {
  if (!target.subjectId && target.concept) target.subjectId = target.concept;
  if (!target.concept && target.subjectId) target.concept = target.subjectId;
  if ((!target.scopeKnowledgeIds || target.scopeKnowledgeIds.length === 0) && target.subjectId) {
    target.scopeKnowledgeIds = [target.subjectId];
  }
  // shortcut: wizard FE chưa có ô chọn examType (việc thêm UI để riêng) — mặc định 'other' thay vì
  // bắt buộc, để không chặn luồng tạo/kích hoạt mục tiêu hiện có. Nâng lên bắt buộc thật khi FE
  // có ô chọn loại kỳ thi.
  if (!target.examType) target.examType = 'other';
  return target;
}

// SUBJ-03: a draft saved/activated on an archived/inactive subject would leave the student
// studying toward a môn học no longer offered.
async function assertActiveConcept(conceptId) {
  if (!conceptId) return;
  const Concept = require('../knowledge/knowledge.model');
  const concept = await Concept.findById(conceptId).select('status');
  if (concept && concept.status === 'active') return;
  const custom = await StudentSubjectItem.findOne({ _id: conceptId, deletedAt: null }).select('status');
  if (custom && custom.status !== 'archived') return;
  throw ApiError.badRequest('Môn học này không còn hoạt động', 'CONCEPT_NOT_ACTIVE');
}

const EXAM_TYPE_LABELS = { midterm: 'giữa kỳ', final: 'cuối kỳ', retake: 'thi lại', other: 'ôn thi' };

// BR-N09: tên mục tiêu tự sinh; không đụng vào khi sinh viên đã sửa tay (`nameIsCustom`).
async function applyGoalName(goal) {
  if (goal.nameIsCustom) return goal;
  const subjectId = goal.subjectId || goal.concept;
  let subjectName = 'môn học';
  if (subjectId) {
    const subject = await Concept.findById(subjectId).select('name').lean();
    if (subject) subjectName = subject.name;
  }
  const examLabel = goal.examName || EXAM_TYPE_LABELS[goal.examType] || EXAM_TYPE_LABELS.other;
  const score = goal.targetScore != null ? goal.targetScore : '?';
  goal.name = `Chinh phục ${score} điểm ${subjectName} — ${examLabel}`;
  return goal;
}

// SUBJ-04: renaming a Concept (knowledge.service.update) must re-run applyGoalName for every
// goal still using the auto-generated name, or those goals keep showing the subject's old name.
async function refreshAutoNamesForConcept(conceptId) {
  if (!/^[a-f\d]{24}$/i.test(String(conceptId ?? ''))) return;
  const goals = await PlanningGoal.find({
    nameIsCustom: false,
    $or: [{ concept: conceptId }, { subjectId: conceptId }],
  });
  await Promise.all(
    goals.map(async (goal) => {
      await applyGoalName(goal);
      await goal.save();
    }),
  );
}

async function createGoal(ownerId, data) {
  await assertOwnedDocuments(ownerId, data.documentIds);
  await assertActiveAssets(data.assetIds);
  const doc = syncGoalScopeFields(applyDerivedStudyDays({ ...data }));
  await applyGoalName(doc);
  return PlanningGoal.create({
    owner: ownerId,
    createdBy: ownerId,
    activatedAt: new Date(),
    ...doc,
  });
}

// Self-declared subjects ("môn cá nhân", ST-01) have no catalog Concept — `goal.concept` is then a
// StudentSubjectItem id. Mongoose's `.populate('concept', 'name')` silently resolves that to `null`
// instead of erroring (the ref just doesn't match any Concept), and any client reading
// `goal.concept.name` crashes on it (FE's `conceptName()` in Planner.tsx). Populate manually so a
// custom subject's name (customTitle) comes through in the same `{ _id, name }` shape as a real one.
async function populateGoalConceptNames(goals) {
  const list = Array.isArray(goals) ? goals : [goals];
  const present = list.filter(Boolean);
  const ids = [...new Set(present.map((g) => String(g.concept)))];
  if (!ids.length) return goals;
  const [concepts, customSubjects] = await Promise.all([
    Concept.find({ _id: { $in: ids } }, 'name').lean(),
    StudentSubjectItem.find({ _id: { $in: ids } }, 'customTitle').lean(),
  ]);
  const nameById = new Map();
  concepts.forEach((c) => nameById.set(String(c._id), c.name));
  customSubjects.forEach((s) => nameById.set(String(s._id), s.customTitle));
  present.forEach((g) => {
    const id = String(g.concept);
    g.concept = { _id: g.concept, name: nameById.get(id) ?? null };
  });
  return goals;
}

async function listGoals(ownerId, query, requester) {
  const { page, limit, skip } = parsePagination(query);
  const subjectIds = await resolveSubjectConceptIds(query.subjectId, requester);
  const filter = {
    owner: ownerId,
    ...(query.status ? { status: query.status } : {}),
  };
  if (query.concept && subjectIds) {
    filter.concept = subjectIds.some((id) => String(id) === String(query.concept)) ? query.concept : null;
  } else if (query.concept) {
    filter.concept = query.concept;
  } else if (subjectIds) {
    filter.concept = { $in: subjectIds };
  }
  const [items, total] = await Promise.all([
    PlanningGoal.find(filter).sort({ deadline: 1 }).skip(skip).limit(limit).lean(),
    PlanningGoal.countDocuments(filter),
  ]);
  await populateGoalConceptNames(items);
  return { items, meta: buildMeta(page, limit, total) };
}

async function getOwnedGoal(id, requester) {
  const goal = await PlanningGoal.findById(id);
  if (!goal) throw ApiError.notFound('Goal not found');
  if (String(goal.owner) !== String(requester.id)) throw ApiError.forbidden('Not the owner of this goal');
  return goal;
}

async function updateGoal(id, requester, data) {
  const goal = await getOwnedGoal(id, requester);
  await assertOwnedDocuments(requester.id, data.documentIds);
  await assertActiveAssets(data.assetIds);
  Object.assign(goal, data, { updatedBy: requester.id });
  if (data.name !== undefined) goal.nameIsCustom = true;
  applyDerivedStudyDays(goal);
  syncGoalScopeFields(goal);
  await applyGoalName(goal);
  await goal.save();
  return goal;
}

async function removeGoal(id, requester) {
  const goal = await getOwnedGoal(id, requester);
  if (goal.status === 'active') {
    throw ApiError.conflict('Mục tiêu đang hoạt động, không được phép xóa. Hãy đóng hoặc lưu trữ mục tiêu', 'GOAL_IN_USE');
  }
  // Goals saved on the old 0–100 scale still need to be deletable.
  // Validate only the deletion marker, not the unchanged goal fields.
  const result = await PlanningGoal.updateOne(
    { _id: id, owner: requester.id, deletedAt: null },
    { $set: { deletedAt: new Date() } },
    { runValidators: true },
  );
  if (result.matchedCount === 0) throw ApiError.notFound('Goal not found');
  await PlanningItem.updateMany(
    { owner: requester.id, goal: id, deletedAt: null },
    { $set: { deletedAt: new Date() } },
  );
}

// B2: one open draft per owner at a time, matching the single-banner wireframe. Upserts in place
// across wizard steps instead of creating a new draft document each step.
// Phase C step 2: also returns `overlapWarning` (see checkGoalOverlap) when the draft's proposed
// dates/minutesPerDay clash with another active goal — simplest place to surface it, no extra endpoint.
async function saveDraftGoal(ownerId, data) {
  await assertOwnedDocuments(ownerId, data.documentIds);
  await assertActiveAssets(data.assetIds);
  const draft = await PlanningGoal.findOne({ owner: ownerId, status: 'draft' });
  let saved;
  if (draft) {
    Object.assign(draft, data, { updatedBy: ownerId });
    applyDerivedStudyDays(draft);
    syncGoalScopeFields(draft);
    await assertActiveConcept(draft.concept);
    await applyGoalName(draft);
    await draft.save();
    saved = draft;
  } else {
    const doc = syncGoalScopeFields(applyDerivedStudyDays({ ...data }));
    await assertActiveConcept(doc.concept);
    await applyGoalName(doc);
    saved = await PlanningGoal.create({
      owner: ownerId,
      createdBy: ownerId,
      status: 'draft',
      ...doc,
    });
  }
  const overlapWarning = await checkGoalOverlap(ownerId, saved, saved._id);
  const result = saved.toObject ? saved.toObject() : saved;
  return overlapWarning ? { ...result, overlapWarning } : result;
}

async function getOpenDraft(ownerId) {
  const draft = await PlanningGoal.findOne({ owner: ownerId, status: 'draft' }).lean();
  if (!draft) return draft;
  await populateGoalConceptNames(draft);
  return draft;
}

const ACTIVATE_REQUIRED_FIELDS = ['concept', 'title', 'deadline', 'targetScore', 'studyDays', 'minutesPerDay'];

async function activateDraftGoal(ownerId, goalId, finalData) {
  const goal = await getOwnedGoal(goalId, { id: ownerId });
  if (goal.status !== 'draft') throw ApiError.badRequest('Mục tiêu này không ở trạng thái nháp', 'GOAL_NOT_DRAFT');
  await assertOwnedDocuments(ownerId, finalData.documentIds);
  await assertActiveAssets(finalData.assetIds);
  Object.assign(goal, finalData, { updatedBy: ownerId });
  applyDerivedStudyDays(goal);
  syncGoalScopeFields(goal);
  await assertActiveConcept(goal.concept);
  await applyGoalName(goal);
  const missing = ACTIVATE_REQUIRED_FIELDS.filter((f) => goal[f] === undefined || goal[f] === null || goal[f] === '');
  if (missing.length > 0) {
    throw ApiError.badRequest(`Thiếu thông tin bắt buộc: ${missing.join(', ')}`, 'GOAL_INCOMPLETE');
  }
  goal.status = 'active';
  goal.activatedAt = new Date();
  goal.wizardStep = null;
  await goal.save();
  return goal;
}

// v2.1 §14.5.6: Tạm dừng · Tiếp tục · Đóng · Lưu trữ mục tiêu ôn thi
// A goal's plans follow its lifecycle: pause/close/archive freeze them, resume re-opens them.
const setGoalPlansStatus = (goal, requester, from, to) =>
  PlanningItem.updateMany(
    { owner: requester.id, goal: goal._id, status: from },
    { status: to, updatedBy: requester.id },
  );
async function pauseGoal(id, requester, { reason } = {}) {
  const goal = await getOwnedGoal(id, requester);
  if (goal.status !== 'active') {
    throw ApiError.conflict('Chỉ tạm dừng được mục tiêu đang hoạt động', 'GOAL_NOT_ACTIVE');
  }
  goal.status = 'paused';
  goal.pausedAt = new Date();
  goal.pauseReason = reason ?? null;
  goal.updatedBy = requester.id;
  await goal.save();
  // Pause linked active plans so rest days while paused do not mark sessions as missed.
  await setGoalPlansStatus(goal, requester, 'active', 'paused');
  return goal;
}

async function resumeGoal(id, requester) {
  const goal = await getOwnedGoal(id, requester);
  if (goal.status !== 'paused') {
    throw ApiError.conflict('Chỉ tiếp tục được mục tiêu đang tạm dừng', 'GOAL_NOT_PAUSED');
  }
  goal.status = 'active';
  goal.updatedBy = requester.id;
  await goal.save();
  await setGoalPlansStatus(goal, requester, 'paused', 'active');
  const { start: todayStart } = dayRange(new Date());
  const linkedPlans = await PlanningItem.find({ owner: requester.id, goal: goal._id, status: 'active' });
  const missedCount = linkedPlans.reduce(
    (sum, p) =>
      sum +
      (p.sessions ?? []).filter(
        (s) => s.status === 'missed' || (s.status === 'planned' && new Date(s.startAt) < todayStart),
      ).length,
    0,
  );
  const plain = goal.toObject ? goal.toObject() : { ...goal };
  return { ...plain, replanSuggested: missedCount > 0, missedCount };
}

// WP-13 (BR-N10.4): "bản tổng kết" — điểm thực tế so với targetScore + chủ đề yếu, tái dùng
// mastery.getProgressAnalysis() (đã có sẵn 'weak' sort theo điểm thấp nhất) thay vì viết lại.
async function buildGoalSummary(goal) {
  const masteryService = require('../mastery/mastery.service');
  const analysis = await masteryService
    .getProgressAnalysis(goal.owner, { subjectId: goal.subjectId || goal.concept }, { id: goal.owner })
    .catch(() => null);
  return {
    averageScore: analysis?.averageScore ?? null,
    weakConcepts: (analysis?.weak ?? []).map((w) => ({
      conceptId: w.concept._id,
      name: w.concept.name,
      score: w.score,
    })),
    generatedAt: new Date(),
  };
}

// WP-13 (BR-N10.4): dùng bởi job nền (`goal-expiry.job.js`) — mục tiêu qua `deadline` mà chưa
// `completed` tự chuyển `expired`, Plan liên quan cũng `expired` (ngừng nhắc buổi học), có tổng kết.
async function autoExpireGoal(goal) {
  goal.status = 'expired';
  goal.closedAt = new Date();
  goal.summary = await buildGoalSummary(goal);
  await goal.save();
  await PlanningItem.updateMany(
    { owner: goal.owner, goal: goal._id, status: { $in: ['active', 'paused'] } },
    { status: 'expired' },
  );
}

async function closeGoal(id, requester, { examResultScore, closingNote } = {}) {
  const goal = await getOwnedGoal(id, requester);
  if (!['active', 'paused', 'expired'].includes(goal.status)) {
    throw ApiError.conflict('Chỉ đóng được mục tiêu đang hoạt động, tạm dừng hoặc đã hết hạn', 'GOAL_CANNOT_CLOSE');
  }
  goal.status = 'completed';
  goal.closedAt = new Date();
  if (examResultScore !== undefined) goal.examResultScore = examResultScore;
  if (closingNote !== undefined) goal.closingNote = closingNote;
  goal.summary = await buildGoalSummary(goal);
  goal.updatedBy = requester.id;
  // Legacy target scores are unrelated to recording the result and closing the goal.
  await goal.save({ validateModifiedOnly: true });
  await setGoalPlansStatus(goal, requester, 'active', 'paused');
  return goal;
}

async function archiveGoal(id, requester) {
  const goal = await getOwnedGoal(id, requester);
  goal.status = 'archived';
  goal.closedAt = goal.closedAt ?? new Date();
  goal.updatedBy = requester.id;
  await goal.save();
  await setGoalPlansStatus(goal, requester, 'active', 'paused');
  return goal;
}

module.exports = {
  syncMissedSessions,
  create,
  computeCoverage,
  listForOwner,
  listSessions,
  getDailyPlan,
  getDailyPlanRange,
  getOwned,
  getOwnedForResponse,
  confirm,
  reject,
  addSession,
  updateSession,
  submitSessionQuiz,
  removeSession,
  remove,
  createGoal,
  listGoals,
  getOwnedGoal,
  updateGoal,
  removeGoal,
  saveDraftGoal,
  getOpenDraft,
  activateDraftGoal,
  pauseGoal,
  resumeGoal,
  closeGoal,
  autoExpireGoal,
  buildGoalSummary,
  archiveGoal,
  checkGoalOverlap,
  refreshAutoNamesForConcept,
};
