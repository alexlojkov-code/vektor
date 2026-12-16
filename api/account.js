/* /api/account — аккаунт и сессия.
   GET → { enabled, user: { email } | null }
   POST { action: register | login | logout | reset | forgot | resetLink | delete, ... }
   Восстановление доступа: по коду (reset) или по ссылке из письма (forgot → письмо → resetLink). */
import { randomBytes } from 'node:crypto';
import { route, send, problem, body } from './_lib/server.js';
import { db } from './_lib/db.js';
import {
  normalizeEmail, passwordError, hashSecret, verifySecret, newRecoveryCode, normalizeCode,
  findUserByEmail, getUser, createUser, saveUser, startSession, endSession, currentUser, requireDb, tooManyAttempts, recordAttempt, sha256,
} from './_lib/auth.js';
import { mail, sendMail, resetLetter, appUrl } from './_lib/mail.js';

const RESET_TTL = 60 * 60; // ссылка из письма живёт час
const MAILS_PER_HOUR = 3;  // писем на одну почту в час — защита от «бомбардировки» чужого ящика

// Хэш-заглушка: проверка пароля несуществующего аккаунта занимает столько же времени
const DUMMY = 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const publicUser = user => ({ email: user.email, createdAt: user.createdAt });
const TOO_MANY = 'Слишком много попыток, подождите 15 минут';
const validSecret = s => typeof s === 'string' && s.length > 0 && s.length <= 200;

