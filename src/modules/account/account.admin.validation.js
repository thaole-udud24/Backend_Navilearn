const { z } = require('zod');
const { ROLES } = require('../../shared/roles');
const { MAX_LIMIT } = require('../../utils/pagination');
const { passwordField, emailField } = require('./account.auth.validation');

const roleEnum = z.enum(Object.values(ROLES));
const positiveInteger = z.string().trim().regex(/^\d+$/).refine((value) => Number.isSafeInteger(Number(value)) && Number(value) > 0);
const pagination = {
  page: positiveInteger.refine((value) => (Number(value) - 1) <= Math.floor(Number.MAX_SAFE_INTEGER / MAX_LIMIT)).optional(),
  limit: positiveInteger.optional(),
};

const listQuerySchema = z.object({
  ...pagination,
  search: z.string().trim().max(100).optional(),
  role: roleEnum.optional(),
  status: z.enum(['active', 'locked', 'unverified']).optional(),
});

const idParamsSchema = z.object({
  id: z.string().regex(/^[a-f\d]{24}$/i, 'ID không hợp lệ'),
});

const createUserSchema = z.object({
  email: emailField,
  fullName: z.string().trim().min(1).max(100),
  role: roleEnum.default(ROLES.STUDENT),
  password: passwordField,
});

const updateUserSchema = z
  .object({
    email: emailField,
    fullName: z.string().trim().min(1).max(100),
    role: roleEnum,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Cần ít nhất một trường để cập nhật' });

const lockSchema = z.object({
  reason: z.string().trim().min(1, 'Lý do khóa không được để trống').max(500),
});

const auditQuerySchema = z.object({
  ...pagination,
  action: z.string().trim().max(60).optional(),
});

module.exports = {
  listQuerySchema,
  idParamsSchema,
  createUserSchema,
  updateUserSchema,
  lockSchema,
  auditQuerySchema,
};
