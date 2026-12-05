const ApiError = require('../../utils/ApiError');
const { parsePagination, buildMeta } = require('../../utils/pagination');
const MasteryItem = require('./mastery.model');
const businessRuleService = require('../business-rule/business-rule.service');
const { resolveSubjectConceptIds } = require('../../shared/subjectFilter');

// BR-38: Mastery = Σ(w×s)/Σw over evidence; w = w_loại_bài × w_mức_AI × w_thời_gian.
const TYPE_WEIGHT = {
  placement: 0.5,
  practice: 0.7,
  chapter_test: 1.0,
  mock_exam: 1.0,
  independent_check: 1.2,
};
// C1: aiLevel chỉ còn 0/1/2 (thời điểm dùng AI so với lúc nộp bài).
const AI_LEVEL_WEIGHT = [1.0, 0.9, 0.7];
const TIME_DECAY_HALF_LIFE_DAYS = 30;

// WP-07 (đặc tả v2.2 BR-N07.3, trước đây là "shortcut: chưa có module ghi aiLevel" — đã sai từ khi
// `ai-help.service.js: recordHelp()` bắt đầu ghi `AssessmentItem.aiHelpLevel` và
// `assessment.service.js` truyền `aiLevel: attempt.aiHelpLevel` vào mastery ở cả initial_grading và
// regrade). Evidence không có aiLevel (import cũ, placement...) vẫn mặc định 0 = "không dùng AI".
function evidenceWeight({ evidenceType, aiLevel, at }) {
  const typeWeight = TYPE_WEIGHT[evidenceType] ?? TYPE_WEIGHT.practice;
  const aiWeight = AI_LEVEL_WEIGHT[aiLevel ?? 0] ?? AI_LEVEL_WEIGHT[0];
  const days = (Date.now() - new Date(at).getTime()) / (1000 * 60 * 60 * 24);
  const timeWeight = 0.5 ** (Math.max(days, 0) / TIME_DECAY_HALF_LIFE_DAYS);
  return typeWeight * aiWeight * timeWeight;
}

// BR-38: weighted average over the score evidence only — 'content_completed' entries carry no
// "tỷ lệ đúng" and are excluded.
function scoreEvidence(history) {
  return history.filter((h) => h.reason !== 'content_completed');
}

function computeWeightedScore(history) {
  const evidence = scoreEvidence(history);
  if (evidence.length === 0) return 0;
  let weightedSum = 0;
  let weightTotal = 0;
  for (const h of evidence) {
    const w = evidenceWeight(h);
    weightedSum += w * h.score;
    weightTotal += w;
  }
  return weightTotal === 0 ? 0 : Math.round(weightedSum / weightTotal);
}

// Pure fallback used when no thresholds have been configured yet (BRL-10) or by callers (e.g. unit
// tests) that don't want to hit the DB.
function deriveLevel(score, thresholds) {
  const t = thresholds ?? businessRuleService.DEFAULT_THRESHOLDS;
  if (score >= t['mastery.mastered']) return 'mastered';
  if (score >= t['mastery.proficient']) return 'proficient';
  if (score >= t['mastery.developing']) return 'developing';
  return 'novice';
}

// BR-38: "không cập nhật [Mastery] từ một lần làm bài đơn lẻ" — the exact count is left to the
// project team to decide (BRD §1.5), so score/attempts still accumulate from attempt 1, but the
// derived level stays 'novice' (not yet a confident reading) until this many attempts exist.
const MIN_ATTEMPTS_FOR_LEVEL = 3;

function levelFor(score, attemptsCount, thresholds) {
  return attemptsCount < MIN_ATTEMPTS_FOR_LEVEL ? 'novice' : deriveLevel(score, thresholds);
}

const DECAY_DAYS = 14;
const DECAY_SCORE_FLOOR = 60;

