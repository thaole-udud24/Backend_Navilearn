const {
  gradeEssay,
  validateGeneratedQuestionShape,
  parseGeneratedSessions,
  generateConceptDraft,
  parseGeneratedTemplateSteps,
  generateTemplateDraft,
  generateStudyPlan,
  adminOverview,
  askWithSource,
  essayFeedback,
  removeAllOwned,
} = require('./ai-assist.service');

jest.mock('./ai-assist.model', () => ({
  create: jest.fn().mockResolvedValue({}),
  countDocuments: jest.fn().mockResolvedValue(0),
  find: jest.fn(),
  updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
}));
// gradeEssay's scorePercent is a local keyword-overlap heuristic (see ai-assist.service.js); only
// the unused feedback text comes from the real AI call, so stub it instead of hitting the network.
jest.mock('../../integrations/ai', () => ({ ask: jest.fn().mockResolvedValue({ answer: 'stub feedback' }) }));
jest.mock('../knowledge/knowledge.model');
jest.mock('../lesson/lesson.model');
jest.mock('../question-bank/question-bank.model', () => ({ create: jest.fn().mockResolvedValue({ _id: 'genq1' }) }));
jest.mock('../knowledge/knowledge.service');
jest.mock('../planning/planning.service');
jest.mock('../../shared/subjectFilter', () => ({ resolveSubjectConceptIds: jest.fn() }));
jest.mock('../student-document/document-ai.service', () => ({ retrieveContext: jest.fn() }));
// Keep the real criterionPoints math; only stub the DB lookup for the rubric-grading test below.
jest.mock('../assessment-config/assessment-config.service', () => ({
  ...jest.requireActual('../assessment-config/assessment-config.service'),
  findActiveRubricForConcept: jest.fn().mockResolvedValue(null),
}));

