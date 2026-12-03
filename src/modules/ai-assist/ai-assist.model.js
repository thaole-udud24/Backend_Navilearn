const mongoose = require('mongoose');
const softDeletePlugin = require('../../plugins/softDelete.plugin');
const auditPlugin = require('../../plugins/audit.plugin');

const sourceSchema = new mongoose.Schema(
  {
    concept: { type: mongoose.Schema.Types.ObjectId, ref: 'Concept' },
    label: { type: String, trim: true, maxlength: 200, default: '' },
    type: { type: String, enum: ['personal', 'shared'] },
    documentId: mongoose.Schema.Types.ObjectId,
    ordinal: Number,
    citationIndex: Number,
  },
  { _id: false },
);

// Audit log of every AI-assisted action (question generation, grading, Q&A, ...) for traceability.
const aiAssistLogSchema = new mongoose.Schema(
  {
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    concept: { type: mongoose.Schema.Types.ObjectId, ref: 'Concept', default: null },
    kind: {
      type: String,
      enum: [
        'generate_question',
        'practice_question',
        'grade_essay',
        'qa',
        'explain_wrong',
        'essay_feedback',
        'generate_plan',
        'generate_concept',
        'generate_template',
      ],
      required: true,
    },
    prompt: { type: String, required: true, maxlength: 4000 },
    // Required when the call succeeded; a failure log (errorCode set) has none.
    response: { type: String, maxlength: 4000, default: '' },
    sources: { type: [sourceSchema], default: [] },
    valid: { type: Boolean, default: true }, // UC-AP-AIA-04: format/answer check, for generated questions
    // Doc §3.0.2 point 11 "Lỗi thật": until now, a failed ai.ask() call (timeout, bad key, disabled
    // feature) threw before any AiAssistItem was ever created — so a failure was invisible to both
    // the student (fine, they got an error) and anyone auditing AI reliability later. Only the
    // content-generating flows (question/concept/template/plan) log failures this way.
    errorCode: { type: String, trim: true, maxlength: 100, default: null },
    approvedQuestion: { type: mongoose.Schema.Types.ObjectId, ref: 'QuestionItem', default: null },
    rating: { type: Number, min: 1, max: 5, default: null },
    ratingComment: { type: String, trim: true, maxlength: 1000, default: '' },
    reported: { type: Boolean, default: false },
    reportReason: { type: String, trim: true, maxlength: 1000, default: '' },
    reportedAt: { type: Date, default: null },
    reportStatus: { type: String, enum: ['open', 'resolved'], default: 'open' },
    resolutionNote: { type: String, trim: true, maxlength: 1000, default: '' },
    resolvedAt: { type: Date, default: null },
    resolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

aiAssistLogSchema.plugin(softDeletePlugin);
aiAssistLogSchema.plugin(auditPlugin);
aiAssistLogSchema.index({ owner: 1, createdAt: -1 });
aiAssistLogSchema.index({ reported: 1, reportStatus: 1, reportedAt: -1 });

module.exports = mongoose.model('AiAssistItem', aiAssistLogSchema);