// BR-39/C2: transition Learning State for the attempt that was just graded. `evidenceCount` is the
// proxy for "ít nhất 2 bằng chứng" — only history entries with aiHelpLevel ≤ 1 (không dùng AI, hoặc
// chỉ xem giải thích sau khi nộp) count as real evidence of independent understanding; entries at
// level 2 (gợi ý/đáp án trước khi nộp) are excluded by the caller before this is reached.
function nextLearningStateForAttempt(currentState, { score, evidenceCount, independentCheck, aiLevel = 0 }) {
  let state = currentState === 'DECAY_RISK' ? 'PRACTICING' : currentState; // "ôn lại" thoát DECAY_RISK
  if (state === 'LEARNING') state = 'PRACTICING'; // làm bài luyện tập đầu tiên
  if (state === 'PRACTICING' && score >= 70 && evidenceCount >= 2 && aiLevel <= 1) state = 'UNDERSTOOD';
  if (independentCheck && state === 'UNDERSTOOD' && score >= 80) state = 'APPLIED';
  return state;
}

// C2: count only evidence entries (score-bearing, not 'content_completed') whose aiHelpLevel is ≤ 1 —
// an attempt that got a suggestion/answer before submitting (level 2) is not proof of independent
// understanding and must not count toward "ít nhất 2 bằng chứng".
function countIndependentEvidence(history) {
  return scoreEvidence(history).filter((h) => (h.aiLevel ?? 0) <= 1).length;
}

// Trạng thái hiển thị: không mutate DB từ đường đọc, chỉ tính "đang có nguy cơ DECAY_RISK ngay lúc
// này" dựa trên lastAttemptAt/score, để UI phản ánh đúng mà không cần job nền.
// `decayDays` defaults to the hardcoded constant above for existing callers; risk.service passes
// the Admin-configured BR-17-RETENTION-RISK value instead (B14) so the same decay rule drives both
// the Learning-State display and the N9 "sắp đứt chuỗi học" warning from one real threshold.
function computeDisplayState(item, decayDays = DECAY_DAYS) {
  const isEligibleForDecay = ['PRACTICING', 'UNDERSTOOD', 'APPLIED'].includes(item.learningState);
  if (!isEligibleForDecay) return item.learningState;
  const daysSinceLastAttempt = item.lastAttemptAt
    ? (Date.now() - new Date(item.lastAttemptAt).getTime()) / (1000 * 60 * 60 * 24)
    : Infinity;
  if (daysSinceLastAttempt > decayDays || item.score < DECAY_SCORE_FLOOR) return 'DECAY_RISK';
  return item.learningState;
}

async function listForOwner(ownerId, query, requester) {
  const { page, limit, skip } = parsePagination(query);
  const subjectIds = await resolveSubjectConceptIds(query.subjectId, requester);
  const filter = { owner: ownerId };
  if (query.concept && subjectIds) {
    filter.concept = subjectIds.some((id) => String(id) === String(query.concept)) ? query.concept : null;
  } else if (query.concept) {
    filter.concept = query.concept;
  } else if (subjectIds) {
    filter.concept = { $in: subjectIds };
  }
  const [items, total] = await Promise.all([
    MasteryItem.find(filter).sort({ updatedAt: -1 }).skip(skip).limit(limit).populate('concept', 'name'),
    MasteryItem.countDocuments(filter),
  ]);
  return { items, meta: buildMeta(page, limit, total) };
}

// UC-MST-04: summarize assessed concepts without pagination so the result reflects the whole subject.
async function getProgressAnalysis(ownerId, { subjectId } = {}, requester) {
  const subjectIds = await resolveSubjectConceptIds(subjectId, requester);
  const filter = { owner: ownerId, attemptsCount: { $gt: 0 } };
  if (subjectIds) filter.concept = { $in: subjectIds };
  const [items, thresholds] = await Promise.all([
    MasteryItem.find(filter).populate('concept', 'name'),
    businessRuleService.getThresholds(),
  ]);
  const concepts = items.filter((item) => item.concept).map((item) => {
    const evidence = item.history.filter((entry) => entry.reason !== 'content_completed');
    const firstScore = evidence.length ? evidence[0].score : item.score;
    return {
      concept: { _id: item.concept._id, name: item.concept.name },
      score: item.score,
      level: item.level,
      attemptsCount: item.attemptsCount,
      change: item.score - firstScore,
    };
  });
  const strong = concepts.filter((item) => item.attemptsCount >= MIN_ATTEMPTS_FOR_LEVEL &&
    item.score >= thresholds['mastery.proficient']);
  const weak = concepts.filter((item) => item.score < thresholds['mastery.proficient'] ||
    item.attemptsCount < MIN_ATTEMPTS_FOR_LEVEL);
  const averageScore = concepts.length
    ? Math.round(concepts.reduce((sum, item) => sum + item.score, 0) / concepts.length)
    : 0;
  return {
    assessedCount: concepts.length,
    averageScore,
    strongCount: strong.length,
    weakCount: weak.length,
    strong: strong.sort((a, b) => b.score - a.score).slice(0, 5),
    weak: weak.sort((a, b) => a.score - b.score).slice(0, 5),
  };
}

