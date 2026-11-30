const { readFile } = require('node:fs/promises');
const yauzl = require('yauzl');
const { SaxesParser } = require('saxes');

const MAX_TEXT = 120_000;
const MAX_DOCX_XML_BYTES = 8 * 1024 * 1024;
const MAX_PDF_PAGES = 200;
const WORD_NAMESPACES = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);

async function readDocxText(buffer) {
  const archive = await yauzl.fromBufferPromise(buffer);
  try {
    for await (const entry of archive.eachEntry()) {
      if (entry.fileName !== 'word/document.xml') continue;
      if (entry.uncompressedSize > MAX_DOCX_XML_BYTES) {
        throw new Error('DOCX document body is too large to analyze');
      }

      const chunks = [];
      const stream = await archive.openReadStreamPromise(entry);
      for await (const chunk of stream) chunks.push(chunk);

      const parser = new SaxesParser({ xmlns: true });
      let text = '';
      let inText = false;
      parser.on('doctype', () => { throw new Error('Unexpected DOCTYPE in DOCX'); });
      parser.on('opentag', (tag) => {
        if (WORD_NAMESPACES.has(tag.uri) && tag.local === 't') inText = true;
        if (WORD_NAMESPACES.has(tag.uri) && ['br', 'tab'].includes(tag.local)) text += ' ';
      });
      parser.on('text', (value) => {
        if (inText && text.length < MAX_TEXT) text += value.slice(0, MAX_TEXT - text.length);
      });
      parser.on('closetag', (tag) => {
        if (WORD_NAMESPACES.has(tag.uri) && tag.local === 't') inText = false;
        if (WORD_NAMESPACES.has(tag.uri) && tag.local === 'p') text += '\n';
      });
      parser.write(Buffer.concat(chunks).toString('utf8')).close();
      return text;
    }
    throw new Error('DOCX document body was not found');
  } finally {
    archive.close();
  }
}

async function readPdfText(buffer) {
  const { PDFParse } = require('pdf-parse');
  const parser = new PDFParse({ data: buffer, isEvalSupported: false });
  try {
    const { pages } = await parser.getText({ first: MAX_PDF_PAGES });
    return pages.map((page) => page.text).join('\n');
  } finally {
    await parser.destroy();
  }
}

async function extractTextFromBuffer(buffer) {
  let content;
  if (buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    content = await readPdfText(buffer);
  } else if (buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
    content = await readDocxText(buffer);
  } else {
    throw new Error('Unsupported document format');
  }
  return content.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
}

async function extractDocumentText(filename) {
  return extractTextFromBuffer(await readFile(filename));
}

module.exports = { extractDocumentText, extractTextFromBuffer };
