/* Сбор ошибок в браузере: необработанные ошибки и отклонённые промисы уходят на /api/log
   и попадают в журналы Vercel. Без персональных данных: только текст ошибки, файл, строка, страница.
   Не больше 5 отчётов за загрузку страницы, одинаковые не повторяются. */
const sent = new Set();
let left = 5;

function report(kind, message, source, line, col, stack) {
  if (!message || left <= 0) return;
  const key = `${kind}|${message}|${source}|${line}`;
  if (sent.has(key)) return;
  sent.add(key); left--;
  const payload = {
    kind, message: String(message).slice(0, 500),
    source: source ? String(source).slice(0, 300) : '', line: line || 0, col: col || 0,
    stack: stack ? String(stack).slice(0, 2000) : '',
    page: location.pathname + location.hash.split('?')[0],
  };
  try {
    fetch('/api/log', {
      method: 'POST', keepalive: true,
      headers: { 'Content-Type': 'application/json', 'x-pilot': '1' },
      body: JSON.stringify(payload),
    }).catch(() => {});
  } catch { /* отчёт об ошибке не должен сам ронять страницу */ }
}

addEventListener('error', e => {
  // Ошибки загрузки ресурсов (картинка, скрипт) приходят без message — их не шлём
  if (!e.message) return;
  // «Script error.» — ошибка чужого скрипта без подробностей, пользы от неё нет
  if (e.message === 'Script error.') return;
  report('error', e.message, e.filename, e.lineno, e.colno, e.error?.stack);
});

addEventListener('unhandledrejection', e => {
  const r = e.reason;
  // Обрыв сети и отмена запроса — не ошибка кода
  if (r?.name === 'AbortError') return;
  report('rejection', r?.message || String(r), '', 0, 0, r?.stack);
});