async function getOwned(id, requester) {
  const item = await MasteryItem.findById(id).populate('concept', 'name');
  if (!item) throw ApiError.notFound('Mastery record not found');
  if (String(item.owner) !== String(requester.id)) throw ApiError.forbidden('Not the owner of this record');
  return item;
}

// Internal lookup for other modules (e.g. ai-assist personalization) — no ownership error, just null.
async function findRaw(ownerId, conceptId) {
  return MasteryItem.findOne({ owner: ownerId, concept: conceptId });
}

async function writeMastery(load, write) {
  let item = await load();
  for (;;) {
    // Imported records may predate Mongoose's version field. Initialize it before the first edit.
    if (item && item.__v == null) {
      await MasteryItem.updateOne(
        { _id: item._id, __v: null, deletedAt: null },
        { $set: { __v: 0 } },
        { timestamps: false },
      );
      item = await load();
      continue;
    }

    try {
      return await write(item);
    } catch (error) {
      const insertConflict = !item && error.code === 11000 &&
        error.keyPattern?.owner === 1 && error.keyPattern?.concept === 1;
      if (!insertConflict && error.name !== 'VersionError') throw error;
      // Replay the write against the latest history so scores and counters include every attempt.
      item = await load();
      if (!item) throw error;
    }
  }
}

// Called by assessment.service right after an attempt is graded (initial_grading) or a question
// changes and affected attempts are regraded (regrade). Always appends to history (UC-AP-MST-04).
// `evidenceType` is the assessment kind (BR-38 w_loại_bài); `aiLevel` the AI-help level 0-4 for
// this attempt (defaults to 0 — see evidenceWeight).
async function upsertForAttempt(
  ownerId,
  conceptId,
  attemptScorePercent,
  reason = 'initial_grading',
  { independentCheck = false, evidenceType = 'practice', aiLevel = 0 } = {},
) {
  const thresholds = await businessRuleService.getThresholds();
  const isCorrectAttempt = attemptScorePercent >= 50;
  const newEntry = { score: attemptScorePercent, reason, evidenceType, aiLevel, at: new Date() };

  return writeMastery(() => findRaw(ownerId, conceptId), async (item) => {
    if (!item) {
      const score = computeWeightedScore([newEntry]);
      const level = levelFor(score, 1, thresholds);
      return MasteryItem.create({
        owner: ownerId,
        concept: conceptId,
        score,
        level,
        learningState: nextLearningStateForAttempt('LEARNING', {
          score,
          evidenceCount: countIndependentEvidence([newEntry]),
          independentCheck,
          aiLevel,
        }),
        attemptsCount: 1,
        correctCount: Number(isCorrectAttempt),
        lastAttemptAt: new Date(),
        createdBy: ownerId,
        history: [{ ...newEntry, level }],
      });
    }

    item.history.push({ ...newEntry, level: item.level });
    item.score = computeWeightedScore(item.history);
    item.attemptsCount += 1;
    item.level = levelFor(item.score, item.attemptsCount, thresholds);
    item.learningState = nextLearningStateForAttempt(item.learningState, {
      score: item.score,
      evidenceCount: countIndependentEvidence(item.history),
      independentCheck,
      aiLevel,
    });
    item.correctCount += isCorrectAttempt ? 1 : 0;
    item.lastAttemptAt = new Date();
    item.updatedBy = ownerId;
    item.history[item.history.length - 1].level = item.level;
    await item.save();
    return item;
  });
}

