// WP-06 (đặc tả v2.2 mục 9): gán `subjectId`/`scopeKnowledgeIds[]`/`examType`/`name` cho các
// PlanningGoal tạo trước khi các field này tồn tại. Idempotent: bỏ qua goal đã có subjectId.
//
// Usage: node scripts/backfill-goal-scope.js
const { connectDB, disconnectDB } = require('../src/config/db');
const PlanningGoal = require('../src/modules/planning/planning.goal.model');
const Concept = require('../src/modules/knowledge/knowledge.model');

const EXAM_TYPE_LABELS = { midterm: 'giữa kỳ', final: 'cuối kỳ', retake: 'thi lại', other: 'ôn thi' };

async function main() {
  await connectDB();

  const goals = await PlanningGoal.find({ subjectId: null, concept: { $ne: null } });
  let count = 0;

  for (const goal of goals) {
    goal.subjectId = goal.concept;
    goal.scopeKnowledgeIds = [goal.concept];
    goal.examType = goal.examType || 'other';

    // Nếu `title` hiện có khác tên sẽ tự sinh thì coi là tên tùy chỉnh, giữ nguyên không ghi đè.
    // eslint-disable-next-line no-await-in-loop
    const subject = await Concept.findById(goal.subjectId).select('name').lean();
    const subjectName = subject ? subject.name : 'môn học';
    const examLabel = goal.examName || EXAM_TYPE_LABELS[goal.examType] || EXAM_TYPE_LABELS.other;
    const score = goal.targetScore != null ? goal.targetScore : '?';
    const generatedName = `Chinh phục ${score} điểm ${subjectName} — ${examLabel}`;

    if (goal.title && goal.title !== generatedName) {
      goal.name = goal.title;
      goal.nameIsCustom = true;
    } else {
      goal.name = generatedName;
      goal.nameIsCustom = false;
    }

    // eslint-disable-next-line no-await-in-loop
    await goal.save();
    count += 1;
  }

  console.log(`+ Đã gán subjectId/scopeKnowledgeIds/name cho ${count} mục tiêu ôn thi.`);
  await disconnectDB();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
