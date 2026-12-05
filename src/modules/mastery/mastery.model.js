const mongoose = require('mongoose');
const softDeletePlugin = require('../../plugins/softDelete.plugin');
const auditPlugin = require('../../plugins/audit.plugin');

const historyEntrySchema = new mongoose.Schema(
  {
    score: { type: Number, required: true },
    level: { type: String, required: true },
    reason: {
      type: String,
      enum: ['initial_grading', 'regrade', 'placement_init', 'content_completed'],
      required: true,
    },
    // BR-38 evidence weights: w_loại_bài needs the assessment kind, w_mức_AI needs the AI help
    // level (0-4) for that attempt. Absent on non-evidence entries (content_completed).
    evidenceType: {
      type: String,
      enum: ['placement', 'practice', 'chapter_test', 'mock_exam', 'independent_check'],
      default: undefined,
    },
    // C1: 0 = không dùng AI; 1 = giải thích sau khi nộp; 2 = gợi ý/đáp án trước khi nộp.
    aiLevel: { type: Number, min: 0, max: 2, default: 0 },
    at: { type: Date, default: Date.now },
  },
  { _id: false },
);

const completedContentSchema = new mongoose.Schema(
  {
    contentRef: { type: String, required: true, trim: true, maxlength: 200 },
    completedAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

// Mastery is mostly derived data: written by assessment.service after grading, plus a couple of
// direct student actions (goal, marking content complete).
const masterySchema = new mongoose.Schema(
  {
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    concept: { type: mongoose.Schema.Types.ObjectId, ref: 'Concept', required: true },
    score: { type: Number, default: 0, min: 0, max: 100 },
    level: { type: String, enum: ['novice', 'developing', 'proficient', 'mastered'], default: 'novice' },
    // BR-39: Learning State machine (NOT_SEEN→LEARNING→PRACTICING→UNDERSTOOD→APPLIED, nhánh DECAY_RISK).
    // Không có bản ghi (chưa mở nội dung) tương đương NOT_SEEN; từ khi có bản ghi, trạng thái tối thiểu là LEARNING.
    learningState: {
      type: String,
      enum: ['LEARNING', 'PRACTICING', 'UNDERSTOOD', 'APPLIED', 'DECAY_RISK'],
      default: 'LEARNING',
    },
    attemptsCount: { type: Number, default: 0 },
    correctCount: { type: Number, default: 0 },
    lastAttemptAt: { type: Date, default: null },
    goalScore: { type: Number, min: 0, max: 100, default: null }, // UC-MST-06
    completedContent: { type: [completedContentSchema], default: [] }, // UC-MST-07
    history: { type: [historyEntrySchema], default: [] }, // UC-MST-05, UC-AP-MST-04
  },
  { timestamps: true, optimisticConcurrency: true },
);

masterySchema.plugin(softDeletePlugin);
masterySchema.plugin(auditPlugin);
masterySchema.index({ owner: 1, concept: 1 }, { unique: true });

module.exports = mongoose.model('MasteryItem', masterySchema);
