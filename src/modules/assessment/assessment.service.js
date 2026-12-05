const ApiError = require('../../utils/ApiError');
const { parsePagination, buildMeta } = require('../../utils/pagination');
const AssessmentItem = require('./assessment.model');
const AssessmentConfigItem = require('../assessment-config/assessment-config.model');
const QuestionItem = require('../question-bank/question-bank.model');
const masteryService = require('../mastery/mastery.service');
const wrongItemService = require('../wrong-item/wrong-item.service');
const aiAssistService = require('../ai-assist/ai-assist.service');
const knowledgeService = require('../knowledge/knowledge.service');
const { resolveSubjectConceptIds } = require('../../shared/subjectFilter');
const businessRuleService = require('../business-rule/business-rule.service');
const { recordStudyActivity } = require('../account/account.study-activity.service');

async function start(ownerId, assessmentConfigId) {
  const config = await AssessmentConfigItem.findOne({ _id: assessmentConfigId, status: 'active' });
  if (!config) throw ApiError.notFound('Assessment config not found');

  if (config.retryPolicy?.maxAttempts > 0) {
    const attemptCount = await AssessmentItem.countDocuments({
      owner: ownerId,
      assessmentConfig: config._id,
    });
    if (attemptCount >= config.retryPolicy.maxAttempts) {
      throw ApiError.conflict('Maximum attempts reached for this assessment', 'MAX_ATTEMPTS_REACHED');
    }
  }

  return AssessmentItem.create({
    owner: ownerId,
    createdBy: ownerId,
    assessmentConfig: config._id,
    concept: config.concept,
  });
}

async function listForOwner(ownerId, query, requester) {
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
    AssessmentItem.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
    AssessmentItem.countDocuments(filter),
  ]);
  return { items, meta: buildMeta(page, limit, total) };
}

// Personal data: ownership is always enforced, with no admin override (BR-02/BR-35).
async function getOwnedRaw(id, requesterId) {
  const item = await AssessmentItem.findById(id);
  if (!item) throw ApiError.notFound('Assessment not found');
  if (String(item.owner) !== String(requesterId))
    throw ApiError.forbidden('Not the owner of this assessment');
  return item;
}

// UC-ASM-03: enriches a submitted attempt's answers with the question text and, per the config's
// showAnswersPolicy, the correct answer — not shown for in-progress attempts or policy 'never'.
async function getOwned(id, requester) {
  const item = await getOwnedRaw(id, requester.id);
  if (item.status !== 'submitted') return item;

  const config = await AssessmentConfigItem.findById(item.assessmentConfig);
  const revealAnswers = (config?.showAnswersPolicy ?? 'after_submit') === 'after_submit';
  // .populate('concept', 'name') so S12's "Theo chủ đề" breakdown can group each answer by its
  // question's own (leaf) concept, not just the attempt's single top-level concept.
  const questions = await QuestionItem.find({ _id: item.answers.map((a) => a.question) }).populate(
    'concept',
    'name',
  );
  const questionById = new Map(questions.map((q) => [String(q._id), q]));

  const plain = item.toObject();
  plain.answers = plain.answers.map((a) => {
    const q = questionById.get(String(a.question));
    return {
      ...a,
      questionText: q?.text ?? '',
      conceptId: q?.concept?._id,
      conceptName: q?.concept?.name,
      correctAnswer: revealAnswers
        ? q?.referenceAnswer || q?.options?.find((o) => o.isCorrect)?.text
        : undefined,
    };
  });
  return plain;
}

// UC-ASM-04
async function getWrongAnswers(id, requester) {
  const item = await getOwned(id, requester);
  const answers = (item.answers ?? []).filter((a) => !a.isCorrect);
  return { assessment: item._id ?? id, concept: item.concept, wrongAnswers: answers };
}

