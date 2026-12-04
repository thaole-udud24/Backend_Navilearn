const ApiError = require('../../utils/ApiError');
const { parsePagination, buildMeta } = require('../../utils/pagination');
const BusinessRule = require('./business-rule.model');

const DEFAULT_RULES = [
  {
    ruleCode: 'BR-15',
    name: 'Ngưỡng AI_Help_Ratio kích hoạt kiểm chứng độc lập',
    category: 'AI',
    value: 0.7,
    defaultValue: 0.7,
    unit: 'tỷ lệ (0-1)',
    description:
      'Nếu tỷ lệ trợ giúp từ AI vượt ngưỡng này trong lượt làm bài, sinh viên bắt buộc làm bài kiểm chứng độc lập.',
    isActive: true,
  },
  {
    ruleCode: 'BR-17-FALLING-BEHIND',
    name: 'Ngưỡng trễ tiến độ (chặng so với kế hoạch)',
    category: 'RISK',
    value: 15,
    defaultValue: 15,
    unit: '%',
    description:
      'Chênh lệch tối thiểu (điểm %) giữa tiến độ dự kiến theo lịch và tiến độ thực tế hoàn thành của một chặng để hệ thống sinh Cảnh báo rủi ro (N9, BR-13).',
    isActive: true,
  },
  {
    ruleCode: 'BR-17-RETENTION-RISK',
    name: 'Ngưỡng phát hiện Retention Risk (nguy cơ quên kiến thức)',
    category: 'RISK',
    value: 14,
    defaultValue: 14,
    unit: 'ngày',
    description:
      'Số ngày không ôn tập lại một khái niệm dẫn tới nguy cơ rơi vào trạng thái DECAY_RISK (dùng cả cho hiển thị Learning State và Cảnh báo rủi ro N9).',
    isActive: true,
  },
  {
    ruleCode: 'BR-17-PREREQUISITE',
    name: 'Ngưỡng Mastery tiên quyết tối thiểu (Prerequisite Collapse)',
    category: 'RISK',
    value: 50,
    defaultValue: 50,
    unit: '%',
    description: 'Mức Mastery tối thiểu của kiến thức tiên quyết trước khi bắt đầu học kiến thức phụ thuộc.',
    isActive: true,
  },
  {
    ruleCode: 'BR-16-INTERVALS',
    name: 'Chu kỳ ôn tập ngắt quãng (Spaced Repetition)',
    category: 'REVISION',
    value: [1, 3, 7, 14, 30],
    defaultValue: [1, 3, 7, 14, 30],
    unit: 'ngày',
    description: 'Các mốc thời gian cách quãng để hệ thống tự động lên lịch nhắc sinh viên ôn tập lại.',
    isActive: true,
  },
  {
    ruleCode: 'BR-05-MASTERY-THRESHOLD',
    name: 'Ngưỡng chuyển trạng thái UNDERSTOOD',
    category: 'MASTERY',
    value: 80,
    defaultValue: 80,
    unit: '%',
    // [CHƯA WIRE] Chờ module Learning State (BR-39 thật: NOT_SEEN→LEARNING→PRACTICING→UNDERSTOOD→APPLIED)
    // được xây; hiện chưa có code nào đọc rule này, sửa giá trị ở đây chưa có tác dụng.
    description:
      'Mức điểm Mastery cần đạt được để kiến thức chuyển từ PRACTICING sang UNDERSTOOD. (Chưa áp dụng - chờ module Learning State)',
    isActive: true,
  },
  {
    ruleCode: 'BR-12-NBA-WEIGHTS',
    name: 'Trọng số thuật toán Next Best Action',
    category: 'MASTERY',
    value: { urgency: 0.4, weakness: 0.35, prerequisite: 0.25 },
    defaultValue: { urgency: 0.4, weakness: 0.35, prerequisite: 0.25 },
    unit: 'tỷ trọng',
    description: 'Trọng số ưu tiên đề xuất hoạt động học tập tiếp theo.',
    isActive: true,
  },
  {
    // Lưu ý: đây KHÔNG phải BR-39 chính thức trong BRD (BR-39 thật là state machine Learning State
    // NOT_SEEN→LEARNING→PRACTICING→UNDERSTOOD→APPLIED, chưa được xây). 3 rule MST-LEVEL-* này chỉ
    // là ngưỡng nội bộ cho chỉ số "level" (novice/developing/proficient/mastered) của mastery.service.js.
    ruleCode: 'MST-LEVEL-DEVELOPING',
    name: 'Ngưỡng Mastery level DEVELOPING (nội bộ, không phải BR-39)',
    category: 'MASTERY',
    value: 40,
    defaultValue: 40,
    unit: '%',
    description:
      'Điểm Mastery tối thiểu để đạt level developing (chỉ số nội bộ, không thuộc Learning State BR-39 trong BRD).',
    isActive: true,
  },
  {
    ruleCode: 'MST-LEVEL-PROFICIENT',
    name: 'Ngưỡng Mastery level PROFICIENT (nội bộ, không phải BR-39)',
    category: 'MASTERY',
    value: 70,
    defaultValue: 70,
    unit: '%',
    description:
      'Điểm Mastery tối thiểu để đạt level proficient (chỉ số nội bộ, không thuộc Learning State BR-39 trong BRD).',
    isActive: true,
  },
  {
    ruleCode: 'MST-LEVEL-MASTERED',
    name: 'Ngưỡng Mastery level MASTERED (nội bộ, không phải BR-39)',
    category: 'MASTERY',
    value: 90,
    defaultValue: 90,
    unit: '%',
    description:
      'Điểm Mastery tối thiểu để đạt level mastered (chỉ số nội bộ, không thuộc Learning State BR-39 trong BRD).',
    isActive: true,
  },
  // WP-04 (đặc tả v2.2 mục 7): tham số cho engine lập kế hoạch/đề xuất/thích ứng. Giá trị đánh dấu
  // "(giả định)" trong đặc tả — dùng mặc định ở đây cho tới khi BA có dữ liệu thực để chỉnh.
  {
    ruleCode: 'PLN-PROPOSAL-TEMPLATE-COVERAGE-MIN',
    name: 'Độ phủ phạm vi tối thiểu để dùng mẫu làm khung (giả định)',
    category: 'PLANNING',
    value: 70,
    defaultValue: 70,
    unit: '%',
    description: 'BR-N04.2: nếu mẫu đã publish phủ từ % này trở lên phạm vi mục tiêu thì dùng làm khung đề xuất.',
    isActive: true,
  },
  {
    ruleCode: 'PLN-PROPOSAL-EXPIRE-DAYS',
    name: 'Số ngày hết hạn đề xuất chưa phản hồi (giả định)',
    category: 'PLANNING',
    value: 7,
    defaultValue: 7,
    unit: 'ngày',
    description: 'BR-N05.3: đề xuất (lộ trình + kế hoạch) chưa xác nhận/từ chối quá số ngày này tự chuyển expired.',
    isActive: true,
  },
  {
    ruleCode: 'PLN-SCHEDULE-PROPOSAL-REMINDER-MIN',
    name: 'Nhắc trong ứng dụng sau khi tạo đề xuất',
    category: 'PLANNING',
    value: 5,
    defaultValue: 5,
    unit: 'phút',
    description: 'BR-54: giữ nguyên từ v2.1 — đề xuất chưa phản hồi sau số phút này được nhắc trong ứng dụng.',
    isActive: true,
  },
  {
    ruleCode: 'PLN-PROPOSAL-REMINDER-PUSH-HOURS',
    name: 'Nhắc đẩy thông báo sau khi tạo đề xuất (giả định)',
    category: 'PLANNING',
    value: 24,
    defaultValue: 24,
    unit: 'giờ',
    description: 'BR-N05.4: đề xuất chưa phản hồi sau số giờ này được đẩy thông báo (ngoài nhắc trong ứng dụng).',
    isActive: true,
  },
  {
    ruleCode: 'PLN-REJECT-TOO-HEAVY-BUDGET-CUT-PCT',
    name: 'Mức hạ quỹ khi tạo lại sau khi từ chối "quá nặng" (giả định)',
    category: 'PLANNING',
    value: 20,
    defaultValue: 20,
    unit: '%',
    description: 'BR-N05.2: khi sinh viên từ chối đề xuất với lý do too_heavy, hạ quỹ thời gian dự kiến % này rồi lập lại.',
    isActive: true,
  },
  {
    ruleCode: 'PLN-ADAPTIVE-CHECKPOINT-HOUR-LOCAL',
    name: 'Giờ chạy đánh giá thích ứng cuối ngày (giả định)',
    category: 'PLANNING',
    value: 22,
    defaultValue: 22,
    unit: 'giờ (0-23, giờ địa phương sinh viên)',
    description: 'BR-N06.1: thời điểm trong ngày engine thích ứng chạy đánh giá checkpoint, một lần/ngày/mục tiêu.',
    isActive: true,
  },
  {
    ruleCode: 'PLN-RESCHEDULE-MAX-SHIFT-DAYS',
    name: 'Số ngày dời tối đa mỗi buổi khi tự áp dụng reschedule (giả định)',
    category: 'PLANNING',
    value: 7,
    defaultValue: 7,
    unit: 'ngày',
    description: 'BR-N06.2: cấp reschedule chỉ được tự áp dụng nếu mỗi session dời không quá số ngày này.',
    isActive: true,
  },
  {
    ruleCode: 'PLN-RESCHEDULE-UNDO-HOURS',
    name: 'Thời hạn hoàn tác sau khi tự dời lịch (giả định)',
    category: 'PLANNING',
    value: 24,
    defaultValue: 24,
    unit: 'giờ',
    description: 'BR-N06.3: sinh viên có thể hoàn tác một lần tự-áp-dụng reschedule trong vòng số giờ này.',
    isActive: true,
  },
  {
    ruleCode: 'AI-REQUEST-FAILED-TTL-DAYS',
    name: 'TTL bản ghi AiRequest lỗi',
    category: 'AI',
    value: 30,
    defaultValue: 30,
    unit: 'ngày',
    description: 'Đặc tả v2.2 §2.6: bản ghi AiRequest trạng thái failed bị xóa sau số ngày này.',
    isActive: true,
  },
  {
    ruleCode: 'AI-DAILY-REQUEST-LIMIT',
    name: 'Hạn mức gọi AI mỗi ngày mỗi người dùng (giả định — audit không nêu giá trị thật)',
    category: 'AI',
    value: 50,
    defaultValue: 50,
    unit: 'lượt/ngày',
    description: 'v2.1 mục 3.0.2: hạn mức gọi AI mỗi ngày; audit không tìm thấy giá trị cấu hình thật, dùng mặc định tạm.',
    isActive: true,
  },
  {
    ruleCode: 'MASTERY-AI-HELP-WEIGHT',
    name: 'Trọng số bằng chứng theo mức AI-help (giả định)',
    category: 'MASTERY',
    value: [1.0, 0.7, 0.3],
    defaultValue: [1.0, 0.7, 0.3],
    unit: 'hệ số theo aiHelpLevel 0/1/2',
    description: 'BR-N07.3: trọng số bằng chứng Mastery theo aiHelpLevel 0 (không dùng AI) / 1 (giải thích sau nộp) / 2 (gợi ý trước khi nộp).',
    isActive: true,
  },
  {
    ruleCode: 'CARD-LEECH-THRESHOLD',
    name: 'Ngưỡng leech (số lần quên liên tiếp trước khi treo thẻ)',
    category: 'REVISION',
    value: 8,
    defaultValue: 8,
    unit: 'lần quên liên tiếp',
    description: 'BR-N11.1: thẻ ghi nhớ bị treo (suspended) sau số lần "Quên" liên tiếp này. Trước đây là hằng số LEECH_LAPSES cố định trong card-state.service.js.',
    isActive: true,
  },
];

