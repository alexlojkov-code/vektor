/* POST /api/log — отчёт об ошибке из браузера (public/js/monitor.js).
   Пишется в журнал функции, его видно в Vercel → Logs по метке [client-error].
   Ограничение частоты защищает журнал от засорения. */
import { route, send, body, rateLimited } from './_lib/server.js';

const clip = (v, n) => String(v ?? '').replace(/[\r\n]+/g, ' ⏎ ').slice(0, n);

export default route(['POST'], async (req, res) => {
  if (await rateLimited(req, { scope: 'log', limit: 10 })) return send(res, 204);
  const b = body(req);
  if (!b.message) return send(res, 204);
  console.error('[client-error]', JSON.stringify({
    kind: clip(b.kind, 20),
    message: clip(b.message, 500),
    source: clip(b.source, 300),
    line: Number(b.line) || 0,
    col: Number(b.col) || 0,
    page: clip(b.page, 200),
    ua: clip(req.headers['user-agent'], 200),
    stack: clip(b.stack, 2000),
  }));
  send(res, 204);
});
