const { classifyDocumentRole } = require('./classifyDocumentRole');

describe('classifyDocumentRole (WP-10 / BR-N08.1)', () => {
  it.each([
    ['Đề cương ôn thi Toán cao cấp', 'SYLLABUS'],
    ['Đề thi cuối kỳ 2023', 'PAST_EXAM'],
    ['Đáp án đề thi giữa kỳ', 'ANSWER_KEY'],
    ['Slide bài giảng chương 3', 'SLIDES'],
    ['Bài tập chương 1-5', 'EXERCISES'],
    ['Giáo trình Giải tích 1', 'TEXTBOOK'],
    ['Ghi chú cá nhân', 'SUPPLEMENT'],
  ])('classifies "%s" as %s', (title, expected) => {
    expect(classifyDocumentRole(title)).toBe(expected);
  });
});