// UC-ASM-05
async function compareAttempts(ownerId, conceptId) {
  const items = await AssessmentItem.find({ owner: ownerId, concept: conceptId, status: 'submitted' })
    .sort({ submittedAt: 1 })
    .select('score passed submittedAt');
  const attempts = items.map((i) => ({
    id: i._id,
    score: i.score,
    passed: i.passed,
    submittedAt: i.submittedAt,
  }));
  const deltaFromFirst = attempts.length > 1 ? attempts[attempts.length - 1].score - attempts[0].score : 0;
  return { concept: conceptId, attempts, deltaFromFirst };
}

// UC-ASM-06
async function getScoreHistory(id, requester) {
  const item = await getOwnedRaw(id, requester.id);
  return item.scoreHistory;
}

// UC-ASM-17: mark/unmark one question for review without grading it.
async function setFlag(id, requesterId, questionId, flagged) {
  const item = await getOwnedRaw(id, requesterId);
  if (item.status !== 'in_progress') throw ApiError.conflict('Assessment already submitted');
  let answer = item.answers.find((a) => String(a.question) === String(questionId));
  if (!answer) {
    item.answers.push({ question: questionId, flagged });
  } else {
    answer.flagged = flagged;
  }
  await item.save();
  return item;
}

// UC-ASM-18: saves partial answers for an in-progress attempt without grading or finalizing it.
async function saveDraft(id, requesterId, draftAnswers) {
  const item = await getOwnedRaw(id, requesterId);
  if (item.status !== 'in_progress') throw ApiError.conflict('Assessment already submitted');

  draftAnswers.forEach((draft) => {
    let answer = item.answers.find((a) => String(a.question) === String(draft.question));
    if (!answer) {
      item.answers.push({ question: draft.question });
      answer = item.answers[item.answers.length - 1];
    }
    if (draft.selectedOptionIndex !== undefined) answer.selectedOptionIndex = draft.selectedOptionIndex;
    if (draft.essayText !== undefined) answer.essayText = draft.essayText;
  });
  item.updatedBy = requesterId;
  await item.save();
  return item;
}

async function gradeAnswers(answers, questionById, requesterId, conceptId) {
  // De-dupe by question id (last one wins) so a repeated id in the submitted answers — double
  // click, crafted request — can't double-count toward totalPoints/earnedTotal.
  const uniqueAnswers = [...new Map(answers.map((a) => [String(a.question), a])).values()];
  const matched = uniqueAnswers
    .map((answer) => ({ answer, question: questionById.get(String(answer.question)) }))
    .filter((m) => m.question);
  const totalPoints = matched.reduce((sum, m) => sum + m.question.points, 0);

  // Essay grading calls the AI service, which itself calls out to Gemini — run those concurrently
  // instead of serializing one AI round-trip per essay question.
  const gradedAnswers = await Promise.all(
    matched.map(async ({ answer, question }) => {
      if (question.type === 'mcq' || question.type === 'true_false') {
        const selected = question.options[answer.selectedOptionIndex];
        const isCorrect = Boolean(selected?.isCorrect);
        const earnedPoints = isCorrect ? question.points : 0;
        return { ...answer, isCorrect, earnedPoints, feedback: '' };
      }

      const { scorePercent, feedback } = await aiAssistService.gradeEssay(requesterId, {
        conceptId,
        referenceAnswer: question.referenceAnswer,
        studentText: answer.essayText,
      });
      const earnedPoints = Math.round((question.points * scorePercent) / 100);
      return { ...answer, isCorrect: scorePercent >= 50, earnedPoints, feedback };
    }),
  );
  const earnedTotal = gradedAnswers.reduce((sum, a) => sum + a.earnedPoints, 0);

  return { gradedAnswers, score: totalPoints === 0 ? 0 : Math.round((earnedTotal / totalPoints) * 100) };
}

