const { z } = require('zod');

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}).strict();
const idParams = z.object({ id: z.string().regex(/^[a-fA-F0-9]{24}$/) }).strict();
const policyBody = z.object({
  retentionDays: z.number().int().min(1).max(3650),
  systemLogRetentionDays: z.number().int().min(1).max(3650),
  automaticEnabled: z.boolean(),
  intervalHours: z.number().int().min(1).max(168),
}).strict();

module.exports = { listQuery, idParams, policyBody };
