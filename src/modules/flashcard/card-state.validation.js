const { z } = require('zod');

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'ID không hợp lệ');

const dueQuerySchema = z.object({
  deck: objectId.optional(),
  concept: objectId.optional(),
  subjectId: objectId.optional(),
  limit: z.string().optional(),
});

const statsQuerySchema = z.object({ deck: objectId.optional(), subjectId: objectId.optional() });

const cardIdParamsSchema = z.object({ cardId: objectId });

const reviewSchema = z.object({ grade: z.enum(['again', 'hard', 'good', 'easy']) });

const updateCardContentSchema = z
  .object({
    front: z.string().trim().min(1).max(1000).optional(),
    back: z.string().trim().min(1).max(1000).optional(),
  })
  .refine((data) => data.front !== undefined || data.back !== undefined, 'Cần ít nhất một trong front/back');

module.exports = {
  dueQuerySchema,
  statsQuerySchema,
  cardIdParamsSchema,
  reviewSchema,
  updateCardContentSchema,
};
