// Файлы для анализа в чате: CSV/TSV/TXT и XLSX (первый лист) разбираются в браузере.
// AI получает блок <file>: столбцы, точные итоги по числовым столбцам и строки данных (сколько влезет).
// Чистые функции (parseCSV, decodeText, tableToPayload) тестируются в Node: tests/files.test.mjs.

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_PAYLOAD = 24000;     // символов файла в сообщении к AI
export const ACCEPT = '.csv,.tsv,.txt,.md,.json,.xlsx';

export class FileError extends Error {}

/* ---------- Текст: UTF-8, а если не получилось — Windows-1251 (выгрузки из русского Excel) ---------- */
export function decodeText(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('windows-1251').decode(bytes);
  }
}

/* ---------- CSV ---------- */
// Разделитель — тот, что чаще всего встречается в первых строках вне кавычек
function detectDelimiter(text) {
  const sample = text.split(/\r?\n/).slice(0, 5).join('\n').replace(/"[^"]*"/g, '');
  const counts = [',', ';', '\t', '|'].map(d => [d, sample.split(d).length - 1]);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] ? counts[0][0] : ',';
}

export function parseCSV(text, delimiter = detectDelimiter(text)) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.map(r => r.map(c => c.trim())).filter(r => r.some(Boolean));
}

/* ---------- XLSX: ZIP + XML, распаковка встроенным DecompressionStream ---------- */
async function unzip(buf) {
  const view = new DataView(buf);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new FileError('Файл повреждён или это не XLSX');
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const entries = new Map();
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const method = view.getUint16(p + 10, true);
    const size = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true), extraLen = view.getUint16(p + 30, true), commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(buf, p + 46, nameLen));
    entries.set(name, { method, size, local });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return async name => {
    const e = entries.get(name);
    if (!e) return null;
    const start = e.local + 30 + view.getUint16(e.local + 26, true) + view.getUint16(e.local + 28, true);
    const data = new Uint8Array(buf, start, e.size);
    if (e.method === 0) return dec.decode(data);
    if (e.method !== 8) throw new FileError('Неподдерживаемое сжатие в XLSX');
    if (typeof DecompressionStream === 'undefined') throw new FileError('Браузер не умеет открывать XLSX — сохраните таблицу как CSV');
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return await new Response(stream).text();
  };
}

const xmlDecode = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
const textOf = xml => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => xmlDecode(m[1])).join('');
const colIndex = ref => [...ref.replace(/\d+/g, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

export async function parseXLSX(buf) {
  const read = await unzip(buf);
  // Первый лист по порядку в книге (а не по имени файла)
  const workbook = await read('xl/workbook.xml') || '';
  const rels = await read('xl/_rels/workbook.xml.rels') || '';
  const firstSheet = workbook.match(/<sheet\b[^>]*>/)?.[0] || '';
  const sheetName = xmlDecode(firstSheet.match(/name="([^"]*)"/)?.[1] || '');
  const rid = firstSheet.match(/r:id="([^"]+)"/)?.[1];
  const target = rid && rels.match(new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*>`))?.[0].match(/Target="([^"]+)"/)?.[1];
  const path = target ? (target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`) : 'xl/worksheets/sheet1.xml';
  const sheet = await read(path) || await read('xl/worksheets/sheet1.xml');
  if (!sheet) throw new FileError('В книге нет листов с данными');
  const sst = await read('xl/sharedStrings.xml');
  const strings = sst ? [...sst.matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => textOf(m[1])) : [];
  const rows = [];
  for (const rm of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1], inner = cm[2] || '';
      const ref = attrs.match(/r="([A-Z]+\d+)"/)?.[1];
      const type = attrs.match(/t="([^"]+)"/)?.[1];
      const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let value = '';
      if (type === 's') value = strings[+v] ?? '';
      else if (type === 'inlineStr') value = textOf(inner);
      else if (type === 'b') value = v === '1' ? 'TRUE' : 'FALSE';
      else if (v !== undefined) value = xmlDecode(v);
      const i = ref ? colIndex(ref) : row.length;
      while (row.length < i) row.push('');
      row[i] = value.trim();
    }
    if (row.some(Boolean)) rows.push(row);
  }
  return { rows, sheetName };
}

