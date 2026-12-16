/* Письма: сервис Resend (HTTP API, https://resend.com). Ключ — только на сервере.
   RESEND_API_KEY — ключ; MAIL_FROM — отправитель с подтверждённого в Resend домена, например
   «Вектор <noreply@ваш-домен.uz>». Без них письма выключены и восстановление работает только по коду.
   MAIL_PROVIDER=log — для локальной разработки: письмо печатается в консоль сервера, никуда не уходит. */

const provider = (process.env.MAIL_PROVIDER || (process.env.RESEND_API_KEY ? 'resend' : 'none')).trim().toLowerCase();
const key = (process.env.RESEND_API_KEY || '').trim();
const from = (process.env.MAIL_FROM || '').trim();

export const mail = {
  enabled: provider === 'log' || (provider === 'resend' && !!key && !!from),
  name: provider,
};

// Адрес сайта для ссылок в письмах. Не берём из заголовка Host: его может подменить отправитель запроса.
export function appUrl(req) {
  const fixed = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (fixed) return fixed;
  const host = String(req.headers.host || '');
  if (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) return `http://${host}`;
  return 'https://vektor-ai-marketing.vercel.app';
}

export async function sendMail({ to, subject, text, html }) {
  if (provider === 'log') {
    console.log(`[mail] → ${to}\nТема: ${subject}\n${text}`);
    return true;
  }
  if (!mail.enabled) return false;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [to], subject, text, html }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    // Тело ошибки Resend не содержит ключа; адрес получателя в журнал не пишем
    console.error('[mail] Resend ответил', res.status, (await res.text().catch(() => '')).slice(0, 300));
    return false;
  }
  return true;
}

const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function resetLetter(link) {
  const subject = 'Сброс пароля в Векторе';
  const text = `Здравствуйте!

Кто-то (надеемся, вы) запросил сброс пароля в «Векторе». Чтобы задать новый пароль, откройте ссылку:
${link}

Ссылка действует 1 час и сработает один раз.
Если вы не запрашивали сброс, просто проигнорируйте письмо — пароль останется прежним.

— Вектор, AI-ассистент маркетолога`;
  const html = `<!doctype html><html lang="ru"><body style="margin:0;padding:24px;background:#f4f1fa;font-family:Arial,Helvetica,sans-serif;color:#1d1530">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">
<table role="presentation" width="100%" style="max-width:480px;background:#ffffff;border-radius:16px;padding:32px" cellspacing="0" cellpadding="0"><tr><td>
<p style="margin:0 0 20px;font-size:13px;font-weight:bold;letter-spacing:.12em;color:#7a4df0">ВЕКТОР</p>
<h1 style="margin:0 0 12px;font-size:22px">Сброс пароля</h1>
<p style="margin:0 0 24px;font-size:15px;line-height:1.5">Кто-то (надеемся, вы) запросил сброс пароля. Нажмите кнопку, чтобы задать новый пароль.</p>
<p style="margin:0 0 24px"><a href="${escapeHtml(link)}" style="display:inline-block;padding:14px 24px;background:#7a4df0;color:#ffffff;border-radius:999px;text-decoration:none;font-weight:bold">Задать новый пароль</a></p>
<p style="margin:0 0 8px;font-size:13px;line-height:1.5;color:#5b5070">Ссылка действует 1 час и сработает один раз. Если вы не запрашивали сброс, проигнорируйте письмо — пароль останется прежним.</p>
<p style="margin:16px 0 0;font-size:12px;line-height:1.5;color:#8a80a0;word-break:break-all">Если кнопка не работает, скопируйте ссылку: ${escapeHtml(link)}</p>
</td></tr></table></td></tr></table></body></html>`;
  return { subject, text, html };
}
