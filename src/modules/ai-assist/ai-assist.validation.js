const { z } = require('zod');

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'ID không hợp lệ');
const optionalConceptId = z.preprocess(
  (value) => typeof value === 'string' ? value.trim() || undefined : value,
  objectId.optional(),
);

const generateQuestionSchema = z.object({
  concept: objectId,
  difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
  assessmentItemId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
});

const listQuerySchema = z.object({
  page: z.string().optional(),
  limit: z.string().optional(),
  subjectId: z.string().optional(),
  kind: z
    .enum([
      'generate_question',
      'practice_question',
      'grade_essay',
      'qa',
      'explain_wrong',
      'essay_feedback',
      'generate_plan',
      'generate_concept',
      'generate_template',
    ])
    .optional(),
});

const idParamsSchema = z.object({ id: z.string().min(1) });

const generatePlanSchema = z.object({
  goalId: z.string().regex(/^[a-f\d]{24}$/i, 'ID không hợp lệ'),
});

const generateConceptSchema = z.object({
  topic: z.string().min(1).max(200),
});

const generateTemplateSchema = z
  .object({
    topic: z.string().min(1).max(200).optional(),
    conceptId: z
      .string()
      .regex(/^[a-f\d]{24}$/i, 'ID không hợp lệ')
      .optional(),
    sessionCount: z.number().int().min(2).max(10).optional(),
  })
  .refine((o) => o.topic || o.conceptId, { message: 'Cần nhập chủ đề hoặc chọn khái niệm' });

const askSchema = z.object({
  question: z.string().min(1).max(2000),
  concept: optionalConceptId,
  subjectId: objectId.optional(),
  assessmentItemId: objectId.optional(),
  questionId: objectId.optional(),
}).refine(
  (data) => Boolean(data.assessmentItemId) === Boolean(data.questionId),
  { message: 'assessmentItemId và questionId phải được gửi cùng nhau' },
);

const explainWrongSchema = z.object({
  assessmentItemId: z.string().min(1),
  question: z.string().min(1),
});

const essayFeedbackSchema = z.object({
  conceptId: optionalConceptId,
  subjectId: objectId.optional(),
  questionText: z.string().min(1).max(1000),
  answerText: z.string().min(1).max(4000),
  assessmentItemId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
});

const rateSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().max(1000).optional(),
});

const reportSchema = z.object({
  reason: z.string().min(1).max(1000),
});

module.exports = {
  generateQuestionSchema,
  listQuerySchema,
  idParamsSchema,
  askSchema,
  explainWrongSchema,
  essayFeedbackSchema,
  rateSchema,
  reportSchema,
  generatePlanSchema,
  generateConceptSchema,
  generateTemplateSchema,
};
