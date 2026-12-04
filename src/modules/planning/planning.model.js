const mongoose = require('mongoose');
const softDeletePlugin = require('../../plugins/softDelete.plugin');
const auditPlugin = require('../../plugins/audit.plugin');

// Study plan (PLN-01/02). Student-created plans are 'active'; ADP-generated ones start as 'proposed' (BR-37/BR-54).
const sessionSchema = new mongoose.Schema({
  concept: { type: mongoose.Schema.Types.ObjectId, ref: 'Concept', required: true },
  // WP-01 hotfix (ISS-11): stage order/lock state must come from this, not `startAt` — rescheduling
  // a session must never change which stage is "current" for any other session. Assigned once at
  // creation time (see planning.service.create/addSession) and never changed afterwards; a plan
  // created before this field existed has `seq: null` on every session until backfilled (see
  // scripts/backfill-session-seq.js) — stageStatusMap() falls back to `startAt` ordering for those.
  seq: { type: Number, default: null },
  startAt: { type: Date, required: true },
  durationMin: { type: Number, required: true, min: 5, max: 480 },
  status: { type: String, enum: ['planned', 'done', 'missed', 'cancelled'], default: 'planned' },
  // Stage name (copied from the plan-template step on apply, or set by hand for a manual session).
  // Optional at the schema level so sessions created before this field existed still read fine.
  title: { type: String, trim: true, maxlength: 150 },
  // Chapter grouping copied from the plan-template step on apply — display-only, matches
  // plan-template.model.js's own stepSchema.chapterTitle comment.
  chapterTitle: { type: String, trim: true, maxlength: 150, default: '' },
  // "Sau buổi này bạn có thể…" — copied from the template step, read-only for the student.
  objectives: { type: [String], default: [], validate: (v) => v.length <= 6 },
  note: { type: String, trim: true, maxlength: 1000 },
  // UC-PLN-TPL-03: carried over from a plan-template step (or set by hand) so a session can be a
  // real mini-lesson — theory to read, then a short quiz before it can be marked done.
  theoryContent: { type: String, trim: true, maxlength: 8000, default: '' },
  questions: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'QuestionItem' }], default: [] },
  // Gate: a session that carries questions can't be marked done until its quiz is passed (see
  // planning.service.updateSession / submitSessionQuiz).
  quizPassed: { type: Boolean, default: false },
  // Traceability link back to LessonItem when created from a template step or manual lesson pick.
  lessonId: { type: mongoose.Schema.Types.ObjectId, ref: 'LessonItem', default: null },
  // Synced bookmark toggle on LearningRoadmap StageInspectorPanel.
  bookmarked: { type: Boolean, default: false },
});

const planSchema = new mongoose.Schema(
  {
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    status: {
      type: String,
      // WP-12: + 'rejected' (BR-N05.2) và 'expired' (BR-N05.3) cho vòng đời đề xuất đầy đủ.
      enum: ['proposed', 'active', 'superseded', 'paused', 'rejected', 'expired'],
      default: 'active',
    },
    // Which exam goal this plan serves (PATH_INSTANCE.goal_id in the business doc's data model,
    // §2) — direct link instead of the old "session.concept === goal.concept" heuristic, which broke
    // whenever a student had 2+ goals on related subjects. Nullable/optional: plans created before
    // this field existed have no goal and keep working (coverage just can't be computed for them).
    goal: { type: mongoose.Schema.Types.ObjectId, ref: 'PlanningGoal', default: null },
    replaces: { type: mongoose.Schema.Types.ObjectId, ref: 'PlanningItem', default: null },
    reason: { type: String, trim: true, maxlength: 500 }, // why ADP proposed this plan (UC-ADP-03)
    // WP-12 (đặc tả v2.2 §2.4, BR-N05): vòng đời đề xuất đầy đủ.
    rejectReason: {
      type: String,
      enum: ['too_heavy', 'too_little_time', 'wrong_scope', 'other', null],
      default: null,
    },
    rejectNote: { type: String, trim: true, maxlength: 1000, default: null },
    // Đặt khi tạo plan `proposed` (= now + proposal.expire_days); job nền chuyển `expired` khi quá hạn.
    expiresAt: { type: Date, default: null },
    lastReminderAt: { type: Date, default: null },
    // WP-14 (BR-N06.2/3): cấp `reschedule` (chỉ đổi startAt) được tự áp dụng thay vì chờ xác nhận;
    // sinh viên có `undoUntil` để hoàn tác một lần.
    autoApplied: { type: Boolean, default: false },
    undoUntil: { type: Date, default: null },
    // Trạng thái trước khi tự áp dụng — dùng để hoàn tác (snapshot sessions của plan TRƯỚC khi dời).
    undoSnapshot: { type: [sessionSchema], default: undefined },

    // WP-09/12 (BR-N03.7): đèn khả thi quỹ thời gian, tính lúc tạo đề xuất bằng fitToBudget() —
    // trước đây chỉ có ở plan-template preview(), chưa port sang Plan thật (PROP-17).
    feasibility: { type: String, enum: ['green', 'yellow', 'red', null], default: null },
    // A12: khi đèn đỏ, sinh viên phải tick "Tôi hiểu rủi ro" trước khi xác nhận (xem confirm()).
    acceptRisk: { type: Boolean, default: false },
    fitLog: {
      type: [{ itemSeq: Number, action: String, reason: String }],
      default: undefined,
    },

    sessions: { type: [sessionSchema], default: [] },
  },
  { timestamps: true },
);

planSchema.plugin(softDeletePlugin);
planSchema.plugin(auditPlugin);
planSchema.index({ owner: 1, createdAt: -1 });

module.exports = mongoose.model('PlanningItem', planSchema);
