const { z } = require('zod');

const objectId = z.string().regex(/^[a-f\d]{24}$/i);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
});
const rangeShape = { from: day, to: day, subjectId: objectId.optional() };
const validRange = (value) => {
  const span = Date.parse(`${value.to}T00:00:00.000Z`) - Date.parse(`${value.from}T00:00:00.000Z`);
  return span >= 0 && span < 366 * 86400000;
};
const rangeSchema = z.object(rangeShape).strict().refine(validRange, { message: 'Khoảng ngày phải từ 1 đến 366 ngày' });
const riskRangeSchema = z.object({ from: day, to: day }).strict().refine(validRange,
  { message: 'Khoảng ngày phải từ 1 đến 366 ngày' });
const comparisonSchema = z.object({
  from1: day, to1: day, from2: day, to2: day, subjectId: objectId.optional(),
  metric: z.enum(['registrations', 'activeUsers', 'subjectEnrollments', 'documentUploads', 'assessmentAttempts', 'feedbackReports']),
}).strict().refine((value) => validRange({ from: value.from1, to: value.to1 }) && validRange({ from: value.from2, to: value.to2 }),
  { message: 'Mỗi kỳ phải từ 1 đến 366 ngày' });
const createSchema = z.object({ title: z.string().trim().min(1).max(200), ...rangeShape }).strict()
  .refine(validRange, { message: 'Khoảng ngày phải từ 1 đến 366 ngày' });
const listSchema = z.object({ page: z.string().optional(), limit: z.string().optional() }).strict();
const idSchema = z.object({ id: objectId }).strict();
const exportSchema = z.object({ format: z.enum(['xlsx', 'pdf']) }).strict();

module.exports = { rangeSchema, riskRangeSchema, comparisonSchema, createSchema, listSchema, idSchema, exportSchema };