async function submit(id, requesterId, answers) {
  const attempt = await getOwnedRaw(id, requesterId);
  if (attempt.status !== 'in_progress') throw ApiError.conflict('Assessment already submitted');

  // S12 "Mastery (đo được)": snapshot the concept's Mastery score before this attempt's evidence is
  // applied, so the result screen can show a real before→after, not a fabricated one.
  const masteryBefore = (await masteryService.findRaw(requesterId, attempt.concept))?.score ?? 0;

  const config = await AssessmentConfigItem.findById(attempt.assessmentConfig);
  if (!config) throw ApiError.notFound('Assessment config not found');

  const allowedQuestionIds =
    attempt.questionsOverride.length > 0
      ? attempt.questionsOverride.map(String)
      : config.questions.map(String);
  const filteredAnswers = answers.filter((a) => allowedQuestionIds.includes(String(a.question)));

  const questions = await QuestionItem.find({ _id: { $in: allowedQuestionIds } });
  const questionById = new Map(questions.map((q) => [String(q._id), q]));

  // BE-AIA-16: một câu có gọi AI nhiều lần vẫn chỉ tính một lần.
  const helpedIds = new Set((attempt.aiHelpQuestionIds ?? []).map(String));
  const aiHelpRatio = allowedQuestionIds.length
    ? allowedQuestionIds.filter((questionId) => helpedIds.has(questionId)).length / allowedQuestionIds.length
    : 0;

  const rule = await businessRuleService.getByCode('BR-15');
  const threshold = Number(rule.value);
  const verificationRequired = !attempt.independentCheck && rule.isActive && aiHelpRatio > threshold;

  if (verificationRequired) {
    const hasQuestions = await QuestionItem.exists({
      concept: attempt.concept,
      status: 'active',
    });
    if (!hasQuestions) {
      throw ApiError.conflict(
        'Chưa có câu hỏi để tạo bài kiểm chứng độc lập',
        'INDEPENDENT_CHECK_UNAVAILABLE',
      );
    }
  }

  const flagByQuestion = new Map(attempt.answers.map((a) => [String(a.question), a.flagged]));
  const { gradedAnswers, score } = await gradeAnswers(
    filteredAnswers,
    questionById,
    requesterId,
    attempt.concept,
  );

  attempt.answers = gradedAnswers.map((a) => ({
    ...a,
    flagged: flagByQuestion.get(String(a.question)) ?? false,
  }));
  attempt.score = score;
  attempt.passed = score >= config.passScore;
  attempt.status = 'submitted';
  attempt.submittedAt = new Date();
  attempt.updatedBy = requesterId;
  attempt.scoreHistory.push({ score, reason: 'initial_grading', changedBy: requesterId });
  attempt.aiHelpRatio = aiHelpRatio;
  attempt.verificationRequired = verificationRequired;
  // Only one request may finalize this attempt, including records without a version key.
  const previousSaveFilter = attempt.$where;
  attempt.$where = { ...previousSaveFilter, status: 'in_progress' };
  try {
    await attempt.save();
  } catch (error) {
    if (error.name !== 'VersionError' && error.name !== 'DocumentNotFoundError') throw error;
    const latest = await getOwnedRaw(id, requesterId);
    if (latest.status !== 'in_progress') throw ApiError.conflict('Assessment already submitted');
    throw ApiError.conflict('Bài làm vừa được cập nhật. Hãy tải lại rồi nộp lại bài.', 'ASSESSMENT_CHANGED');
  } finally {
    attempt.$where = previousSaveFilter;
  }

  // Sổ câu sai: record every wrong answer; a question answered correctly while retrying from the
  // notebook (questionsOverride) is considered mastered. markMastered is a no-op if the question
  // was never in the notebook to begin with.
  const isRetry = attempt.questionsOverride.length > 0;
  await Promise.all(
    attempt.answers.map((a) => {
      if (!a.isCorrect) {
        const question = questionById.get(String(a.question));
        return wrongItemService.recordWrong(requesterId, a.question, question?.concept ?? attempt.concept);
      }
      if (isRetry) return wrongItemService.markMastered(requesterId, a.question);
      return null;
    }),
  );

  // BE-AIA-17: chưa dùng kết quả có AI hỗ trợ vượt ngưỡng làm bằng chứng Mastery.
  const masteryItem = verificationRequired
    ? null
    : await masteryService.upsertForAttempt(requesterId, attempt.concept, attempt.score, 'initial_grading', {
        independentCheck: attempt.independentCheck,
        evidenceType: config.kind,
        aiLevel: attempt.aiHelpLevel ?? 0,
      });

  if (config.kind === 'placement' && !verificationRequired) {
    await masteryService.initializeFromPlacement(requesterId, [
      { concept: attempt.concept, scorePercent: score },
    ]);
  }

  attempt.masteryBefore = masteryBefore;
  attempt.masteryAfter = masteryItem?.score ?? masteryBefore;

  if (verificationRequired) {
    // Hàm này đã có sẵn trong assessment.service.js.
    const check = await startIndependentCheck(requesterId, attempt.concept);
    attempt.verificationAttempt = check._id;
  }

  await attempt.save();
  const hasAnsweredQuestion = gradedAnswers.some((answer) => {
    const question = questionById.get(String(answer.question));
    return question.type === 'essay'
      ? Boolean(answer.essayText?.trim())
      : Boolean(question.options?.[answer.selectedOptionIndex]);
  });
  if (hasAnsweredQuestion) await recordStudyActivity(requesterId, attempt.submittedAt);
  return attempt;
}

