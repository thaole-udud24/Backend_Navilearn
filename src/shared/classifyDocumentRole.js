// WP-10 (BR-N08.1): đoán `documentRole` từ tiêu đề khi người tải lên không chọn — thay cho việc
// luôn mặc định SUPPLEMENT. Dựa trên từ khóa tiếng Việt/Anh thường gặp, KHÔNG gọi AI (rẻ, tức
// thời, không tốn hạn mức) — người dùng luôn sửa lại được, đây chỉ là gợi ý ban đầu (roleSource
// tương đương 'ai' trong đặc tả, dù không thực sự gọi mô hình AI).
const KEYWORD_RULES = [
  { role: 'SYLLABUS', patterns: [/đề cương/i, /syllabus/i, /outline/i] },
  // Kiểm tra ANSWER_KEY trước PAST_EXAM: "đáp án đề thi..." phải là đáp án, không phải đề thi.
  { role: 'ANSWER_KEY', patterns: [/đáp án/i, /answer.?key/i, /lời giải/i] },
  { role: 'PAST_EXAM', patterns: [/đề thi/i, /đề cũ/i, /past.?exam/i, /đề kiểm tra/i] },
  { role: 'SLIDES', patterns: [/slide/i, /bài giảng/i, /powerpoint/i, /\.ppt/i] },
  { role: 'EXERCISES', patterns: [/bài tập/i, /exercise/i, /workbook/i] },
  { role: 'TEXTBOOK', patterns: [/giáo trình/i, /textbook/i, /sách giáo khoa/i] },
];

function classifyDocumentRole(title) {
  const text = String(title || '');
  for (const { role, patterns } of KEYWORD_RULES) {
    if (patterns.some((p) => p.test(text))) return role;
  }
  return 'SUPPLEMENT';
}

module.exports = { classifyDocumentRole };
