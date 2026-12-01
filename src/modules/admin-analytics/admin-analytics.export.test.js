const ExcelJS = require('exceljs');
const { execFileSync } = require('node:child_process');
const { toExcel } = require('./admin-analytics.export');

const report = {
  title: 'Báo cáo môn Toán',
  createdAt: new Date('2026-12-02T02:00:00Z'),
  filters: { from: '2026-11-01', to: '2026-11-30' },
  snapshot: {
    users: { byRole: { student: 7, admin: 1 }, registrations: 2, activeUsers: 5 },
    subjects: { enrollments: 3, personalDocuments: 1, sharedDocuments: 2,
      bySubject: [{ name: 'Toán học', enrollments: 3 }] },
    assessments: { totalAttempts: 9, passed: 6, averageScore: 72.5,
      byKind: [{ kind: 'practice', attempts: 9 }] },
    mastery: { total: 5, averageScore: 62, distribution: { 0: 1, 60: 4 } },
    support: { feedbackReports: 1, aiAnswerReports: 2, questionIssueReports: 3 },
  },
};

describe('BE-ARP-11/12 exports', () => {
  it('produces a real XLSX workbook with the saved data', async () => {
    const buffer = await toExcel(report);
    expect(Buffer.from(buffer).subarray(0, 2).toString()).toBe('PK');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    expect(workbook.worksheets).toHaveLength(5);
    expect(workbook.getWorksheet('Môn và tài liệu').getCell('B6').value).toBe(3);
    expect(workbook.getWorksheet('Môn và tài liệu').getCell('B9').value).toBe(3);
  });

  it('produces a PDF with an embedded Unicode font', async () => {
    const script = `const { toPdf } = require('./src/modules/admin-analytics/admin-analytics.export');
      toPdf(JSON.parse(process.argv[1])).then((buffer) => process.stdout.write(buffer.toString('base64')));`;
    const buffer = Buffer.from(execFileSync(process.execPath, ['-e', script, JSON.stringify(report)],
      { cwd: process.cwd(), maxBuffer: 10 * 1024 * 1024 }).toString(), 'base64');
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
    expect(buffer.length).toBeGreaterThan(5000);
  });

  it('includes recorded risk groups in new saved reports', async () => {
    const withRisk = { ...report, snapshot: { ...report.snapshot,
      risk: { firstRecordedDay: '2026-11-01', latest: { atRiskStudents: 3 }, partialDays: 0,
        byTypeStudentDays: { mastery: 5 } } } };
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await toExcel(withRisk));
    expect(workbook.getWorksheet('Rủi ro học tập').getCell('B9').value).toBe(5);
  });
});