// UC-ASM-13: a fresh attempt scoped to only the questions the student got wrong last time.
async function startRetryWrong(ownerId, previousAttemptId) {
  const previous = await getOwnedRaw(previousAttemptId, ownerId);
  if (previous.status !== 'submitted') throw ApiError.conflict('Previous attempt is not submitted yet');
  const wrongQuestionIds = previous.answers.filter((a) => !a.isCorrect).map((a) => a.question);
  if (wrongQuestionIds.length === 0)
    throw ApiError.badRequest('No wrong answers to retry', 'NOTHING_TO_RETRY');

  return AssessmentItem.create({
    owner: ownerId,
    createdBy: ownerId,
    assessmentConfig: previous.assessmentConfig,
    concept: previous.concept,
    questionsOverride: wrongQuestionIds,
  });
}

// Shared by startIndependentCheck/startPlacementCheck/startRetryFromWrongItems: find-or-create the
// auto AssessmentConfigItem for (concept, kind), then start an AssessmentItem against it.
// configQuestionIds seeds the config (if it doesn't exist yet); attemptQuestionIds is this attempt's
// questionsOverride — kept separate because independent/placement checks shuffle a subset of the
// pool per attempt while the config itself stores the full pool.
async function startAutoAttempt(
  ownerId,
  conceptId,
  { kind, title, passScore, configQuestionIds, attemptQuestionIds, independentCheck },
) {
  let config = await AssessmentConfigItem.findOne({ concept: conceptId, kind, status: 'active' });
  if (!config) {
    config = await AssessmentConfigItem.create({
      owner: ownerId,
      createdBy: ownerId,
      title,
      concept: conceptId,
      kind,
      questions: configQuestionIds,
      passScore,
    });
  }

  const attempt = {
    owner: ownerId,
    createdBy: ownerId,
    assessmentConfig: config._id,
    concept: conceptId,
    questionsOverride: attemptQuestionIds,
  };
  if (independentCheck) attempt.independentCheck = true;
  return AssessmentItem.create(attempt);
}

// UC-ASM-12 (BR-15): an independent check reuses the concept's own active question pool rather than
// generating new ones live, so a student can prove mastery without AI assistance on demand.
// shortcut: pulls from the existing pool instead of asking AI for genuinely novel variants; upgrade:
// wire in aiAssistService.generateQuestion once bulk-generation + admin auto-approval exists.
async function startIndependentCheck(ownerId, conceptId) {
  const pool = await QuestionItem.find({ concept: conceptId, status: 'active' }).limit(10);
  if (pool.length === 0) throw ApiError.badRequest('No active questions for this concept yet', 'EMPTY_POOL');

  const shuffled = [...pool].sort(() => Math.random() - 0.5).slice(0, Math.min(5, pool.length));
  return startAutoAttempt(ownerId, conceptId, {
    kind: 'independent_check',
    title: 'Independent check (auto)',
    passScore: 50,
    configQuestionIds: pool.map((q) => q._id),
    attemptQuestionIds: shuffled.map((q) => q._id),
    independentCheck: true,
  });
}