const ACTIONS = {
  async register(req, res, b) {
    const email = normalizeEmail(b.email);
    if (!email) return problem(res, 400, 'INVALID_INPUT', 'Проверьте адрес почты');
    const err = passwordError(b.password);
    if (err) return problem(res, 400, 'INVALID_INPUT', err);
    if (await tooManyAttempts(req)) return problem(res, 429, 'TOO_MANY', TOO_MANY);
    await recordAttempt(req); // каждая регистрация считается: защита от массового создания аккаунтов
    const created = await createUser(email, b.password);
    if (!created) return problem(res, 409, 'EMAIL_TAKEN', 'Аккаунт с этой почтой уже есть — войдите');
    await startSession(req, res, created.user);
    send(res, 201, { user: publicUser(created.user), recoveryCode: created.recoveryCode });
  },

  async login(req, res, b) {
    const email = normalizeEmail(b.email);
    if (!email || !validSecret(b.password)) return problem(res, 400, 'INVALID_INPUT', 'Введите почту и пароль');
    if (await tooManyAttempts(req, email)) return problem(res, 429, 'TOO_MANY', TOO_MANY);
    const user = await findUserByEmail(email);
    const ok = await verifySecret(b.password, user?.password || DUMMY);
    if (!user || !ok) {
      await recordAttempt(req, email);
      return problem(res, 401, 'BAD_CREDENTIALS', 'Неверная почта или пароль');
    }
    await startSession(req, res, user);
    send(res, 200, { user: publicUser(user) });
  },

  async logout(req, res) {
    await endSession(req, res);
    send(res, 200, { ok: true });
  },

  // Новый пароль по коду восстановления; старые сессии на всех устройствах завершаются
  async reset(req, res, b) {
    const email = normalizeEmail(b.email);
    const code = normalizeCode(b.recoveryCode);
    if (!email || code.length < 19) return problem(res, 400, 'INVALID_INPUT', 'Введите почту и код восстановления');
    const err = passwordError(b.password);
    if (err) return problem(res, 400, 'INVALID_INPUT', err);
    if (await tooManyAttempts(req, email)) return problem(res, 429, 'TOO_MANY', TOO_MANY);
    const user = await findUserByEmail(email);
    const ok = await verifySecret(code, user?.recovery || DUMMY);
    if (!user || !ok) {
      await recordAttempt(req, email);
      return problem(res, 401, 'BAD_CREDENTIALS', 'Неверная почта или код восстановления');
    }
    const recoveryCode = newRecoveryCode();
    user.password = await hashSecret(b.password);
    user.recovery = await hashSecret(recoveryCode);
    user.sessionVersion = (user.sessionVersion || 1) + 1;
    await saveUser(user);
    await startSession(req, res, user);
    send(res, 200, { user: publicUser(user), recoveryCode });
  },

  // Письмо со ссылкой на сброс. Ответ одинаковый, есть аккаунт или нет, — чтобы не выдавать, чья почта зарегистрирована
  async forgot(req, res, b) {
    if (!mail.enabled) return problem(res, 503, 'MAIL_DISABLED', 'Письма пока не подключены — восстановите доступ по коду');
    const email = normalizeEmail(b.email);
    if (!email) return problem(res, 400, 'INVALID_INPUT', 'Проверьте адрес почты');
    if (await tooManyAttempts(req)) return problem(res, 429, 'TOO_MANY', TOO_MANY);
    await recordAttempt(req);
    const sent = await db.hit(`rl:mail:${sha256(email)}`, 60 * 60);
    const user = sent <= MAILS_PER_HOUR ? await findUserByEmail(email) : null;
    if (user) {
      // Действует только последняя ссылка
      const prev = await db.get(`reset:user:${user.id}`);
      if (prev) await db.del(`reset:${prev}`);
      const token = randomBytes(32).toString('base64url');
      const hash = sha256(token);
      await db.set(`reset:${hash}`, `${user.id}:${user.sessionVersion}`, { ex: RESET_TTL });
      await db.set(`reset:user:${user.id}`, hash, { ex: RESET_TTL });
      // Токен — во фрагменте (#): он не уходит на сервер при открытии страницы и не попадает в журналы
      await sendMail({ to: user.email, ...resetLetter(`${appUrl(req)}/app.html#/reset?token=${token}`) });
    }
    send(res, 200, { ok: true });
  },

  // Новый пароль по ссылке из письма. Ссылка одноразовая; старые сессии на всех устройствах завершаются
  async resetLink(req, res, b) {
    const token = typeof b.token === 'string' && /^[\w-]{20,100}$/.test(b.token) ? b.token : null;
    if (!token) return problem(res, 400, 'INVALID_INPUT', 'Ссылка неполная — откройте её из письма ещё раз');
    const err = passwordError(b.password);
    if (err) return problem(res, 400, 'INVALID_INPUT', err);
    if (await tooManyAttempts(req)) return problem(res, 429, 'TOO_MANY', TOO_MANY);
    const hash = sha256(token);
    const value = await db.get(`reset:${hash}`);
    const expired = () => problem(res, 400, 'LINK_EXPIRED', 'Ссылка устарела или уже использована — запросите новую');
    if (!value) { await recordAttempt(req); return expired(); }
    await db.del(`reset:${hash}`);
    const [id, version] = value.split(':');
    const user = await getUser(id);
    // Пароль уже меняли после запроса ссылки — она больше не действует
    if (!user || String(user.sessionVersion) !== version) return expired();
    user.password = await hashSecret(b.password);
    user.sessionVersion = (user.sessionVersion || 1) + 1;
    await saveUser(user);
    await db.del(`reset:user:${user.id}`);
    await startSession(req, res, user);
    send(res, 200, { user: publicUser(user) });
  },

  async delete(req, res, b) {
    const user = await currentUser(req);
    if (!user) return problem(res, 401, 'UNAUTHORIZED', 'Войдите в аккаунт');
    if (await tooManyAttempts(req, user.email)) return problem(res, 429, 'TOO_MANY', TOO_MANY);
    if (!validSecret(b.password) || !(await verifySecret(b.password, user.password))) {
      await recordAttempt(req, user.email);
      return problem(res, 401, 'BAD_CREDENTIALS', 'Неверный пароль');
    }
    await endSession(req, res);
    await db.del(`user:${user.id}`, `user:email:${user.email}`, `data:${user.id}`, `reset:user:${user.id}`);
    send(res, 200, { ok: true });
  },
};

export default route(['GET', 'POST'], async (req, res) => {
  if (req.method === 'GET') {
    if (!db.enabled) return send(res, 200, { enabled: false, user: null, reason: db.reason });
    const user = await currentUser(req);
    return send(res, 200, { enabled: true, mail: mail.enabled, user: user ? publicUser(user) : null });
  }
  if (!requireDb(res)) return;
  const b = body(req);
  const action = ACTIONS[b.action];
  if (!action || !Object.hasOwn(ACTIONS, b.action)) return problem(res, 400, 'INVALID_INPUT', 'Неизвестное действие');
  await action(req, res, b);
});
