const mongoose = require('mongoose');
const softDeletePlugin = require('../../plugins/softDelete.plugin');
const auditPlugin = require('../../plugins/audit.plugin');

const answerSchema = new mongoose.Schema(
  {
    question: { type: mongoose.Schema.Types.ObjectId, ref: 'QuestionItem', required: true },
    selectedOptionIndex: { type: Number, default: null },
    essayText: { type: String, trim: true, maxlength: 4000, default: '' },
    isCorrect: { type: Boolean, default: false },
    earnedPoints: { type: Number, default: 0 },
    feedback: { type: String, default: '' },
    flagged: { type: Boolean, default: false }, // UC-ASM-17: marked for review during the attempt
  },
  { _id: false },
);

const scoreHistoryEntrySchema = new mongoose.Schema(
  {
    score: { type: Number, required: true },
    reason: { type: String, enum: ['initial_grading', 'regrade'], required: true },
    changedBy: { type: String, default: null },
    at: { type: Date, default: Date.now },
  },
  { _id: false },
);

// One attempt of a student at an assessment config.
const assessmentSchema = new mongoose.Schema(
  {
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    assessmentConfig: { type: mongoose.Schema.Types.ObjectId, ref: 'AssessmentConfigItem', required: true },
    concept: { type: mongoose.Schema.Types.ObjectId, ref: 'Concept', required: true },
    // UC-ASM-13 retry-wrong-only attempts narrow grading to a subset of the config's questions.
    questionsOverride: { type: [mongoose.Schema.Types.ObjectId], ref: 'QuestionItem', default: [] },
    independentCheck: { type: Boolean, default: false }, // UC-ASM-12
    // Server-recorded AI assistance used by mastery weighting and dependency-risk detection.
    // C1: 0 = không dùng AI; 1 = giải thích sau khi nộp; 2 = gợi ý/đáp án trước khi nộp.
    aiHelpLevel: { type: Number, min: 0, max: 2, default: 0 },
    aiHelpCount: { type: Number, min: 0, default: 0 },
    aiHelpQuestionIds: {
      type: [mongoose.Schema.Types.ObjectId],
      ref: 'QuestionItem',
      default: [],
    },
    aiHelpRatio: { type: Number, min: 0, max: 1, default: 0 },
    verificationRequired: { type: Boolean, default: false },
    verificationAttempt: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AssessmentItem',
      default: null,
    },
    answers: { type: [answerSchema], default: [] },
    status: { type: String, enum: ['in_progress', 'submitted'], default: 'in_progress' },
    score: { type: Number, default: 0, min: 0, max: 100 },
    scoreHistory: { type: [scoreHistoryEntrySchema], default: [] }, // UC-ASM-06
    passed: { type: Boolean, default: false },
    startedAt: { type: Date, default: Date.now },
    submittedAt: { type: Date, default: null },
    // S12 "Mastery (đo được)": the concept's Mastery score right before/after this attempt's
    // evidence was applied (mastery.service.upsertForAttempt) — real snapshot, not a derived guess.
    masteryBefore: { type: Number, default: null },
    masteryAfter: { type: Number, default: null },
  },
  { timestamps: true },
);

assessmentSchema.plugin(softDeletePlugin);
assessmentSchema.plugin(auditPlugin);
assessmentSchema.index({ owner: 1, createdAt: -1 });
assessmentSchema.index({ owner: 1, concept: 1 });
assessmentSchema.index({ status: 1, submittedAt: -1 });

module.exports = mongoose.model('AssessmentItem', assessmentSchema);