// Fallback dùng khi chưa có DB hoặc cho unit test không muốn hit DB (BR-38/BR-39).
const DEFAULT_THRESHOLDS = {
  'mastery.developing': 40,
  'mastery.proficient': 70,
  'mastery.mastered': 90,
};

const THRESHOLD_RULE_CODES = {
  'mastery.developing': 'MST-LEVEL-DEVELOPING',
  'mastery.proficient': 'MST-LEVEL-PROFICIENT',
  'mastery.mastered': 'MST-LEVEL-MASTERED',
};

// UC-BRL-10: merges configured rule values over the defaults so callers always get a complete map.
async function getThresholds() {
  await ensureDefaultRules();
  const codes = Object.values(THRESHOLD_RULE_CODES);
  const rows = await BusinessRule.find({ ruleCode: { $in: codes } });
  const byCode = Object.fromEntries(rows.map((r) => [r.ruleCode, r.value]));
  const result = { ...DEFAULT_THRESHOLDS };
  for (const [key, code] of Object.entries(THRESHOLD_RULE_CODES)) {
    if (byCode[code] !== undefined) result[key] = byCode[code];
  }
  return result;
}

// B14: ngưỡng cảnh báo rủi ro (N9) — reuses the RISK-category BR-17 rules above, plus the MASTERY
// "mastery yếu" threshold (same number the Learning-State display already uses for the 'developing'
// cutoff — one real threshold, read for two purposes, instead of a duplicate rule).
const RISK_THRESHOLD_RULE_CODES = {
  'risk.fallingBehindPercent': 'BR-17-FALLING-BEHIND',
  'risk.decayDays': 'BR-17-RETENTION-RISK',
};
const DEFAULT_RISK_THRESHOLDS = { 'risk.fallingBehindPercent': 15, 'risk.decayDays': 14 };