describe('ai-assist module', () => {
  describe('student AI input and course scope', () => {
    const Concept = require('../knowledge/knowledge.model');
    const AiAssistItem = require('./ai-assist.model');
    const { retrieveContext } = require('../student-document/document-ai.service');
    const { resolveSubjectConceptIds } = require('../../shared/subjectFilter');
    const { askSchema, essayFeedbackSchema, generateQuestionSchema } = require('./ai-assist.validation');
    const validate = require('../../middlewares/validate');
    const subjectId = '123456789012345678901234';
    const leafId = '123456789012345678901235';
    const otherId = '123456789012345678901236';

    beforeEach(() => {
      jest.clearAllMocks();
      resolveSubjectConceptIds.mockResolvedValue([subjectId, leafId]);
      Concept.findOne.mockResolvedValue(null);
      Concept.findById.mockResolvedValue(null);
      retrieveContext.mockResolvedValue([]);
    });

    it('searches within the course and keeps the answer in its history when no concept matches', async () => {
      await askWithSource('owner1', { question: 'Khái niệm là gì?', subjectId });

      expect(Concept.findOne).toHaveBeenCalledWith(expect.objectContaining({ _id: { $in: [subjectId, leafId] } }));
      expect(retrieveContext).toHaveBeenCalledWith('owner1', 'Khái niệm là gì?', [subjectId, leafId]);
      expect(AiAssistItem.create).toHaveBeenCalledWith(expect.objectContaining({ concept: subjectId, kind: 'qa' }));
    });

    it('uses model knowledge without claiming a course source when the course has no matching material', async () => {
      Concept.findById.mockResolvedValue({ id: subjectId, name: 'Toán', description: 'Nội dung khác' });
      AiAssistItem.create.mockResolvedValueOnce({ id: 'log-1' });
      const mastery = require('../mastery/mastery.service');
      const findRaw = jest.spyOn(mastery, 'findRaw').mockResolvedValue(null);
      try {
        const result = await askWithSource('owner1', { question: 'Giải thích chủ đề ngoài môn', subjectId });

        const ai = require('../../integrations/ai');
        expect(ai.ask).toHaveBeenCalledWith(expect.not.stringContaining('Source material: "Toán"'), 'qa', 'owner1');
        expect(result).toMatchObject({ sources: [], logId: 'log-1' });
        expect(AiAssistItem.create).toHaveBeenCalledWith(expect.objectContaining({ concept: subjectId }));
      } finally {
        findRaw.mockRestore();
      }
    });

    it('clears all owned history, including entries outside the first page', async () => {
      AiAssistItem.updateMany.mockResolvedValueOnce({ modifiedCount: 73 });

      await expect(removeAllOwned('owner1')).resolves.toEqual({ deletedCount: 73 });
      expect(AiAssistItem.updateMany).toHaveBeenCalledWith(
        { owner: 'owner1', deletedAt: null },
        { $set: { deletedAt: expect.any(Date), updatedBy: 'owner1' } },
      );
    });

    it('does not show a document as a source when the model did not cite it', async () => {
      retrieveContext.mockResolvedValueOnce([{
        type: 'personal', documentId: '123456789012345678901237', label: 'Tài liệu', ordinal: 1, text: 'Đoạn tham khảo',
      }]);
      const ai = require('../../integrations/ai');
      ai.ask.mockResolvedValueOnce({ answer: 'Câu trả lời từ kiến thức chung.' });

      const result = await askWithSource('owner1', { question: 'Câu hỏi khác?' });

      expect(result.sources).toEqual([]);
    });

    it('rejects a valid concept ID from a different course before looking it up', async () => {
      await expect(askWithSource('owner1', { question: 'Khái niệm là gì?', subjectId, concept: otherId }))
        .rejects.toMatchObject({ status: 400, code: 'CONCEPT_OUTSIDE_SUBJECT' });
      expect(Concept.findById).not.toHaveBeenCalled();
    });

    it('returns a validation error for malformed concept IDs while accepting optional and assessment inputs', () => {
      const next = jest.fn();
      validate(askSchema)({ body: { question: 'Khái niệm là gì?', concept: 'Đạo hàm' } }, {}, next);
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 400, code: 'VALIDATION_ERROR' }));
      expect(askSchema.parse({ question: 'Khái niệm là gì?', concept: '' }).concept).toBeUndefined();
      expect(askSchema.safeParse({ question: 'Khái niệm là gì?' }).success).toBe(true);
      expect(askSchema.safeParse({ question: 'Gợi ý', concept: leafId, assessmentItemId: subjectId, questionId: otherId }).success)
        .toBe(true);
    });

    it.each([undefined, '', 'tong-quat'])('returns 400 for a missing or invalid practice concept (%s)', (concept) => {
      const next = jest.fn();
      validate(generateQuestionSchema)({ body: { concept } }, {}, next);
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 400, code: 'VALIDATION_ERROR' }));
      expect(generateQuestionSchema.safeParse({ concept: leafId, assessmentItemId: otherId }).success).toBe(true);
    });

    it('uses the selected subject for essay feedback and history when no concept is supplied', async () => {
      const mastery = require('../mastery/mastery.service');
      const findRaw = jest.spyOn(mastery, 'findRaw').mockResolvedValue(null);
      try {
        await essayFeedback('owner1', { questionText: 'Giải thích', answerText: 'Câu trả lời', subjectId });
        expect(resolveSubjectConceptIds).toHaveBeenCalledWith(subjectId, { id: 'owner1', role: 'student' });
        expect(findRaw).toHaveBeenCalledWith('owner1', subjectId);
        expect(AiAssistItem.create).toHaveBeenCalledWith(expect.objectContaining({ concept: subjectId, kind: 'essay_feedback' }));
      } finally {
        findRaw.mockRestore();
      }
    });

    it('rejects essay identifiers that are malformed or outside the selected course', async () => {
      const input = { questionText: 'Giải thích', answerText: 'Câu trả lời' };
      const next = jest.fn();
      validate(essayFeedbackSchema)({ body: { ...input, conceptId: 'bad-id', subjectId: 'bad-subject' } }, {}, next);
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 400, errors: expect.arrayContaining([
        expect.objectContaining({ field: 'conceptId' }), expect.objectContaining({ field: 'subjectId' }),
      ]) }));
      expect(essayFeedbackSchema.safeParse({ ...input, assessmentItemId: otherId, conceptId: leafId }).success).toBe(true);
      await expect(essayFeedback('owner1', { ...input, subjectId, conceptId: otherId }))
        .rejects.toMatchObject({ status: 400, code: 'CONCEPT_OUTSIDE_SUBJECT' });
      expect(AiAssistItem.create).not.toHaveBeenCalled();
    });
  });

  it('scores an essay higher when it shares more words with the reference answer', async () => {
    const low = await gradeEssay('owner1', {
      conceptId: 'c1',
      referenceAnswer: 'định lý Pytago tổng bình phương hai cạnh góc vuông bằng bình phương cạnh huyền',
      studentText: 'tôi không biết',
    });
    const high = await gradeEssay('owner1', {
      conceptId: 'c1',
      referenceAnswer: 'định lý Pytago tổng bình phương hai cạnh góc vuông bằng bình phương cạnh huyền',
      studentText: 'định lý Pytago nói tổng bình phương hai cạnh góc vuông bằng bình phương cạnh huyền',
    });
    expect(high.scorePercent).toBeGreaterThan(low.scorePercent);
  });

  it('keeps deterministic essay scoring when AI grading feedback is disabled', async () => {
    const ai = require('../../integrations/ai');
    ai.ask.mockRejectedValueOnce(Object.assign(new Error('Disabled'), { code: 'AI_FEATURE_DISABLED' }));
    const result = await gradeEssay('owner1', {
      conceptId: 'c1',
      referenceAnswer: 'định lý Pytago',
      studentText: 'định lý Pytago',
    });
    expect(result).toMatchObject({ scorePercent: 100, feedback: '' });
  });

  it('B5: grades against the rubric using weightPct/totalPoints, not a raw maxPoints field', async () => {
    const assessmentConfigService = require('../assessment-config/assessment-config.service');
    const ai = require('../../integrations/ai');
    assessmentConfigService.findActiveRubricForConcept.mockResolvedValueOnce({
      totalPoints: 20,
      criteria: [{ name: 'Clarity', weightPct: 30, description: 'Rõ ràng' }],
    });

    await gradeEssay('owner1', {
      conceptId: 'a'.repeat(24),
      referenceAnswer: 'ref',
      studentText: 'student',
    });

    const [prompt] = ai.ask.mock.calls[ai.ask.mock.calls.length - 1];
    expect(prompt).toContain('Clarity (30%, max 6 points)');
  });

  describe('validateGeneratedQuestionShape (UC-AP-AIA-04)', () => {
    it('accepts a well-formed MCQ with exactly one correct option', () => {
      const raw = 'Q: 2+2=?\nA) 3\nB) 4\nC) 5\nD) 6\nCORRECT: B';
      const result = validateGeneratedQuestionShape(raw);
      expect(result.valid).toBe(true);
      expect(result.text).toBe('2+2=?');
      expect(result.options.filter((o) => o.isCorrect)).toHaveLength(1);
      expect(result.options[1]).toEqual({ text: '4', isCorrect: true });
    });

    it('rejects a response missing an option', () => {
      const raw = 'Q: 2+2=?\nA) 3\nB) 4\nC) 5\nCORRECT: B';
      expect(validateGeneratedQuestionShape(raw).valid).toBe(false);
    });

    it('rejects a response with an out-of-range CORRECT letter', () => {
      const raw = 'Q: 2+2=?\nA) 3\nB) 4\nC) 5\nD) 6\nCORRECT: E';
      expect(validateGeneratedQuestionShape(raw).valid).toBe(false);
    });

    it('rejects free-form text with no recognizable structure', () => {
      expect(validateGeneratedQuestionShape('sorry, I cannot help with that').valid).toBe(false);
    });
  });

  describe('parseGeneratedSessions (UC-PLN-AI-01)', () => {
    it('parses well-formed DAY|DURATION|NOTE lines, clamping out-of-range values', () => {
      const raw = 'DAY: 2 | DURATION: 45 | NOTE: Ôn lại chương 1\nDAY: 5 | DURATION: 999 | NOTE: Luyện đề';
      const sessions = parseGeneratedSessions(raw);
      expect(sessions).toEqual([
        { dayOffset: 2, durationMin: 45, concept: null, title: '', theoryContent: '', note: 'Ôn lại chương 1' },
        { dayOffset: 5, durationMin: 180, concept: null, title: '', theoryContent: '', note: 'Luyện đề' },
      ]);
    });

    it('returns an empty array for free-form text with no recognizable structure', () => {
      expect(parseGeneratedSessions('sorry, I cannot help with that')).toEqual([]);
    });

    it('ignores malformed lines but keeps well-formed ones in the same response', () => {
      const raw = 'not a session line\nDAY: 1 | DURATION: 30 | NOTE: Đọc tài liệu';
      expect(parseGeneratedSessions(raw)).toEqual([
        { dayOffset: 1, durationMin: 30, concept: null, title: '', theoryContent: '', note: 'Đọc tài liệu' },
      ]);
    });

    it('keeps a CONCEPT tag that is a real offered leaf id', () => {
      const raw = 'DAY: 1 | DURATION: 30 | CONCEPT: aaaaaaaaaaaaaaaaaaaaaaaa | NOTE: Ôn đạo hàm';
      expect(parseGeneratedSessions(raw, ['aaaaaaaaaaaaaaaaaaaaaaaa'])).toEqual([
        { dayOffset: 1, durationMin: 30, concept: 'aaaaaaaaaaaaaaaaaaaaaaaa', title: '', theoryContent: '', note: 'Ôn đạo hàm' },
      ]);
    });

    it('rejects a CONCEPT tag that is not in the offered leaf list, instead of trusting it blindly', () => {
      const raw = 'DAY: 1 | DURATION: 30 | CONCEPT: bbbbbbbbbbbbbbbbbbbbbbbb | NOTE: Ôn tập';
      expect(parseGeneratedSessions(raw, ['aaaaaaaaaaaaaaaaaaaaaaaa'])).toEqual([
        { dayOffset: 1, durationMin: 30, concept: null, title: '', theoryContent: '', note: 'Ôn tập' },
      ]);
    });

    it('parses stage names and learning content from the new response format', () => {
      expect(parseGeneratedSessions('DAY: 1 | DURATION: 30 | TITLE: Giới hạn hàm số | CONTENT: Đọc định nghĩa và tính ví dụ. | NOTE: Làm bài tập')).toEqual([
        { dayOffset: 1, durationMin: 30, concept: null, title: 'Giới hạn hàm số', theoryContent: 'Đọc định nghĩa và tính ví dụ.', note: 'Làm bài tập' },
      ]);
    });
  });

  describe('generateStudyPlan (UC-PLN-AI-01) — Plan↔Goal link + real leaf concept tagging', () => {
    const ai = require('../../integrations/ai');
    const Concept = require('../knowledge/knowledge.model');
    const LessonItem = require('../lesson/lesson.model');
    const knowledgeService = require('../knowledge/knowledge.service');
    const planningService = require('../planning/planning.service');

    beforeEach(() => {
      jest.clearAllMocks();
      planningService.getOwnedGoal.mockResolvedValue({
        _id: 'g1',
        title: 'Giỏi Toán',
        concept: 'subject1',
        deadline: new Date(Date.now() + 10 * 86400000),
      });
      Concept.findById.mockResolvedValue({ _id: 'subject1', name: 'Toán' });
      knowledgeService.getDescendantLeafIds.mockResolvedValue([]);
      LessonItem.find.mockResolvedValue([]);
      planningService.create.mockImplementation(async (owner, data) => ({ owner, ...data }));
    });

    it('threads the goal id onto the created plan (Plan↔Goal link fix)', async () => {
      ai.ask.mockResolvedValueOnce({ answer: 'DAY: 1 | DURATION: 30 | NOTE: Ôn tập' });
      await generateStudyPlan('u1', 'g1');
      expect(planningService.create).toHaveBeenCalledWith('u1', expect.objectContaining({ goal: 'g1' }));
    });

    it('falls back to the goal root concept when there are no leaf concepts to offer', async () => {
      ai.ask.mockResolvedValueOnce({ answer: 'DAY: 1 | DURATION: 30 | NOTE: Ôn tập' });
      const { plan } = await generateStudyPlan('u1', 'g1');
      expect(plan.sessions[0].concept).toBe('subject1');
      expect(plan.sessions[0]).toMatchObject({ title: 'Ôn tập', theoryContent: 'Ôn tập' });
    });

    it('uses a published lesson as the stage title and learning content', async () => {
      LessonItem.find.mockResolvedValueOnce([{
        _id: 'lesson1', concept: 'subject1', title: 'Giới hạn hàm số',
        objectives: ['Hiểu giới hạn'], theoryContent: 'Định nghĩa giới hạn và ví dụ.', questions: ['q1'],
      }]);
      ai.ask.mockResolvedValueOnce({ answer: 'DAY: 1 | DURATION: 30 | TITLE: Ôn tập | CONTENT: Nội dung AI | NOTE: Làm bài tập' });
      const { plan } = await generateStudyPlan('u1', 'g1');
      expect(plan.sessions[0]).toMatchObject({
        title: 'Giới hạn hàm số', theoryContent: 'Định nghĩa giới hạn và ví dụ.',
        objectives: ['Hiểu giới hạn'], questions: ['q1'], lessonId: 'lesson1',
      });
    });

    it('tags a session with the AI-picked concept when it is a genuine descendant leaf', async () => {
      const leaf1 = 'a'.repeat(23) + '1';
      const leaf2 = 'a'.repeat(23) + '2';
      knowledgeService.getDescendantLeafIds.mockResolvedValue([leaf1, leaf2]);
      Concept.find.mockReturnValue({
        limit: () => [
          { _id: leaf1, name: 'Đạo hàm' },
          { _id: leaf2, name: 'Tích phân' },
        ],
      });
      ai.ask.mockResolvedValueOnce({
        answer: `DAY: 1 | DURATION: 30 | CONCEPT: ${leaf1} | NOTE: Ôn đạo hàm`,
      });
      const { plan } = await generateStudyPlan('u1', 'g1');
      expect(plan.sessions[0].concept).toBe(leaf1);
    });

    it('falls back to the root concept when the AI invents a concept id that is not a real descendant', async () => {
      const leaf1 = 'a'.repeat(23) + '1';
      const invented = 'f'.repeat(24);
      knowledgeService.getDescendantLeafIds.mockResolvedValue([leaf1]);
      Concept.find.mockReturnValue({ limit: () => [{ _id: leaf1, name: 'Đạo hàm' }] });
      ai.ask.mockResolvedValueOnce({
        answer: `DAY: 1 | DURATION: 30 | CONCEPT: ${invented} | NOTE: Ôn tập`,
      });
      const { plan } = await generateStudyPlan('u1', 'g1');
      expect(plan.sessions[0].concept).toBe('subject1');
    });

    it('calls the AI API for real luyện tập when a session has no matching published lesson (no sample data)', async () => {
      const QuestionItem = require('../question-bank/question-bank.model');
      ai.ask
        .mockResolvedValueOnce({ answer: 'DAY: 1 | DURATION: 30 | NOTE: Ôn tập' }) // plan prompt
        .mockResolvedValueOnce({ answer: 'Q: Câu hỏi 1?\nA) a\nB) b\nC) c\nD) d\nCORRECT: A' })
        .mockResolvedValueOnce({ answer: 'Q: Câu hỏi 2?\nA) a\nB) b\nC) c\nD) d\nCORRECT: B' })
        .mockResolvedValueOnce({ answer: 'not a valid mcq' }); // one malformed attempt is just skipped
      const { plan } = await generateStudyPlan('u1', 'g1');
      expect(QuestionItem.create).toHaveBeenCalledTimes(2);
      expect(QuestionItem.create).toHaveBeenCalledWith(
        expect.objectContaining({ owner: 'u1', concept: 'subject1', source: 'ai', type: 'mcq' }),
      );
      expect(plan.sessions[0].questions).toEqual(['genq1', 'genq1']);
    });

    it('does not call the AI API for luyện tập when a published lesson already has questions', async () => {
      const QuestionItem = require('../question-bank/question-bank.model');
      LessonItem.find.mockResolvedValueOnce([{
        _id: 'lesson1', concept: 'subject1', title: 'Giới hạn hàm số',
        objectives: [], theoryContent: 'Định nghĩa.', questions: ['q1'],
      }]);
      ai.ask.mockResolvedValueOnce({ answer: 'DAY: 1 | DURATION: 30 | NOTE: Ôn tập' });
      const { plan } = await generateStudyPlan('u1', 'g1');
      expect(QuestionItem.create).not.toHaveBeenCalled();
      expect(plan.sessions[0].questions).toEqual(['q1']);
    });
  });

  describe('generateConceptDraft (UC-KNW-AI-01)', () => {
    const ai = require('../../integrations/ai');

    it('parses a well-formed NAME/DESCRIPTION response', async () => {
      ai.ask.mockResolvedValueOnce({ answer: 'NAME: Đạo hàm\nDESCRIPTION: Tốc độ biến thiên của hàm số.' });
      const draft = await generateConceptDraft('admin1', { topic: 'Giải tích' });
      expect(draft).toMatchObject({
        valid: true,
        name: 'Đạo hàm',
        description: 'Tốc độ biến thiên của hàm số.',
      });
    });

    it('falls back to the topic as the name when the format is off, and marks it invalid', async () => {
      ai.ask.mockResolvedValueOnce({ answer: 'sorry, I cannot help with that' });
      const draft = await generateConceptDraft('admin1', { topic: 'Giải tích' });
      expect(draft).toMatchObject({ valid: false, name: 'Giải tích', description: '' });
    });
  });

  describe('parseGeneratedTemplateSteps / generateTemplateDraft (UC-PLN-TPL-04)', () => {
    const ai = require('../../integrations/ai');

    it('parses well-formed DAY|DURATION|THEORY|NOTE lines', () => {
      const raw = 'DAY: 1 | DURATION: 30 | THEORY: Ôn khái niệm cơ bản | NOTE: Đọc lý thuyết';
      expect(parseGeneratedTemplateSteps(raw)).toEqual([
        { dayOffset: 1, durationMin: 30, theoryContent: 'Ôn khái niệm cơ bản', note: 'Đọc lý thuyết' },
      ]);
    });

    it('returns an empty array for free-form text with no recognizable structure', () => {
      expect(parseGeneratedTemplateSteps('sorry, I cannot help with that')).toEqual([]);
    });

    it('generateTemplateDraft builds a reviewable draft from a topic, without saving a template', async () => {
      ai.ask.mockResolvedValueOnce({
        answer:
          'DAY: 1 | DURATION: 30 | THEORY: Lý thuyết A | NOTE: Đọc bài\nDAY: 3 | DURATION: 45 | THEORY: Lý thuyết B | NOTE: Luyện tập',
      });
      const draft = await generateTemplateDraft('admin1', { topic: 'Đạo hàm', sessionCount: 2 });
      expect(draft.valid).toBe(true);
      expect(draft.steps).toHaveLength(2);
      expect(draft.title).toContain('Đạo hàm');
    });

    it('falls back to an evenly-spaced draft when the format is off', async () => {
      ai.ask.mockResolvedValueOnce({ answer: 'not parseable' });
      const draft = await generateTemplateDraft('admin1', { topic: 'Đạo hàm', sessionCount: 3 });
      expect(draft.valid).toBe(false);
      expect(draft.steps).toHaveLength(3);
    });
  });

  describe('adminOverview (B6 Giám sát — real data only, no invented metrics)', () => {
    const AiAssistItem = require('./ai-assist.model');
    const mongoose = require('mongoose');

    beforeEach(() => {
      jest.clearAllMocks();
      AiAssistItem.countDocuments.mockResolvedValue(0);
      AiAssistItem.find.mockReturnValue({
        sort: () => ({
          limit: () => ({
            populate: () => ({
              populate: jest.fn().mockResolvedValue([]),
            }),
          }),
        }),
      });
    });

    it('reports DB as connected and the recent AI-request counts it computed', async () => {
      AiAssistItem.countDocuments
        .mockResolvedValueOnce(12) // totalLast24h
        .mockResolvedValueOnce(3) // invalidLast24h
        .mockResolvedValueOnce(1); // reportedLast24h
      mongoose.connection.readyState = 1;

      const overview = await adminOverview();

      expect(overview.health.dbConnected).toBe(true);
      expect(overview.health.dbState).toBe('connected');
      expect(overview.aiRequests).toMatchObject({ totalLast24h: 12, invalidLast24h: 3, reportedLast24h: 1 });
      expect(overview.rateLimit.max).toBeGreaterThan(0);
    });

    it('reports DB as disconnected when mongoose is not in the connected state', async () => {
      mongoose.connection.readyState = 0;
      const overview = await adminOverview();
      expect(overview.health.dbConnected).toBe(false);
      expect(overview.health.dbState).toBe('disconnected');
    });
  });
});
