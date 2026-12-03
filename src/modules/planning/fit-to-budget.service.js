// WP-09 (đặc tả v2.2 BR-N03): hàm THUẦN, xác định, KHÔNG gọi AI — cùng đầu vào luôn ra cùng đầu
// ra (AC-09). Co giãn danh sách mục theo quỹ thời gian: loại `extended` trước, rồi `standard`;
// trong cùng tier loại từ cuối lên đầu (seq lớn trước); `core` không bao giờ bị loại tự động.
//
// item: { seq, priorityTier: 'core'|'standard'|'extended', estMinutes, title? }
// budget: { studyDays, minutesPerDay }
const TIER_DROP_ORDER = ['extended', 'standard'];

function fitToBudget(items, budget) {
  const totalBudgetMinutes = Math.max(0, (budget?.studyDays ?? 0) * (budget?.minutesPerDay ?? 0));
  const sorted = [...items].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  const kept = new Map(sorted.map((item) => [item.seq, item]));
  const fitLog = [];

  const totalMinutesOf = (map) => [...map.values()].reduce((sum, i) => sum + (i.estMinutes ?? 0), 0);

  for (const tier of TIER_DROP_ORDER) {
    if (totalMinutesOf(kept) <= totalBudgetMinutes) break;
    // Loại từ cuối lộ trình lên đầu (seq lớn trước) trong cùng tier.
    const candidates = [...kept.values()].filter((i) => i.priorityTier === tier).sort((a, b) => b.seq - a.seq);
    for (const item of candidates) {
      if (totalMinutesOf(kept) <= totalBudgetMinutes) break;
      kept.delete(item.seq);
      fitLog.push({
        itemSeq: item.seq,
        action: 'dropped',
        reason: `Vượt quỹ thời gian — loại mục mức ${tier} (seq ${item.seq}) để vừa ${budget.studyDays}×${budget.minutesPerDay} phút`,
      });
    }
  }

  const coreMinutes = [...kept.values()]
    .filter((i) => i.priorityTier === 'core')
    .reduce((sum, i) => sum + (i.estMinutes ?? 0), 0);
  const keptMinutes = totalMinutesOf(kept);

  // Ngưỡng đèn khả thi theo v2.1 mục 4.4 — chưa có số thật trong tài liệu đã đọc, dùng mốc hợp lý:
  // red khi core một mình đã vượt quỹ; yellow khi vẫn còn phải cắt standard/extended; green khi vừa đủ.
  let feasibility = 'green';
  if (coreMinutes > totalBudgetMinutes) feasibility = 'red';
  else if (fitLog.length > 0) feasibility = 'yellow';

  const missingMinutes = Math.max(0, coreMinutes - totalBudgetMinutes);

  return {
    items: sorted.filter((i) => kept.has(i.seq)),
    fitLog,
    feasibility,
    totalBudgetMinutes,
    keptMinutes,
    missingMinutes,
  };
}

module.exports = { fitToBudget };
