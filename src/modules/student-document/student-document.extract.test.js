const { execFileSync } = require('node:child_process');
const { extractTextFromBuffer } = require('./student-document.extract');

// A minimal ZIP containing WordprocessingML with two paragraphs and an escaped ampersand.
const wordDocument = Buffer.from(
  'UEsDBBQAAAAIAB0EgV10VGMaiwAAANYAAAARAAAAd29yZC9kb2N1bWVudC54bWxtj8EKAjEMRH+l7MGjWTx4qHXBn/DebetuYdOEtFL9e1tBBPHyhjCZDDFVe3J3DKmoB24p63oe1lJYA2S3BrR5TxxS824kaEsbZYFK4lnIhZxjWnCDwzgeAW1Mw2Sqnsk/u3KHdJTpsi1hFqt2Fvmk2iWJLW6ge53yJv/GrsEVEpXZ/t+GTxt8P5leUEsBAhQAFAAAAAgAHQSBXXRUYxqLAAAA1gAAABEAAAAAAAAAAAAAAAAAAAAAAHdvcmQvZG9jdW1lbnQueG1sUEsFBgAAAAABAAEAPwAAALoAAAAAAA==',
  'base64',
);

function makePdf(pageStream) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${pageStream.length} >>\nstream\n${pageStream}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, '0');
  });
  const crossReference = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map((n) => `${n} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n${crossReference}\n%%EOF\n`;
  return Buffer.from(pdf);
}

// PDF.js imports its ESM worker dynamically. Exercise it in the same Node
// runtime as the server, outside Jest's CommonJS VM.
function extractPdfInNode(pdf) {
  const script = `
    const { readFileSync } = require('node:fs');
    const { extractTextFromBuffer } = require(process.argv[1]);
    extractTextFromBuffer(readFileSync(0)).then(
      (text) => process.stdout.write(JSON.stringify(text)),
      (error) => { console.error(error); process.exitCode = 1; },
    );
  `;
  const output = execFileSync(process.execPath, ['-e', script, require.resolve('./student-document.extract')], {
    input: pdf,
    encoding: 'utf8',
    timeout: 10_000,
  });
  return JSON.parse(output);
}

describe('document text extraction', () => {
  it('reads DOCX paragraphs and decodes XML text', async () => {
    await expect(extractTextFromBuffer(wordDocument)).resolves.toBe('Algebra & matrices Vector spaces');
  });

  it('extracts text from a PDF page', () => {
    const pdf = makePdf('BT /F1 12 Tf 72 720 Td (Algebra and matrices) Tj ET');
    expect(extractPdfInNode(pdf)).toBe('Algebra and matrices');
  });

  it('returns empty text for PDF pages without text', () => {
    expect(extractPdfInNode(makePdf('q Q'))).toBe('');
  });
});
