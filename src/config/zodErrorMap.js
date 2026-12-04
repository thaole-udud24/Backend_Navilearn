const { z } = require('zod');

// Zod's built-in issue messages (required field, too short/long, wrong type...) are English and
// identical for every schema in the app — this is what made every validation failure surface to
// students/admins as the same generic "Validation failed" with no usable detail. A schema's own
// `.refine(fn, 'message')`/`.regex(re, 'message')` custom message always wins over this map, so
// existing Vietnamese custom messages are untouched; this only covers the defaults Zod itself picks.
function vietnameseErrorMap(issue, ctx) {
  switch (issue.code) {
    case z.ZodIssueCode.invalid_type:
      if (issue.received === 'undefined') return { message: 'Bắt buộc nhập' };
      return { message: `Kiểu dữ liệu không hợp lệ (cần ${issue.expected})` };
    case z.ZodIssueCode.invalid_string:
      if (issue.validation === 'email') return { message: 'Email không hợp lệ' };
      if (issue.validation === 'url') return { message: 'Đường dẫn không hợp lệ' };
      if (issue.validation === 'uuid') return { message: 'Giá trị không hợp lệ' };
      return { message: 'Định dạng không hợp lệ' };
    case z.ZodIssueCode.too_small:
      if (issue.type === 'string') return { message: `Phải có ít nhất ${issue.minimum} ký tự` };
      if (issue.type === 'array') return { message: `Phải có ít nhất ${issue.minimum} mục` };
      if (issue.type === 'number') return { message: `Phải lớn hơn hoặc bằng ${issue.minimum}` };
      if (issue.type === 'date') return { message: 'Ngày không hợp lệ' };
      return { message: 'Giá trị quá nhỏ' };
    case z.ZodIssueCode.too_big:
      if (issue.type === 'string') return { message: `Không được vượt quá ${issue.maximum} ký tự` };
      if (issue.type === 'array') return { message: `Không được vượt quá ${issue.maximum} mục` };
      if (issue.type === 'number') return { message: `Phải nhỏ hơn hoặc bằng ${issue.maximum}` };
      return { message: 'Giá trị quá lớn' };
    case z.ZodIssueCode.invalid_enum_value:
      return { message: `Giá trị không hợp lệ — chỉ nhận: ${issue.options.join(', ')}` };
    case z.ZodIssueCode.invalid_date:
      return { message: 'Ngày không hợp lệ' };
    case z.ZodIssueCode.unrecognized_keys:
      return { message: `Trường không hợp lệ: ${issue.keys.join(', ')}` };
    default:
      // 'custom' (a .refine()'s own message) and anything else keep Zod's own default.
      return { message: ctx.defaultError };
  }
}

z.setErrorMap(vietnameseErrorMap);