/* ---------- Числа и итоги ---------- */
// «1 234,5», «12 345 сум», «$1,200.50», «3,4 %» → число; иначе null
export function toNumber(raw) {
  let s = String(raw ?? '').trim();
  if (!s || /[a-zа-яё]{3,}/i.test(s.replace(/сум|uzs|usd|руб/gi, ''))) return null;
  s = s.replace(/сум|uzs|usd|руб|[$€₽%\s  ]/gi, '');
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');      // 1,200.50
  else if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.'); // 1.200,50
  else s = s.replace(',', '.');
  if (!/^-?\d*\.?\d+(e[-+]?\d+)?$/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// \b в JS не работает с кириллицей — граница слова задана явно
const TOTAL_ROW = /^(итого|всего|total|grand total|summary|jami|жами)(?=$|[\s:.,])/i;
const fmtN = n => new Intl.NumberFormat('ru-RU', { maximumFractionDigits: Math.abs(n) >= 100 ? 0 : 2 }).format(n).replace(/[\u00a0\u202f]/g, ' ');
const csvCell = c => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c);

// Таблица → текст для AI. Первая строка — заголовки (если похожа на них).
export function tableToPayload(rows, { name, sheetName = '', limit = MAX_PAYLOAD } = {}) {
  if (!rows.length) throw new FileError('В файле нет данных');
  const width = Math.min(Math.max(...rows.map(r => r.length)), 60);
  const norm = rows.map(r => Array.from({ length: width }, (_, i) => r[i] ?? ''));
  const headerLike = norm[0].filter(Boolean).length >= Math.ceil(width / 2) && norm[0].every(c => toNumber(c) === null);
  const headers = headerLike ? norm[0].map((h, i) => h || `Столбец ${i + 1}`) : norm[0].map((_, i) => `Столбец ${i + 1}`);
  const body = headerLike ? norm.slice(1) : norm;
  const data = body.filter(r => !TOTAL_ROW.test(r.find(Boolean) || ''));
  const totalRows = body.length - data.length;

  const stats = [];
  headers.forEach((h, i) => {
    const nums = data.map(r => toNumber(r[i])).filter(n => n !== null);
    if (nums.length < Math.max(2, data.length * 0.6)) return;
    const sum = nums.reduce((a, b) => a + b, 0);
    stats.push(`- ${h}: сумма ${fmtN(sum)}, среднее ${fmtN(sum / nums.length)}, мин ${fmtN(Math.min(...nums))}, макс ${fmtN(Math.max(...nums))}`);
  });

  const head = [
    `Файл «${name}»${sheetName ? `, лист «${sheetName}»` : ''}: строк данных — ${data.length}, столбцов — ${width}.`,
    `Столбцы: ${headers.join(' | ')}`,
    stats.length ? `Итоги по числовым столбцам (посчитаны программой по всем строкам${totalRows ? ', без строк «Итого»' : ''}):\n${stats.join('\n')}` : 'Числовых столбцов не найдено.',
  ].join('\n');
  const lines = [headers.map(csvCell).join(',')];
  let size = head.length + lines[0].length + 200, shown = 0;
  for (const r of body) {
    const line = r.map(csvCell).join(',');
    if (size + line.length + 1 > limit) break;
    lines.push(line); size += line.length + 1; shown++;
  }
  const note = shown < body.length ? `Данные (CSV, показаны первые ${shown} из ${body.length} строк):` : 'Данные (CSV):';
  return {
    rows: data.length, cols: width,
    payload: `<file name="${name.replace(/["<>]/g, '')}">\n${head}\n${note}\n${lines.join('\n')}\n</file>`,
    truncated: shown < body.length,
  };
}

export function textToPayload(text, name, limit = MAX_PAYLOAD) {
  const clean = text.replace(/\r\n/g, '\n').trim();
  if (!clean) throw new FileError('Файл пустой');
  const cut = clean.length > limit - 200;
  const body = cut ? clean.slice(0, limit - 200) : clean;
  return {
    rows: null, cols: null, truncated: cut,
    payload: `<file name="${name.replace(/["<>]/g, '')}">\n${cut ? `Показаны первые ${body.length} из ${clean.length} символов.\n` : ''}${body}\n</file>`,
  };
}

/* ---------- Файл из браузера → вложение сообщения ---------- */
export async function readAttachment(file) {
  const ext = (file.name.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
  if (!['csv', 'tsv', 'txt', 'md', 'json', 'xlsx'].includes(ext)) {
    throw new FileError(ext === 'xls' ? 'Старый формат XLS не поддерживается — сохраните как XLSX или CSV' : 'Поддерживаются CSV, XLSX, TSV и TXT');
  }
  if (file.size > MAX_FILE_BYTES) throw new FileError('Файл больше 5 МБ — выгрузите меньший период или нужные столбцы');
  if (!file.size) throw new FileError('Файл пустой');
  const buf = await file.arrayBuffer();
  let result;
  if (ext === 'xlsx') {
    const { rows, sheetName } = await parseXLSX(buf);
    result = tableToPayload(rows, { name: file.name, sheetName });
  } else {
    const text = decodeText(new Uint8Array(buf));
    result = ext === 'csv' || ext === 'tsv' ? tableToPayload(parseCSV(text, ext === 'tsv' ? '\t' : undefined), { name: file.name }) : textToPayload(text, file.name);
  }
  return { name: file.name, size: file.size, ...result };
}
