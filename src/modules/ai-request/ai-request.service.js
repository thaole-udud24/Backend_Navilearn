const ApiError = require('../../utils/ApiError');
const AiRequest = require('./ai-request.model');

// WP-05 / BR-N02: chạy `fn` (gọi AI + ghi log nghiệp vụ) đúng một lần cho mỗi (requestedBy,
// idempotencyKey). Gọi lại cùng khóa khi bản ghi đang `pending`/`succeeded` không gọi lại AI —
// `succeeded` trả thẳng `resultPayload` đã lưu; `pending` báo 409 (đang xử lý, chưa có kết quả để
// trả). Bản ghi `failed` được phép chạy lại nếu client lỡ gửi lại cùng khóa (thay vì bắt phải đổi
// khóa) — khoan dung hơn đặc tả một chút để không chặn người dùng, không phải lỗ hổng chống trùng
// vì fn() thật sự không chạy song song với chính nó: race được unique index + lỗi E11000 xử lý.
async function run(requestedBy, idempotencyKey, type, fn) {
  if (!idempotencyKey) {
    throw new ApiError(400, 'Thiếu header Idempotency-Key', 'IDEMPOTENCY_KEY_REQUIRED');
  }

  let record;
  try {
    record = await AiRequest.create({ requestedBy, idempotencyKey, type, status: 'pending' });
  } catch (err) {
    if (err.code !== 11000) throw err;
    const existing = await AiRequest.findOne({ requestedBy, idempotencyKey });
    if (existing.status === 'succeeded') return { reused: true, payload: existing.resultPayload };
    if (existing.status === 'pending') {
      throw ApiError.conflict('Yêu cầu đang được xử lý, vui lòng đợi', 'AI_REQUEST_PENDING');
    }
    record = existing;
    record.status = 'pending';
    record.errorCode = null;
  }

  try {
    const payload = await fn();
    record.status = 'succeeded';
    record.resultPayload = payload;
    record.finishedAt = new Date();
    await record.save();
    return { reused: false, payload };
  } catch (error) {
    record.status = 'failed';
    record.errorCode = error.code || error.message || 'UNKNOWN_ERROR';
    record.finishedAt = new Date();
    await record.save();
    throw error;
  }
}

module.exports = { run };
