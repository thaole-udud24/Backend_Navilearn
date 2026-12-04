const { z } = require('zod');

const replanSchema = z.object({ planId: z.string().regex(/^[a-f\d]{24}$/i, 'ID không hợp lệ') });

module.exports = { replanSchema };
