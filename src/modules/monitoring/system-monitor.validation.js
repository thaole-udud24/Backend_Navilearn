const { z } = require('zod');

const logQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  level: z.enum(['info', 'warn', 'error']).optional(),
  status: z.coerce.number().int().min(100).max(599).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
}).strict().refine((value) => !value.from || !value.to || value.from <= value.to, 'Khoảng ngày không hợp lệ');

const thresholdBody = z.object({
  errorRatePercent: z.number().min(0).max(100),
  maxP95LatencyMs: z.number().int().min(1).max(600000),
  maxMemoryMb: z.number().int().min(1).max(1048576),
}).strict();

const alertParams = z.object({ id: z.string().regex(/^[a-fA-F0-9]{24}$/) }).strict();

module.exports = { logQuery, thresholdBody, alertParams };