async function getRiskThresholds() {
  await ensureDefaultRules();
  const codes = Object.values(RISK_THRESHOLD_RULE_CODES);
  const rows = await BusinessRule.find({ ruleCode: { $in: codes } });
  const byCode = Object.fromEntries(rows.map((r) => [r.ruleCode, r.value]));
  const result = { ...DEFAULT_RISK_THRESHOLDS };
  for (const [key, code] of Object.entries(RISK_THRESHOLD_RULE_CODES)) {
    if (byCode[code] !== undefined) result[key] = byCode[code];
  }
  const mastery = await getThresholds();
  result['risk.weakMasteryPercent'] = mastery['mastery.developing'];
  return result;
}

// WP-04 (đặc tả v2.2 mục 7): tham số engine lập kế hoạch/đề xuất/thích ứng + flashcard, một chỗ
// đọc duy nhất với giá trị mặc định khi DB thiếu rule — cùng pattern getThresholds/getRiskThresholds.
const PLANNING_PARAM_RULE_CODES = {
  'proposal.template_coverage_min': 'PLN-PROPOSAL-TEMPLATE-COVERAGE-MIN',
  'proposal.expire_days': 'PLN-PROPOSAL-EXPIRE-DAYS',
  'schedule.proposal_reminder_min': 'PLN-SCHEDULE-PROPOSAL-REMINDER-MIN',
  'proposal.reminder_push_hours': 'PLN-PROPOSAL-REMINDER-PUSH-HOURS',
  'reject.too_heavy_budget_cut_pct': 'PLN-REJECT-TOO-HEAVY-BUDGET-CUT-PCT',
  'adaptive.checkpoint_hour_local': 'PLN-ADAPTIVE-CHECKPOINT-HOUR-LOCAL',
  'reschedule.max_shift_days': 'PLN-RESCHEDULE-MAX-SHIFT-DAYS',
  'reschedule.undo_hours': 'PLN-RESCHEDULE-UNDO-HOURS',
  'ai.request_failed_ttl_days': 'AI-REQUEST-FAILED-TTL-DAYS',
  'ai.daily_request_limit': 'AI-DAILY-REQUEST-LIMIT',
  'mastery.ai_help_weight': 'MASTERY-AI-HELP-WEIGHT',
  'card.leech_threshold': 'CARD-LEECH-THRESHOLD',
};
const DEFAULT_PLANNING_PARAMS = {
  'proposal.template_coverage_min': 70,
  'proposal.expire_days': 7,
  'schedule.proposal_reminder_min': 5,
  'proposal.reminder_push_hours': 24,
  'reject.too_heavy_budget_cut_pct': 20,
  'adaptive.checkpoint_hour_local': 22,
  'reschedule.max_shift_days': 7,
  'reschedule.undo_hours': 24,
  'ai.request_failed_ttl_days': 30,
  'ai.daily_request_limit': 50,
  'mastery.ai_help_weight': [1.0, 0.7, 0.3],
  'card.leech_threshold': 8,
};

