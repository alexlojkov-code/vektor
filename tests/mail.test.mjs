import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resetLetter, appUrl } from '../api/_lib/mail.js';

test('письмо сброса: ссылка в тексте и экранирована в HTML', () => {
  const link = 'https://vektor.test/app.html#/reset?token=abc"<x>';
  const l = resetLetter(link);
  assert.match(l.subject, /Сброс пароля/);
  assert.ok(l.text.includes(link));
  assert.ok(!l.html.includes('"<x>'));
  assert.ok(l.html.includes('&quot;&lt;x&gt;'));
});

test('адрес для ссылок не берётся из чужого Host', () => {
  assert.equal(appUrl({ headers: { host: 'localhost:3100' } }), 'http://localhost:3100');
  assert.equal(appUrl({ headers: { host: 'evil.example' } }), 'https://vektor-ai-marketing.vercel.app');
});
