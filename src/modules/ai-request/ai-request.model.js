const mongoose = require('mongoose');

// WP-05 / đặc tả v2.2 §2.6: cơ chế chống trùng + truy vết DUY NHẤT cho mọi lời gọi AI do người
// dùng kích hoạt (thay cache in-memory + cửa sổ thời gian). Lược giản so với đặc tả đầy đủ (bỏ
// `stats`/`configSnapshot`/`sourceRefs`/`attemptId`/TTL job — "hạn chế phần không cần thiết" theo
// yêu cầu): `resultPayload` lưu thẳng response đã trả cho lần gọi thành công, để lần gọi lại cùng
// khóa trả lại y nguyên mà không cần join ngược qua AiAssistItem/Plan.
const aiRequestSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: [
        'generate_question',
        'practice_question',
        'generate_concept',
        'generate_template',
        'generate_plan',
        'knowledge_proposal',
        'build_proposal',
      ],
      required: true,
    },
    requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    idempotencyKey: { type: String, required: true, trim: true, maxlength: 200 },
    status: { type: String, enum: ['pending', 'succeeded', 'failed'], default: 'pending' },
    errorCode: { type: String, trim: true, maxlength: 100, default: null },
    resultPayload: { type: mongoose.Schema.Types.Mixed, default: null },
    finishedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// Phạm vi khóa theo người dùng (BR-N02.2): hai người dùng khác nhau cùng khóa là hai yêu cầu khác nhau.
aiRequestSchema.index({ requestedBy: 1, idempotencyKey: 1 }, { unique: true });

module.exports = mongoose.model('AiRequest', aiRequestSchema);