async function getPlanningParams() {
  await ensureDefaultRules();
  const codes = Object.values(PLANNING_PARAM_RULE_CODES);
  const rows = await BusinessRule.find({ ruleCode: { $in: codes } });
  const byCode = Object.fromEntries(rows.map((r) => [r.ruleCode, r.value]));
  const result = { ...DEFAULT_PLANNING_PARAMS };
  for (const [key, code] of Object.entries(PLANNING_PARAM_RULE_CODES)) {
    if (byCode[code] !== undefined) result[key] = byCode[code];
  }
  return result;
}

// default rule if not exist in db — upserted per ruleCode (not just "collection empty") so a rule
// added to DEFAULT_RULES after the DB was first seeded still gets created instead of 404ing forever.
// Each upsert is atomic on the unique ruleCode index, so concurrent calls (e.g. several endpoints
// hit on one page load) can't race into an E11000 duplicate-key error the way a find-then-insertMany
// check would.
async function ensureDefaultRules() {
  await BusinessRule.bulkWrite(
    DEFAULT_RULES.map((rule) => ({
      updateOne: {
        filter: { ruleCode: rule.ruleCode },
        update: { $setOnInsert: rule },
        upsert: true,
      },
    })),
    { ordered: false },
  );
}

async function listAll(query) {
  await ensureDefaultRules();

  const { page, limit, skip } = parsePagination(query);
  const filter = {};

  if (query.category) {
    filter.category = query.category;
  }
  if (query.isActive !== undefined) {
    filter.isActive = query.isActive === 'true';
  }
  if (query.search) {
    filter.$or = [
      { ruleCode: { $regex: query.search, $options: 'i' } },
      { name: { $regex: query.search, $options: 'i' } },
    ];
  }
  const [items, total] = await Promise.all([
    BusinessRule.find(filter).sort({ ruleCode: 1 }).skip(skip).limit(limit),
    BusinessRule.countDocuments(filter),
  ]);
  return { items, meta: buildMeta(page, limit, total) };
}

