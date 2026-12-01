const yauzl = require('yauzl');
const { SaxesParser } = require('saxes');
const ApiError = require('../../utils/ApiError');

const ENTRY_LIMIT = 4 * 1024 * 1024;

function xmlParser() {
  const parser = new SaxesParser({ xmlns: true });
  parser.on('doctype', () => { throw new Error('External XML definitions are unsupported'); });
  return parser;
}

function sharedStrings(xml) {
  if (!xml) return [];
  const strings = [];
  const parser = xmlParser();
  let value = '';
  let reading = false;
  parser.on('opentag', ({ local }) => {
    if (local === 'si') value = '';
    if (local === 't') reading = true;
  });
  parser.on('text', (text) => { if (reading) value += text; });
  parser.on('closetag', ({ local }) => {
    if (local === 't') reading = false;
    if (local === 'si') strings.push(value);
  });
  parser.write(xml).close();
  return strings;
}

function worksheet(xml, strings) {
  const parser = xmlParser();
  const rows = [];
  let row = {};
  let cell = '';
  let value = '';
  let type = '';
  let reading = false;
  parser.on('opentag', ({ local, attributes }) => {
    if (local === 'row') row = {};
    if (local === 'c') {
      cell = attributes.r?.value.match(/^[A-Z]{1,3}\d+$/)?.[0].replace(/\d+$/, '') ?? '';
      type = attributes.t?.value;
      value = '';
    }
    if (local === 'v' || local === 't') reading = true;
  });
  parser.on('text', (text) => { if (reading) value += text; });
  parser.on('closetag', ({ local }) => {
    if (local === 'v' || local === 't') reading = false;
    if (local === 'c' && cell) row[cell] = (type === 's' ? strings[Number(value)] ?? '' : value).trim();
    if (local === 'row' && Object.values(row).some(Boolean)) {
      if (rows.length >= 501) throw new Error('Too many rows');
      rows.push(row);
    }
  });
  parser.write(xml).close();
  const [headers, ...records] = rows;
  if (!headers) return [];
  const allowed = new Set(['key', 'parent', 'name', 'description', 'order', 'prerequisites', 'related']);
  const selected = Object.entries(headers).filter(([, name]) => allowed.has(name));
  return records.map((record) => Object.fromEntries(selected.map(([column, name]) => [name, record[column] ?? ''])));
}

async function readXlsx(buffer) {
  try {
    const zip = await yauzl.fromBufferPromise(buffer);
    const files = new Map();
    try {
      for await (const entry of zip.eachEntry()) {
        if (!['xl/worksheets/sheet1.xml', 'xl/sharedStrings.xml'].includes(entry.fileName)) continue;
        if (entry.uncompressedSize > ENTRY_LIMIT) throw new Error('Spreadsheet XML is too large');
        const stream = await zip.openReadStreamPromise(entry);
        const parts = [];
        for await (const chunk of stream) parts.push(chunk);
        files.set(entry.fileName, Buffer.concat(parts).toString('utf8'));
      }
    } finally {
      zip.close();
    }
    const firstSheet = files.get('xl/worksheets/sheet1.xml');
    if (!firstSheet) throw new Error('The first worksheet is missing');
    return worksheet(firstSheet, sharedStrings(files.get('xl/sharedStrings.xml')));
  } catch {
    throw ApiError.badRequest('Không đọc được tệp XLSX. Đặt dữ liệu ở trang tính đầu tiên, tối đa 500 dòng.');
  }
}

module.exports = { readXlsx };
