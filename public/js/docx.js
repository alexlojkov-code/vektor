// Экспорт ответа AI в Word (.docx) без библиотек: разметка ответа → блоки → WordprocessingML → ZIP.
// buildDocx — чистая функция (тестируется в Node, tests/docx.test.mjs); blocksFromHTML работает в браузере.

/* ---------- Разметка → блоки ---------- */
// Блоки: { type: 'h', level, runs } | { type: 'p', runs } | { type: 'li', ordered, n, runs }
//        | { type: 'quote', runs } | { type: 'code', text } | { type: 'hr' } | { type: 'table', rows: [[runs]] }
// Отрезок текста (run): { text, b, i, code, link }
function runsOf(node, fmt = {}, out = []) {
  for (const n of node.childNodes) {
    if (n.nodeType === 3) { if (n.nodeValue) out.push({ text: n.nodeValue, ...fmt }); continue; }
    if (n.nodeType !== 1) continue;
    const tag = n.tagName.toLowerCase();
    if (tag === 'br') { out.push({ text: '\n', ...fmt }); continue; }
    const next = { ...fmt };
    if (tag === 'strong' || tag === 'b') next.b = true;
    if (tag === 'em' || tag === 'i') next.i = true;
    if (tag === 'code') next.code = true;
    if (tag === 'a' && /^https?:/.test(n.getAttribute('href') || '')) next.link = n.getAttribute('href');
    runsOf(n, next, out);
  }
  return out;
}

export function blocksFromHTML(html) {
  const root = document.createElement('template');
  root.innerHTML = html;
  const blocks = [];
  const walk = parent => {
    for (const el of parent.children) {
      const tag = el.tagName.toLowerCase();
      if (/^h[1-6]$/.test(tag)) blocks.push({ type: 'h', level: Math.max(1, +tag[1] - 1), runs: runsOf(el) });
      else if (tag === 'p') blocks.push({ type: 'p', runs: runsOf(el) });
      else if (tag === 'ul' || tag === 'ol') {
        [...el.children].forEach((li, i) => blocks.push({ type: 'li', ordered: tag === 'ol', n: i + 1, runs: runsOf(li) }));
      } else if (tag === 'blockquote') blocks.push({ type: 'quote', runs: runsOf(el) });
      else if (tag === 'pre') blocks.push({ type: 'code', text: el.textContent });
      else if (tag === 'hr') blocks.push({ type: 'hr' });
      else if (tag === 'table') blocks.push({ type: 'table', rows: [...el.querySelectorAll('tr')].map(tr => [...tr.children].map(c => runsOf(c))) });
      else walk(el); // обёртки вроде div.md-table
    }
  };
  walk(root.content);
  return blocks;
}

/* ---------- Блоки → WordprocessingML ---------- */
const xml = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  // Управляющие символы недопустимы в XML 1.0
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

function runXML({ text, b, i, code }, extra = '') {
  const props = `${b ? '<w:b/>' : ''}${i ? '<w:i/>' : ''}${code ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:shd w:val="clear" w:color="auto" w:fill="EFEAF7"/>' : ''}${extra}`;
  const rPr = props ? `<w:rPr>${props}</w:rPr>` : '';
  return text.split('\n').map((part, k) => `${k ? `<w:r>${rPr}<w:br/></w:r>` : ''}${part ? `<w:r>${rPr}<w:t xml:space="preserve">${xml(part)}</w:t></w:r>` : ''}`).join('');
}

function runsXML(runs, links) {
  return runs.map(r => {
    if (!r.link) return runXML(r);
    links.push(r.link);
    return `<w:hyperlink r:id="rLink${links.length}">${runXML(r, '<w:rStyle w:val="Hyperlink"/>')}</w:hyperlink>`;
  }).join('');
}

const para = (pPr, inner) => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${inner}</w:p>`;

function tableXML(rows, links) {
  const cols = Math.max(1, ...rows.map(r => r.length));
  const border = side => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="C9BEDD"/>`;
  return `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('')}</w:tblBorders>
    <w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr>
    <w:tblGrid>${`<w:gridCol w:w="${Math.floor(9638 / cols)}"/>`.repeat(cols)}</w:tblGrid>
    ${rows.map((row, ri) => `<w:tr>${ri === 0 ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${Array.from({ length: cols }, (_, ci) => {
      const runs = (row[ci] || []).map(r => (ri === 0 ? { ...r, b: true } : r));
      return `<w:tc><w:tcPr>${ri === 0 ? '<w:shd w:val="clear" w:color="auto" w:fill="EFEAF7"/>' : ''}</w:tcPr>${para('<w:spacing w:after="0"/>', runsXML(runs, links))}</w:tc>`;
    }).join('')}</w:tr>`).join('')}</w:tbl>${para('', '')}`;
}