async function getById(id) {
  const item = await BusinessRule.findById(id);
  if (!item) throw ApiError.notFound('Business rule not found');
  return item;
}

async function getByCode(ruleCode) {
  await ensureDefaultRules();
  const item = await BusinessRule.findOne({ ruleCode: ruleCode.toUpperCase() });
  if (!item) throw ApiError.notFound(`Business rule ${ruleCode} not found`);
  return item;
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

const RULE_VALIDATORS = {
  'BR-15': (v) => (isNum(v) && v > 0 && v <= 1) || 'Ngưỡng AI_Help_Ratio phải trong (0, 1]',
  'BR-17-FALLING-BEHIND': (v) => (isNum(v) && v > 0 && v <= 100) || 'Phải trong khoảng (0, 100]',
  'BR-17-RETENTION-RISK': (v) => (Number.isInteger(v) && v >= 1) || 'Phải là số nguyên >= 1',
  'BR-17-PREREQUISITE': (v) => (isNum(v) && v >= 0 && v <= 100) || 'Phải trong khoảng 0-100',
  'BR-05-MASTERY-THRESHOLD': (v) => (isNum(v) && v >= 0 && v <= 100) || 'Phải trong khoảng 0-100',
  'MST-LEVEL-DEVELOPING': (v) => (isNum(v) && v >= 0 && v <= 100) || 'Phải trong khoảng 0-100',
  'MST-LEVEL-PROFICIENT': (v) => (isNum(v) && v >= 0 && v <= 100) || 'Phải trong khoảng 0-100',
  'MST-LEVEL-MASTERED': (v) => (isNum(v) && v >= 0 && v <= 100) || 'Phải trong khoảng 0-100',
  'BR-16-INTERVALS': (v) =>
    (Array.isArray(v) &&
      v.length > 0 &&
      v.every((n) => Number.isInteger(n) && n > 0) &&
      v.every((n, i) => i === 0 || n > v[i - 1])) ||
    'Phải là mảng số nguyên dương tăng dần',
  'PLN-PROPOSAL-TEMPLATE-COVERAGE-MIN': (v) => (isNum(v) && v >= 0 && v <= 100) || 'Phải trong khoảng 0-100',
  'PLN-PROPOSAL-EXPIRE-DAYS': (v) => (Number.isInteger(v) && v >= 1) || 'Phải là số nguyên >= 1',
  'PLN-SCHEDULE-PROPOSAL-REMINDER-MIN': (v) => (Number.isInteger(v) && v >= 1) || 'Phải là số nguyên >= 1',
  'PLN-PROPOSAL-REMINDER-PUSH-HOURS': (v) => (Number.isInteger(v) && v >= 1) || 'Phải là số nguyên >= 1',
  'PLN-REJECT-TOO-HEAVY-BUDGET-CUT-PCT': (v) => (isNum(v) && v >= 0 && v <= 100) || 'Phải trong khoảng 0-100',
  'PLN-ADAPTIVE-CHECKPOINT-HOUR-LOCAL': (v) => (Number.isInteger(v) && v >= 0 && v <= 23) || 'Phải là số nguyên 0-23',
  'PLN-RESCHEDULE-MAX-SHIFT-DAYS': (v) => (Number.isInteger(v) && v >= 1) || 'Phải là số nguyên >= 1',
  'PLN-RESCHEDULE-UNDO-HOURS': (v) => (Number.isInteger(v) && v >= 1) || 'Phải là số nguyên >= 1',
  'AI-REQUEST-FAILED-TTL-DAYS': (v) => (Number.isInteger(v) && v >= 1) || 'Phải là số nguyên >= 1',
  'AI-DAILY-REQUEST-LIMIT': (v) => (Number.isInteger(v) && v >= 1) || 'Phải là số nguyên >= 1',
  'MASTERY-AI-HELP-WEIGHT': (v) =>
    (Array.isArray(v) && v.length === 3 && v.every((n) => isNum(n) && n >= 0 && n <= 1)) ||
    'Phải là mảng 3 số trong [0, 1] (mức aiHelpLevel 0/1/2)',
  'CARD-LEECH-THRESHOLD': (v) => (Number.isInteger(v) && v >= 1) || 'Phải là số nguyên >= 1',
  'BR-12-NBA-WEIGHTS': (v) => {
    if (!v || typeof v !== 'object') return 'Phải là object trọng số';
    const keys = ['urgency', 'weakness', 'prerequisite'];
    if (!keys.every((k) => isNum(v[k]) && v[k] >= 0)) return 'Thiếu hoặc sai trọng số';
    const sum = keys.reduce((s, k) => s + v[k], 0);
    return Math.abs(sum - 1) < 1e-6 || 'Tổng trọng số phải bằng 1';
  },
};

function assertValidValue(ruleCode, value, defaultValue) {
  const check = RULE_VALIDATORS[ruleCode];
  if (check) {
    const result = check(value);
    if (result !== true) {
      throw ApiError.badRequest(result, 'INVALID_RULE_VALUE', [{ field: 'value', message: result }]);
    }
    return;
  }
  // BR-51: rule không nằm trong danh mục chuẩn (do admin tự tạo) vẫn phải có biên tối thiểu -
  // không được rỗng, và nếu đã có defaultValue thì value mới phải cùng kiểu dữ liệu.
  if (value === undefined || value === null || value === '') {
    throw ApiError.badRequest('Giá trị không được để trống', 'INVALID_RULE_VALUE', [
      { field: 'value', message: 'Giá trị không được để trống' },
    ]);
  }
  if (defaultValue !== undefined && typeof value !== typeof defaultValue) {
    throw ApiError.badRequest('Giá trị phải cùng kiểu dữ liệu với giá trị mặc định', 'INVALID_RULE_VALUE', [
      { field: 'value', message: 'Sai kiểu dữ liệu' },
    ]);
  }
}

async function create(requesterId, data) {
  const existing = await BusinessRule.findOne({ ruleCode: data.ruleCode.toUpperCase() });
  if (existing) throw ApiError.conflict('Mã quy tắc đã tồn tại trong hệ thống', 'RULE_CODE_EXISTS');

  assertValidValue(data.ruleCode.toUpperCase(), data.value, data.defaultValue);

  const item = await BusinessRule.create({
    ...data,
    defaultValue: data.defaultValue !== undefined ? data.defaultValue : data.value,
    createdBy: requesterId,
    updatedBy: requesterId,
  });
  return item;
}

async function update(id, data, requesterId) {
  const item = await BusinessRule.findById(id);
  if (!item) throw ApiError.notFound('Business rule not found');
  if (data.value !== undefined) assertValidValue(item.ruleCode, data.value, item.defaultValue);

  const oldValue = item.value;
  const isValueChanged = data.value !== undefined && JSON.stringify(data.value) !== JSON.stringify(oldValue);

  if (isValueChanged) {
    item.history.unshift({
      oldValue,
      newValue: data.value,
      changedBy: requesterId,
      reason: data.reason || 'Cập nhật giá trị quy tắc',
      changedAt: new Date(),
    });
    item.value = data.value;
  }
  if (data.name !== undefined) item.name = data.name;
  if (data.description !== undefined) item.description = data.description;
  if (data.unit !== undefined) item.unit = data.unit;
  if (data.isActive !== undefined) item.isActive = data.isActive;

  item.updatedBy = requesterId;
  await item.save();
  return item;
}

async function resetToDefault(id, requesterId, reason) {
  const item = await BusinessRule.findById(id);
  if (!item) throw ApiError.notFound('Business rule not found');
  if (JSON.stringify(item.value) === JSON.stringify(item.defaultValue)) return item;

  const oldValue = item.value;
  item.history.unshift({
    oldValue,
    newValue: item.defaultValue,
    changedBy: requesterId,
    reason: reason || 'Reset giá trị quy tắc về mặc định',
    changedAt: new Date(),
  });

  item.value = item.defaultValue;
  item.updatedBy = requesterId;
  await item.save();
  return item;
}

async function getHistory(id) {
  const item = await BusinessRule.findById(id).populate('history.changedBy', 'fullName email');
  if (!item) throw ApiError.notFound('Business rule not found');
  return item.history;
}

// A16: các quy tắc chuẩn trong DEFAULT_RULES tự tạo lại qua ensureDefaultRules() ở lần đọc kế
// tiếp nếu bị xóa — xóa không có tác dụng thật, nên chặn hẳn và hướng người dùng sang "Khôi phục mặc định".
const DEFAULT_RULE_CODES = new Set(DEFAULT_RULES.map((r) => r.ruleCode));

async function remove(id, requesterId) {
  const item = await BusinessRule.findById(id);
  if (!item) throw ApiError.notFound('Business rule not found');
  if (DEFAULT_RULE_CODES.has(item.ruleCode)) {
    throw ApiError.conflict(
      'Đây là quy tắc chuẩn của hệ thống, không được phép xóa. Bạn có thể khôi phục về mặc định',
      'DEFAULT_RULE_PROTECTED',
    );
  }
  item.updatedBy = requesterId;
  await item.softDelete();
}

async function exportRules() {
  await ensureDefaultRules();
  const rules = await BusinessRule.find({}).sort({ ruleCode: 1 }).lean();
  const header = ['ruleCode', 'name', 'category', 'value', 'defaultValue', 'unit', 'isActive'];
  const esc = (v) => `"${String(typeof v === 'object' ? JSON.stringify(v) : (v ?? '')).replace(/"/g, '""')}"`;
  const rows = rules.map((r) => header.map((h) => esc(r[h])).join(','));
  return '\uFEFF' + [header.join(','), ...rows].join('\n'); // BOM để Excel đọc đúng tiếng Việt
}

async function simulate({ ruleCode, value }) {
  const rule = await getByCode(ruleCode);
  assertValidValue(rule.ruleCode, value, rule.defaultValue);
  const changed = JSON.stringify(rule.value) !== JSON.stringify(value);
  return {
    ruleCode: rule.ruleCode,
    name: rule.name,
    currentValue: rule.value,
    draftValue: value,
    changed,
    unit: rule.unit,
    // chưa lưu gì vào DB; phần tác động cụ thể bổ sung sau khi module RSK/REV/ADP có hàm đánh giá
    note: changed ? 'Giá trị nháp khác giá trị hiện hành, chưa được áp dụng.' : 'Không có thay đổi.',
  };
}

module.exports = {
  listAll,
  getById,
  getByCode,
  create,
  update,
  resetToDefault,
  getHistory,
  remove,
  exportRules,
  simulate,
  ensureDefaultRules,
  assertValidValue,
  getThresholds,
  DEFAULT_THRESHOLDS,
  getRiskThresholds,
  DEFAULT_RISK_THRESHOLDS,
  RISK_THRESHOLD_RULE_CODES,
  getPlanningParams,
  DEFAULT_PLANNING_PARAMS,
  PLANNING_PARAM_RULE_CODES,
};
