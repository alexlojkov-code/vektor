import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDocx, crc32, zip } from '../public/js/docx.js';

const text = bytes => new TextDecoder().decode(bytes);
const r = t => [{ text: t }];

test('crc32 совпадает с эталоном', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
});

test('zip: подписи заголовков и число файлов', () => {
  const z = zip({ 'a.txt': 'A', 'b/c.txt': 'привет' });
  const dv = new DataView(z.buffer);
  assert.equal(dv.getUint32(0, true), 0x04034b50);
  assert.equal(dv.getUint32(z.length - 22, true), 0x06054b50);
  assert.equal(dv.getUint16(z.length - 22 + 10, true), 2);
});

test('docx: обязательные части, экранирование и ссылки', () => {
  const s = text(buildDocx({
    title: 'План <A&B>', subtitle: 'тест',
    blocks: [
      { type: 'h', level: 1, runs: r('Цели') },
      { type: 'p', runs: [{ text: 'жирный', b: true }, { text: 'сайт', link: 'https://example.com/?a=1&b=2' }] },
      { type: 'li', ordered: true, n: 2, runs: r('шаг') },
      { type: 'table', rows: [[r('Канал'), r('Бюджет')], [r('Instagram')]] },
    ],
  }));
  for (const part of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/_rels/document.xml.rels']) assert.ok(s.includes(part), part);
  assert.ok(s.includes('План &lt;A&amp;B&gt;'));
  assert.ok(!s.includes('План <A&B>'));
  assert.ok(s.includes('Target="https://example.com/?a=1&amp;b=2" TargetMode="External"'));
  assert.ok(s.includes('<w:pStyle w:val="Heading1"/>'));
  assert.ok(s.includes('2.\t'));
  assert.ok(s.includes('<w:b/>'));
  // В неполной строке таблицы ячеек столько же, сколько в заголовке
  assert.equal((s.match(/<w:tc>/g) || []).length, 4);
});