function bodyXML(title, subtitle, blocks, links) {
  const out = [para('<w:pStyle w:val="Title"/>', runXML({ text: title }))];
  if (subtitle) out.push(para('<w:pStyle w:val="Subtitle"/>', runXML({ text: subtitle })));
  for (const bl of blocks) {
    if (bl.type === 'h') out.push(para(`<w:pStyle w:val="Heading${Math.min(bl.level, 3)}"/>`, runsXML(bl.runs, links)));
    else if (bl.type === 'p') out.push(para('', runsXML(bl.runs, links)));
    else if (bl.type === 'li') {
      out.push(para('<w:spacing w:after="60"/><w:ind w:left="567" w:hanging="283"/>',
        runXML({ text: bl.ordered ? `${bl.n}.\t` : '•\t' }) + runsXML(bl.runs, links)));
    } else if (bl.type === 'quote') out.push(para('<w:pStyle w:val="Quote"/>', runsXML(bl.runs, links)));
    else if (bl.type === 'code') out.push(para('<w:pStyle w:val="Code"/>', runXML({ text: bl.text })));
    else if (bl.type === 'hr') out.push(para('<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="C9BEDD"/></w:pBdr>', ''));
    else if (bl.type === 'table' && bl.rows.length) out.push(tableXML(bl.rows, links));
  }
  return out.join('');
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Arial" w:cs="Arial"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="ru-RU"/></w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:spacing w:after="80"/></w:pPr><w:rPr><w:b/><w:color w:val="2A1450"/><w:sz w:val="40"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:spacing w:after="320"/></w:pPr><w:rPr><w:color w:val="6E6385"/><w:sz w:val="20"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="320" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:color w:val="2A1450"/><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="280" w:after="100"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:color w:val="2A1450"/><w:sz w:val="27"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="220" w:after="80"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="8B5EFF"/></w:pBdr><w:ind w:left="284"/></w:pPr><w:rPr><w:i/><w:color w:val="4A3F60"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F4F1FA"/><w:spacing w:line="260" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="19"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="5B2FD6"/><w:u w:val="single"/></w:rPr></w:style>
</w:styles>`;

export function buildDocx({ title, subtitle = '', blocks }) {
  const links = [];
  const body = bodyXML(title, subtitle, blocks, links);
  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const rel = (id, type, target, ext = '') => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${xml(target)}"${ext}/>`;
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel('rStyles', 'styles', 'styles.xml')}${
  links.map((url, i) => rel(`rLink${i + 1}`, 'hyperlink', url, ' TargetMode="External"')).join('')}</Relationships>`;
  const files = {
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel('rDoc', 'officeDocument', 'word/document.xml')}<Relationship Id="rCore" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
    'docProps/core.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xml(title)}</dc:title><dc:creator>Вектор</dc:creator></cp:coreProperties>`,
    'word/document.xml': document,
    'word/styles.xml': STYLES,
    'word/_rels/document.xml.rels': docRels,
  };
  return zip(files);
}

/* ---------- ZIP без сжатия (метод «store») ---------- */
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
export function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

export function zip(files) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  const DOS_TIME = 0, DOS_DATE = (2026 - 1980) << 9 | 1 << 5 | 1;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = enc.encode(name);
    const data = typeof content === 'string' ? enc.encode(content) : content;
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // имена в UTF-8
    local.setUint16(8, 0, true);
    local.setUint16(10, DOS_TIME, true);
    local.setUint16(12, DOS_DATE, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    parts.push(new Uint8Array(local.buffer), nameBytes, data);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, 0, true);
    cd.setUint16(12, DOS_TIME, true);
    cd.setUint16(14, DOS_DATE, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, data.length, true);
    cd.setUint32(24, data.length, true);
    cd.setUint16(28, nameBytes.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const cdSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, Object.keys(files).length, true);
  end.setUint16(10, Object.keys(files).length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let pos = 0;
  for (const p of all) { out.set(p, pos); pos += p.length; }
  return out;
}
