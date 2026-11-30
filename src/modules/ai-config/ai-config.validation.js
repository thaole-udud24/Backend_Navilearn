const { z } = require('zod');
const { FEATURE_KEYS } = require('./ai-config.features');

const createSchema = z.object({
  title: z.string().min(1).max(200),
  content: z.string().min(1).max(2000),
});

const updateStatusSchema = z.object({
  status: z.enum(['open', 'in_progress', 'resolved']),
});

const listQuerySchema = z.object({
  page: z.string().optional(),
  limit: z.string().optional(),
  status: z.enum(['open', 'in_progress', 'resolved']).optional(),
});

const idParamsSchema = z.object({ id: z.string().min(1) });
const featureParamsSchema = z.object({ feature: z.enum(FEATURE_KEYS) }).strict();
const toggleFeatureSchema = z.object({ enabled: z.boolean() }).strict();
const testCurrentConfigSchema = z.object({ question: z.string().trim().min(1).max(2000) }).strict();

const updateCurrentConfigSchema = z
  .object({
    model: z
      .string()
      .trim()
      .min(3)
      .max(100)
      .regex(/^[a-zA-Z0-9._-]+$/)
      .optional(),
    limits: z
      .object({
        maxPromptChars: z.number().int().min(100).max(100000).nullable().optional(),
        maxOutputTokensPerRequest: z.number().int().min(1).max(8192).nullable().optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.model !== undefined ||
      data.limits?.maxPromptChars !== undefined ||
      data.limits?.maxOutputTokensPerRequest !== undefined,
    { message: 'Cần ít nhất một giá trị để cập nhật' },
  );

module.exports = {
  createSchema,
  updateStatusSchema,
  listQuerySchema,
  idParamsSchema,
  featureParamsSchema,
  toggleFeatureSchema,
  testCurrentConfigSchema,
  updateCurrentConfigSchema,
};
