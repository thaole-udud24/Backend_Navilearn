// WP-01 hotfix (ISS-11, kế hoạch sửa v2.2): gán `seq` cho các PlanningItem tạo trước khi field này
// tồn tại, theo thứ tự `startAt` tại thời điểm chạy (đúng hành vi khóa/mở chặng cũ, giữ nguyên
// không đổi cho sinh viên đang học). Idempotent: chạy lại nhiều lần cho cùng dữ liệu không đổi kết
// quả — chỉ gán cho session còn `seq: null`, bỏ qua plan đã đủ seq.
//
// Usage: node scripts/backfill-session-seq.js
const { connectDB, disconnectDB } = require('../src/config/db');
const PlanningItem = require('../src/modules/planning/planning.model');

async function main() {
  await connectDB();

  const plans = await PlanningItem.find({});
  let planCount = 0;
  let sessionCount = 0;

  for (const plan of plans) {
    const missing = plan.sessions.filter((s) => s.seq == null);
    if (missing.length === 0) continue; // đã backfill hoặc đã có seq đủ từ khi tạo

    // Sắp theo startAt hiện tại — đúng thứ tự khóa/mở chặng mà sinh viên đang thấy trước khi sửa.
    const ordered = [...plan.sessions].sort((a, b) => new Date(a.startAt) - new Date(b.startAt));
    ordered.forEach((s, idx) => {
      s.seq = idx + 1;
    });

    await plan.save();
    planCount += 1;
    sessionCount += missing.length;
  }

  console.log(`+ Đã gán seq cho ${sessionCount} buổi học trong ${planCount} kế hoạch.`);
  await disconnectDB();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