// B5 (doc v2.1): baseline/"bài đầu vào" — same auto-create-config-if-missing shape as
// startIndependentCheck, but kind:'placement' and ungated (passScore 0; submit() already
// special-cases kind==='placement' to seed Mastery via initializeFromPlacement, so there's no
// pass/fail concept here, only diagnostic data).
async function startPlacementCheck(ownerId, conceptId) {
  const scope = await knowledgeService.getDescendantIds(conceptId);
  const pool = await QuestionItem.find({ concept: { $in: scope }, status: 'active', type: { $in: ['mcq', 'true_false'] } }).limit(50);
  if (pool.length === 0) throw ApiError.badRequest('Môn này chưa có câu hỏi trắc nghiệm. Bạn có thể chọn Bỏ qua để tạo lộ trình.', 'EMPTY_POOL');

  const shuffled = [...pool].sort(() => Math.random() - 0.5).slice(0, 15);
  return startAutoAttempt(ownerId, conceptId, {
    kind: 'placement',
    title: 'Bài đầu vào (auto)',
    passScore: 0,
    configQuestionIds: pool.map((q) => q._id),
    attemptQuestionIds: shuffled.map((q) => q._id),
  });
}

// Sổ câu sai (wrong-item notebook): a practice attempt scoped to every question currently 'open'
// in the student's notebook for this concept — same questionsOverride mechanism as UC-ASM-13,
// just sourced from the notebook instead of one previous attempt.
// wrongItemIds (optional, N2): when given, scopes the attempt to exactly those selected rows
// instead of every open item for the concept — see wrong-item.service.getQuestionIdsForRetry.
async function startRetryFromWrongItems(ownerId, conceptId, wrongItemIds) {
  let concept = conceptId;
  let attemptQuestionIds;
  if (wrongItemIds && wrongItemIds.length > 0) {
    const picked = await wrongItemService.getQuestionIdsForRetry(ownerId, wrongItemIds);
    concept = picked.concept;
    attemptQuestionIds = picked.questionIds;
  } else {
    attemptQuestionIds = await wrongItemService.buildRetryQuestionIds(ownerId, { concept: conceptId });
  }
  if (!attemptQuestionIds || attemptQuestionIds.length === 0)
    throw ApiError.badRequest('No wrong items to retry', 'NOTHING_TO_RETRY');

  // The config's own question pool always covers every open item for the concept (so the practice
  // config stays reusable), independent of how narrow this one attempt's selection is.
  const configQuestionIds = await wrongItemService.buildRetryQuestionIds(ownerId, { concept });

  return startAutoAttempt(ownerId, concept, {
    kind: 'practice',
    title: 'Ôn lại câu sai (auto)',
    passScore: 50,
    configQuestionIds: configQuestionIds.length > 0 ? configQuestionIds : attemptQuestionIds,
    attemptQuestionIds,
  });
}

