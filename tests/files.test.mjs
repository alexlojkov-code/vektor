import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCSV, decodeText, toNumber, tableToPayload, textToPayload, parseXLSX } from '../public/js/files.js';
import { zip } from '../public/js/docx.js';

test('CSV: разделитель, кавычки, переносы строк', () => {
  assert.deepEqual(parseCSV('a;b\n1;"x; y"\n'), [['a', 'b'], ['1', 'x; y']]);
  assert.deepEqual(parseCSV('a,b\r\n"say ""hi""",2'), [['a', 'b'], ['say "hi"', '2']]);
  assert.deepEqual(parseCSV('a\tb\n1\t2', '\t'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCSV('"многострочная\nячейка",1'), [['многострочная\nячейка', '1']]);
});

test('кодировка: UTF-8 с BOM и Windows-1251', () => {
  assert.equal(decodeText(new Uint8Array([0xEF, 0xBB, 0xBF, 0xD0, 0x9F])), 'П');
  assert.equal(decodeText(new Uint8Array([0xCF, 0xF0, 0xE8, 0xE2, 0xE5, 0xF2])), 'Привет');
});

test('числа из выгрузок', () => {
  assert.equal(toNumber('1 234,5'), 1234.5);
  assert.equal(toNumber('12 345 сум'), 12345);
  assert.equal(toNumber('$1,200.50'), 1200.5);
  assert.equal(toNumber('1.200,50'), 1200.5);
  assert.equal(toNumber('3,4 %'), 3.4);
  assert.equal(toNumber('-15'), -15);
  assert.equal(toNumber('Кампания 1'), null);
  assert.equal(toNumber('2026-12-01'), null);
  assert.equal(toNumber(''), null);
});

test('итоги считаются по всем строкам, строка «Итого» исключается', () => {
  const rows = [['Кампания', 'Показы', 'Клики', 'Расход, сум'], ['Весна', '10 000', '120', '600 000'], ['Лето', '20 000', '180', '900 000'], ['Итого', '30 000', '300', '1 500 000']];
  const r = tableToPayload(rows, { name: 'ads.csv' });
  assert.equal(r.rows, 2);
  assert.match(r.payload, /Показы: сумма 30 000/);
  assert.match(r.payload, /Расход, сум: сумма 1 500 000/);
  assert.match(r.payload, /без строк «Итого»/);
  assert.match(r.payload, /^<file name="ads.csv">/);
  assert.equal(r.truncated, false);
});

test('большой файл обрезается по лимиту, итоги остаются полными', () => {
  const rows = [['День', 'Клики'], ...Array.from({ length: 5000 }, (_, i) => [`д${i}`, '10'])];
  const r = tableToPayload(rows, { name: 'big.csv', limit: 3000 });
  assert.ok(r.payload.length <= 3200, r.payload.length);
  assert.equal(r.truncated, true);
  assert.match(r.payload, /Клики: сумма 50 000/);
  assert.match(r.payload, /показаны первые \d+ из 5000 строк/);
});

test('имя файла не ломает разметку, текст обрезается', () => {
  assert.match(tableToPayload([['a'], ['1'], ['2']], { name: 'x"><b>.csv' }).payload, /^<file name="xb.csv">/);
  const t = textToPayload('а'.repeat(5000), 'note.txt', 1000);
  assert.equal(t.truncated, true);
  assert.ok(t.payload.length < 1100);
});

test('XLSX: строки из общей таблицы, числа и пропуски ячеек', async () => {
  // Архив без сжатия (store) — разбор тот же, что и для настоящего XLSX
  const files = {
    'xl/workbook.xml': '<workbook><sheets><sheet name="Отчёт" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>Кампания</t></si><si><t>Клики</t></si><si><r><t>Ве</t></r><r><t>сна &amp; лето</t></r></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="C2"><v>42.5</v></c></row></sheetData></worksheet>',
  };
  const bytes = zip(files);
  const { rows, sheetName } = await parseXLSX(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  assert.equal(sheetName, 'Отчёт');
  assert.deepEqual(rows, [['Кампания', 'Клики'], ['Весна & лето', '', '42.5']]);
});
