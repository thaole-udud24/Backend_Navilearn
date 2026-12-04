// C1: aiHelpLevel đổi ngữ nghĩa từ "loại tính năng AI" (0-4) sang "thời điểm dùng AI so với lúc
// nộp bài" (0/1/2). Các bản ghi cũ ở mức 3 hoặc 4 (essay_feedback/qa cũ) đều là AI dùng trước khi
// nộp nên chuyển về 2. Idempotent: chỉ sửa bản ghi còn > 2.
//
// Usage: node scripts/migrate-ai-help-level.js
const { connectDB, disconnectDB } = require('../src/config/db');
const AssessmentItem = require('../src/modules/assessment/assessment.model');
const MasteryItem = require('../src/modules/mastery/mastery.model');

async function main() {
  await connectDB();

  const attemptResult = await AssessmentItem.updateMany(
    { aiHelpLevel: { $gt: 2 } },
    { $set: { aiHelpLevel: 2 } },
  );
  console.log(`+ Đã sửa aiHelpLevel cho ${attemptResult.modifiedCount} bài làm.`);

  const masteryItems = await MasteryItem.find({ 'history.aiLevel': { $gt: 2 } });
  let historyCount = 0;
  for (const item of masteryItems) {
    for (const entry of item.history) {
      if (entry.aiLevel > 2) {
        entry.aiLevel = 2;
        historyCount += 1;
      }
    }
    // eslint-disable-next-line no-await-in-loop
    await item.save();
  }
  console.log(`+ Đã sửa aiLevel cho ${historyCount} bản ghi history Mastery.`);

  await disconnectDB();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