// Practice Hub P5 ("Câu hỏi nhanh"): picks `count` active MCQ/T-F questions (scoped to a concept
// subtree if provided, or across all active questions) and starts a quick practice attempt.
async function startQuickQuiz(ownerId, { concept, count = 5 } = {}) {
  let filter = { status: 'active', type: { $in: ['mcq', 'true_false'] } };
  if (concept) {
    const ids = await knowledgeService.getDescendantIds(concept);
    filter.concept = { $in: ids.length > 0 ? ids : [concept] };
  }
  const pool = await QuestionItem.find(filter).limit(50);
  if (pool.length === 0) {
    throw ApiError.badRequest('Chưa có câu hỏi trắc nghiệm khả dụng cho phạm vi này', 'EMPTY_POOL');
  }
  const picked = [...pool].sort(() => Math.random() - 0.5).slice(0, Math.min(count, pool.length));
  const resolvedConcept = concept || picked[0].concept;
  // Scope the title to the concept so the practice list (UC-ASM student "Trắc nghiệm luyện tập")
  // doesn't show an indistinguishable wall of "Câu hỏi nhanh (auto)" rows across every subject.
  const conceptDoc = await knowledgeService.getById(resolvedConcept).catch(() => null);
  const title = conceptDoc ? `Câu hỏi nhanh — ${conceptDoc.name} (auto)` : 'Câu hỏi nhanh (auto)';
  return startAutoAttempt(ownerId, resolvedConcept, {
    kind: 'practice',
    title,
    passScore: 50,
    configQuestionIds: pool.map((q) => q._id),
    attemptQuestionIds: picked.map((q) => q._id),
  });
}

// UC-AP-ASM-01 / UC-QBK-14: recomputes every submitted attempt that answered the given question,
// using the question's current content. Triggered only via an explicit admin confirm (UC-QBK-14),
// after a preview (UC-QBK-15).
async function regradeAffected(questionId, actorId) {
  const question = await QuestionItem.findById(questionId);
  if (!question) throw ApiError.notFound('Question not found');

  const affected = await AssessmentItem.find({ status: 'submitted', 'answers.question': questionId });
  const results = [];
  for (const attempt of affected) {
    const config = await AssessmentConfigItem.findById(attempt.assessmentConfig); // eslint-disable-line no-await-in-loop
    const allowedQuestionIds =
      attempt.questionsOverride.length > 0
        ? attempt.questionsOverride.map(String)
        : config.questions.map(String);
    const questions = await QuestionItem.find({ _id: { $in: allowedQuestionIds } }); // eslint-disable-line no-await-in-loop
    const questionById = new Map(questions.map((q) => [String(q._id), q]));

    const previousAnswers = attempt.answers.map((a) => ({
      question: a.question,
      selectedOptionIndex: a.selectedOptionIndex,
      essayText: a.essayText,
    }));
    // eslint-disable-next-line no-await-in-loop
    const { gradedAnswers, score } = await gradeAnswers(
      previousAnswers,
      questionById,
      actorId,
      attempt.concept,
    );
    const flagByQuestion = new Map(attempt.answers.map((a) => [String(a.question), a.flagged]));

    attempt.answers = gradedAnswers.map((a) => ({
      ...a,
      flagged: flagByQuestion.get(String(a.question)) ?? false,
    }));
    attempt.score = score;
    attempt.passed = score >= config.passScore;
    attempt.updatedBy = actorId;
    attempt.scoreHistory.push({ score, reason: 'regrade', changedBy: actorId });
    // eslint-disable-next-line no-await-in-loop
    await attempt.save();
    // eslint-disable-next-line no-await-in-loop
    await masteryService.upsertForAttempt(attempt.owner, attempt.concept, score, 'regrade', {
      evidenceType: config.kind,
      aiLevel: attempt.aiHelpLevel,
    });
    results.push({ assessment: attempt._id, newScore: score });
  }
  return { questionId, regradedCount: results.length, results };
}

// UC-QBK-15: how many submitted attempts would be touched by a regrade, without changing anything.
async function previewRegradeImpact(questionId) {
  const count = await AssessmentItem.countDocuments({ status: 'submitted', 'answers.question': questionId });
  return { questionId, affectedAttemptsCount: count };
}

module.exports = {
  start,
  listForOwner,
  getOwned,
  getOwnedRaw,
  getWrongAnswers,
  compareAttempts,
  getScoreHistory,
  setFlag,
  saveDraft,
  submit,
  startRetryWrong,
  startRetryFromWrongItems,
  startIndependentCheck,
  startPlacementCheck,
  startQuickQuiz,
  regradeAffected,
  previewRegradeImpact,
};