// BR-39: NOT_SEEN→LEARNING khi sinh viên mở nội dung lần đầu. Idempotent - không hạ cấp trạng thái
// đã tiến xa hơn (PRACTICING trở lên) nếu gọi lại.
async function openContent(ownerId, conceptId) {
  return writeMastery(() => findRaw(ownerId, conceptId), (item) => item ?? MasteryItem.create({
    owner: ownerId,
    concept: conceptId,
    score: 0,
    level: 'novice',
    learningState: 'LEARNING',
    createdBy: ownerId,
  }));
}

// UC-AP-MST-02: seeds Learning State/Mastery right after a placement test, one entry per concept
// the placement test covered.
async function initializeFromPlacement(ownerId, conceptScores) {
  const thresholds = await businessRuleService.getThresholds();
  const created = [];
  for (const { concept, scorePercent } of conceptScores) {
    // eslint-disable-next-line no-await-in-loop
    const item = await writeMastery(() => findRaw(ownerId, concept), (existing) => {
      if (existing) return null;
      const now = new Date();
      const evidence = { score: scorePercent, reason: 'placement_init', evidenceType: 'placement', aiLevel: 0, at: now };
      const score = computeWeightedScore([evidence]);
      const level = deriveLevel(score, thresholds);
      const passed = scorePercent >= 50;
      return MasteryItem.create({
        owner: ownerId,
        concept,
        score,
        level,
        learningState: passed ? 'PRACTICING' : 'LEARNING',
        attemptsCount: 1,
        correctCount: Number(passed),
        lastAttemptAt: now,
        createdBy: ownerId,
        history: [{ ...evidence, level }],
      });
    });
    if (item) created.push(item);
  }
  return created;
}

// UC-MST-05
async function getTrend(id, requester, { from, to } = {}) {
  const item = await getOwned(id, requester);
  const fromDate = from ? new Date(from) : null;
  const toDate = to ? new Date(to) : null;
  const points = item.history.filter((h) => (!fromDate || h.at >= fromDate) && (!toDate || h.at <= toDate));
  return { concept: item.concept, points };
}

// UC-MST-06
async function setGoal(id, requester, goalScore) {
  return writeMastery(() => getOwned(id, requester), async (item) => {
    item.goalScore = goalScore;
    item.updatedBy = requester.id;
    await item.save();
    return item;
  });
}

// UC-MST-07: find-or-create so completing content doesn't require an assessment attempt first.
async function markContentComplete(ownerId, conceptId, contentRef) {
  const thresholds = await businessRuleService.getThresholds();
  return writeMastery(() => findRaw(ownerId, conceptId), async (existing) => {
    const item = existing ?? new MasteryItem({
      owner: ownerId,
      concept: conceptId,
      score: 0,
      level: deriveLevel(0, thresholds),
      createdBy: ownerId,
    });
    item.completedContent.push({ contentRef });
    item.history.push({ score: item.score, level: item.level, reason: 'content_completed' });
    item.updatedBy = ownerId;
    await item.save();
    return item;
  });
}

// UC-MST-08
async function exportReport(ownerId, { concept, from, to } = {}) {
  const filter = { owner: ownerId, ...(concept ? { concept } : {}) };
  const items = await MasteryItem.find(filter).populate('concept', 'name');
  const fromDate = from ? new Date(from) : null;
  const toDate = to ? new Date(to) : null;
  return items.map((item) => ({
    concept: item.concept,
    score: item.score,
    level: item.level,
    learningState: computeDisplayState(item),
    attemptsCount: item.attemptsCount,
    goalScore: item.goalScore,
    history: item.history.filter((h) => (!fromDate || h.at >= fromDate) && (!toDate || h.at <= toDate)),
  }));
}

module.exports = {
  listForOwner,
  getProgressAnalysis,
  getOwned,
  findRaw,
  upsertForAttempt,
  openContent,
  initializeFromPlacement,
  getTrend,
  setGoal,
  markContentComplete,
  exportReport,
  deriveLevel,
  computeDisplayState,
  nextLearningStateForAttempt,
  computeWeightedScore,
};
