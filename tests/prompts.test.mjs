import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSystemPrompt, isUzMarket, UZ_MARKET_PROMPT } from '../api/_lib/prompts.js';

test('рынок Узбекистана: по умолчанию и по городам', () => {
  for (const geo of ['', undefined, 'Ташкент', 'онлайн, весь Узбекистан', 'Toshkent', "Farg'ona", 'Samarqand va Buxoro', 'Uzbekistan']) {
    assert.equal(isUzMarket(geo), true, geo);
  }
  for (const geo of ['Москва', 'Алматы, Казахстан', 'Dubai']) assert.equal(isUzMarket(geo), false, geo);
});

test('блок о рынке попадает в подсказку только для Узбекистана', () => {
  const has = brand => buildSystemPrompt('smm', brand).some(b => b.text === UZ_MARKET_PROMPT);
  assert.equal(has({}), true);
  assert.equal(has({ geo: 'Наманган' }), true);
  assert.equal(has({ geo: 'Москва' }), false);
  // Профиль бренда — всегда последний блок (изменчивая часть в конце ради кэша)
  assert.match(buildSystemPrompt('smm', { name: 'Зерно' }).at(-1).text, /Зерно/);
});
