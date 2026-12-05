const { z } = require('zod');

const KINDS = ['placement', 'practice', 'chapter_test', 'mock_exam', 'independent_check'];
const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Mã không hợp lệ, vui lòng chọn từ danh sách');

const createSchema = z.object({
  title: z.string().trim().min(1, 'Nhập tên đề bài').max(200),
  concept: objectId,
  questions: z.array(objectId).min(1, 'Đề bài cần ít nhất 1 câu hỏi'),
  passScore: z.number().int().min(0).max(100).optional(),
  timeLimitMinutes: z.number().int().min(0).optional(),
  kind: z.enum(KINDS).optional(),
  source: z.enum(['manual', 'ai', 'import']).optional(),
});

const updateSchema = z
  .object({
    title: z.string().trim().min(1, 'Nhập tên đề bài').max(200).optional(),
    questions: z.array(objectId).min(1, 'Đề bài cần ít nhất 1 câu hỏi').optional(),
    passScore: z.number().int().min(0).max(100).optional(),
    timeLimitMinutes: z.number().int().min(0).optional(),
    kind: z.enum(KINDS).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, { message: 'Cần ít nhất một trường để cập nhật' });

const updatePolicySchema = z.object({
  retryPolicy: z
    .object({
      maxAttempts: z.number().int().min(0).optional(),
      cooldownMinutes: z.number().int().min(0).optional(),
    })
    .optional(),
  showAnswersPolicy: z.enum(['after_submit', 'after_due', 'never']).optional(),
});

const updateStatusSchema = z.object({
  status: z.enum(['active', 'archived']),
});

const listQuerySchema = z.object({
  page: z.string().optional(),
  limit: z.string().optional(),
  concept: z.string().optional(),
  subjectId: z.string().optional(),
  kind: z.enum(KINDS).optional(),
  status: z.enum(['active', 'archived']).optional(),
});

const idParamsSchema = z.object({ id: z.string().min(1) });

const WEIGHT_SUM_EPSILON = 0.01;

const criterionSchema = z.object({
  name: z.string().min(1).max(200),
  // % of the rubric's totalPoints; all criteria in a rubric must sum to 100.
  weightPct: z.number().min(0.01).max(100),
  description: z.string().max(1000).optional(),
});

function weightsSumTo100(criteria) {
  const sum = criteria.reduce((s, c) => s + c.weightPct, 0);
  return Math.abs(sum - 100) <= WEIGHT_SUM_EPSILON;
}

const createRubricSchema = z
  .object({
    title: z.string().trim().min(1, 'Nhập tên rubric').max(200),
    concept: objectId,
    totalPoints: z.number().min(1).max(1000).optional(),
    criteria: z.array(criterionSchema).min(1, 'Rubric cần ít nhất 1 tiêu chí'),
    source: z.enum(['manual', 'ai', 'import']).optional(),
  })
  .refine((data) => weightsSumTo100(data.criteria), {
    message: 'Tổng trọng số (weightPct) của tiêu chí phải bằng 100',
    path: ['criteria'],
  });

const updateRubricSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    totalPoints: z.number().min(1).max(1000).optional(),
    criteria: z.array(criterionSchema).min(1).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, { message: 'Cần ít nhất một trường để cập nhật' })
  .refine((data) => !data.criteria || weightsSumTo100(data.criteria), {
    message: 'Tổng trọng số (weightPct) của tiêu chí phải bằng 100',
    path: ['criteria'],
  });

const updateRubricStatusSchema = z.object({ status: z.enum(['active', 'archived']) });

const listRubricsQuerySchema = z.object({
  page: z.string().optional(),
  limit: z.string().optional(),
  concept: z.string().optional(),
  status: z.enum(['active', 'archived']).optional(),
});

const importSchema = z.object({
  items: z.array(z.record(z.unknown())).min(1).max(500),
});

module.exports = {
  createSchema,
  updateSchema,
  updatePolicySchema,
  updateStatusSchema,
  listQuerySchema,
  idParamsSchema,
  createRubricSchema,
  updateRubricSchema,
  updateRubricStatusSchema,
  listRubricsQuerySchema,
  importSchema,
};
