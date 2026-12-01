const path = require('node:path');
const ExcelJS = require('exceljs');

const fontPath = path.join(__dirname, 'NotoSans-Regular.ttf');
const number = (value) => Number(value || 0).toLocaleString('vi-VN');

function sections(report) {
  const data = report.snapshot;
  return [
    { name: 'Người dùng', rows: [
      ['Tài khoản học sinh', data.users.byRole.student || 0],
      ['Tài khoản quản trị', data.users.byRole.admin || 0],
      ['Đăng ký trong kỳ', data.users.registrations],
      ['Người dùng đăng nhập trong kỳ', data.users.activeUsers],
    ] },
    { name: 'Môn và tài liệu', rows: [
      ['Lượt đăng ký môn', data.subjects.enrollments],
      ['Tài liệu cá nhân tải lên', data.subjects.personalDocuments],
      ['Tài liệu chia sẻ tải lên', data.subjects.sharedDocuments],
      ...data.subjects.bySubject.map((row) => [`Môn: ${row.name}`, row.enrollments]),
    ] },
    { name: 'Luyện tập', rows: [
      ['Lượt nộp bài', data.assessments.totalAttempts],
      ['Lượt đạt', data.assessments.passed],
      ['Điểm trung bình', data.assessments.averageScore],
      ...data.assessments.byKind.map((row) => [`Loại: ${row.kind}`, row.attempts]),
    ] },
    { name: 'Mastery hiện tại', rows: [
      ['Số bản ghi', data.mastery.total], ['Điểm trung bình', data.mastery.averageScore],
      ...Object.entries(data.mastery.distribution).map(([bucket, count]) => [`Mức ${bucket}`, count]),
    ] },
    ...(data.risk ? [{ name: 'Rủi ro học tập', rows: [
      ['Ngày đầu có dữ liệu', data.risk.firstRecordedDay || 'Chưa có'],
      ['Số ngày quét chưa đầy đủ', data.risk.partialDays],
      ['Học viên có nguy cơ ở ngày mới nhất', data.risk.latest?.atRiskStudents || 0],
      ...Object.entries(data.risk.byTypeStudentDays).map(([type, count]) => [`Nhóm ${type} (học viên-ngày)`, count]),
    ] }] : []),
    { name: 'Hỗ trợ và phản hồi', rows: [
      ['Phản hồi người dùng', data.support.feedbackReports],
      ['Báo cáo câu trả lời AI', data.support.aiAnswerReports],
      ['Báo lỗi câu hỏi', data.support.questionIssueReports],
    ] },
  ];
}

async function toExcel(report) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'NaviLearn';
  for (const section of sections(report)) {
    const sheet = workbook.addWorksheet(section.name);
    sheet.columns = [{ header: 'Chỉ số', key: 'label', width: 42 }, { header: 'Giá trị', key: 'value', width: 20 }];
    sheet.getRow(1).font = { bold: true };
    sheet.addRow({ label: 'Báo cáo', value: report.title });
    sheet.addRow({ label: 'Từ ngày UTC', value: report.filters.from });
    sheet.addRow({ label: 'Đến ngày UTC', value: report.filters.to });
    sheet.addRow({ label: 'Mã môn (nếu lọc)', value: report.filters.subjectId ? String(report.filters.subjectId) : 'Tất cả' });
    for (const [label, value] of section.rows) sheet.addRow({ label, value });
    sheet.autoFilter = { from: 'A1', to: `B${sheet.rowCount}` };
  }
  return workbook.xlsx.writeBuffer();
}

async function toPdf(report) {
  const PDFDocument = require('pdfkit');
  const doc = new PDFDocument({ size: 'A4', margin: 48 });
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  doc.font(fontPath).fontSize(17).text(report.title);
  doc.moveDown(0.3).fontSize(10).text(`Kỳ UTC: ${report.filters.from} đến ${report.filters.to}`);
  doc.text(`Môn: ${report.filters.subjectId ? String(report.filters.subjectId) : 'Tất cả'}`);
  doc.text(`Tạo lúc: ${new Date(report.createdAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}`);
  doc.moveDown();
  for (const section of sections(report)) {
    if (doc.y > 690) doc.addPage();
    doc.fontSize(13).text(section.name, { underline: true });
    doc.moveDown(0.3).fontSize(10);
    for (const [label, value] of section.rows) {
      if (doc.y > 745) doc.addPage();
      doc.text(`${label}: ${typeof value === 'number' ? number(value) : value}`, { width: 500 });
    }
    doc.moveDown();
  }
  doc.end();
  return done;
}

module.exports = { toExcel, toPdf };
