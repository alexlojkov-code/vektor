// Экспорт ответа AI: PDF (через печать браузера), Word (.docx) и копирование с форматированием для Google Docs.
import { esc, icon, toast, openModal } from './ui.js';
import { renderMarkdown } from './markdown.js';
import { blocksFromHTML, buildDocx } from './docx.js';

const dateRu = iso => new Date(iso || Date.now()).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
// Имя файла из названия чата: без символов, запрещённых в файловых системах
const fileName = (title, ext) => `${(title || 'Ответ Вектора').replace(/[\\/:*?"<>|\u0000-\u001F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Ответ Вектора'}.${ext}`;

function download(bytes, name, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function exportWord({ title, subtitle, content }) {
  const bytes = buildDocx({ title, subtitle, blocks: blocksFromHTML(renderMarkdown(content)) });
  download(bytes, fileName(title, 'docx'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  toast('Файл Word сохранён', { type: 'success' });
}

// Google Docs и почта сохраняют заголовки, списки и таблицы, если в буфере есть HTML
export async function copyRich({ title, content }) {
  const html = `<h1>${esc(title)}</h1>${renderMarkdown(content)}`;
  try {
    if (!window.ClipboardItem) throw new Error('no ClipboardItem');
    await navigator.clipboard.write([new ClipboardItem({
      'text/html': new Blob([html], { type: 'text/html' }),
      'text/plain': new Blob([`${title}\n\n${content}`], { type: 'text/plain' }),
    })]);
    toast('Скопировано с форматированием — вставьте в Google Docs', { type: 'success' });
  } catch {
    try {
      await navigator.clipboard.writeText(`${title}\n\n${content}`);
      toast('Скопировано как текст: браузер не дал скопировать форматирование', { type: 'success' });
    } catch { toast('Не удалось скопировать', { type: 'error' }); }
  }
}

// Печатаем только выбранный ответ: стили @media print в app.css прячут всё остальное.
export function exportPDF({ title, subtitle, content }) {
  const sheet = document.createElement('article');
  sheet.className = 'print-sheet';
  sheet.innerHTML = `<header><p class="print-brand">ВЕКТОР</p><h1>${esc(title)}</h1><p class="print-meta">${esc(subtitle)}</p></header><div class="md">${renderMarkdown(content)}</div>`;
  document.body.appendChild(sheet);
  document.body.classList.add('printing');
  const prevTitle = document.title;
  document.title = fileName(title, 'pdf').replace(/\.pdf$/, ''); // браузер берёт имя PDF из заголовка
  const done = () => {
    sheet.remove();
    document.body.classList.remove('printing');
    document.title = prevTitle;
    removeEventListener('afterprint', done);
  };
  addEventListener('afterprint', done);
  window.print();
  // Safari на iOS не всегда присылает afterprint
  setTimeout(() => { if (sheet.isConnected && !matchMedia('print').matches) done(); }, 60000);
}

export function openExport({ title, direction, createdAt, content }) {
  const doc = { title, subtitle: `${direction} · ${dateRu(createdAt)} · подготовлено в «Векторе»`, content };
  openModal({
    title: 'Экспорт ответа',
    body: `<div class="export-list">
      <button class="export-opt" type="button" data-fmt="pdf">${icon('file')}<span><b>PDF</b><small>Откроется печать: выберите «Сохранить как PDF»</small></span></button>
      <button class="export-opt" type="button" data-fmt="docx">${icon('download')}<span><b>Word (.docx)</b><small>Заголовки, списки и таблицы сохранятся. Открывается и в Google Docs</small></span></button>
      <button class="export-opt" type="button" data-fmt="copy">${icon('copy')}<span><b>Для Google Docs</b><small>Скопировать с форматированием и вставить в документ</small></span></button>
    </div>`,
    onMount(modal, close) {
      modal.querySelector('.export-list').addEventListener('click', e => {
        const b = e.target.closest('[data-fmt]');
        if (!b) return;
        close();
        if (b.dataset.fmt === 'pdf') setTimeout(() => exportPDF(doc), 50); // дать окну закрыться до печати
        if (b.dataset.fmt === 'docx') exportWord(doc);
        if (b.dataset.fmt === 'copy') copyRich(doc);
      });
    },
  });
}
