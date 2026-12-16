// Хранилище в localStorage: один JSON-объект под ключом pilot:v1, запись с задержкой 300 мс.
// Удалённые чаты и задачи помечаются в deleted (id → время), чтобы синхронизация не вернула их с другого устройства.
import { toast } from './ui.js';

const KEY = 'pilot:v1';
const listeners = new Set();

export const BRAND_KEYS = ['name', 'product', 'audience', 'usp', 'competitors', 'tone', 'geo', 'budget'];
const emptyBrand = () => Object.fromEntries(BRAND_KEYS.map(k => [k, '']));
const empty = () => ({
  version: 1,
  // brand — активный профиль (его видят чат, экран «Сегодня» и старые версии приложения),
  // brands — все профили бренда; brand.id указывает на запись в brands
  brand: emptyBrand(),
  brands: [],
  // scenarios — сохранённые сценарии калькулятора воронки
  scenarios: [],
  chats: [],
  tasks: [],
  settings: { theme: 'dark', lastDirection: 'general', tasksView: 'list', currency: 'uzs' },
  deleted: {},
});

function load() {
  let raw;
  try { raw = localStorage.getItem(KEY); } catch { return empty(); }
  if (!raw) return empty();
  try {
    const data = JSON.parse(raw);
    if (data.version > 1) {
      setTimeout(() => toast('Данные сохранены более новой версией Вектора — изменения могут не сохраниться', { type: 'error' }));
      return { ...empty(), ...data, readOnly: true };
    }
    const base = empty();
    return { ...base, ...data, brand: { ...base.brand, ...data.brand }, brands: data.brands || [], scenarios: data.scenarios || [], settings: { ...base.settings, ...data.settings }, deleted: { ...data.deleted } };
  } catch {
    try { localStorage.setItem(`${KEY}:backup-${Date.now()}`, raw); } catch {}
    setTimeout(() => toast('Сохранённые данные повреждены: сделана резервная копия, начинаем с чистого листа', { type: 'error' }));
    return empty();
  }
}

export const state = load();
// Ответ, который генерировался в момент перезагрузки страницы, считается остановленным.
for (const chat of state.chats) {
  for (const m of chat.messages) if (m.pending) { delete m.pending; m.stopped = true; }
}

let timer = 0;
let warned = false;
function write() {
  clearTimeout(timer);
  timer = 0;
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    warned = false;
  } catch {
    if (!warned) toast('Не удалось сохранить данные в браузере', { type: 'error' });
    warned = true;
  }
}
export function save() {
  listeners.forEach(fn => fn());
  if (state.readOnly) return;
  clearTimeout(timer);
  timer = setTimeout(write, 300);
}
// Отложенная запись не должна теряться при перезагрузке или закрытии вкладки.
const flush = () => { if (timer) write(); };
addEventListener('pagehide', flush);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
export const onChange = fn => listeners.add(fn);

/* ---------- Синхронизация: снимок для сервера и замена данных пришедшими ---------- */
// Сообщение, которое ещё генерируется, на сервер не отправляем — уйдёт следующим снимком
export function snapshot() {
  const { brand, brands, scenarios, chats, tasks, settings, deleted } = state;
  // Порядок полей как на сервере (api/sync.js): по строке JSON сравниваем снимки
  return JSON.parse(JSON.stringify({
    brand,
    brands,
    scenarios,
    chats: chats.map(c => ({ ...c, messages: c.messages.filter(m => !m.pending) })),
    tasks, settings, deleted,
  }));
}
// Подменяет данные «на месте»: модули держат ссылку на state. Уведомляет подписчиков и пишет в localStorage.
export function replaceData(data) {
  const base = empty();
  Object.assign(state, {
    brand: { ...base.brand, ...data.brand },
    brands: data.brands || [],
    scenarios: data.scenarios || [],
    settings: { ...base.settings, ...data.settings },
    chats: data.chats || [],
    tasks: data.tasks || [],
    deleted: { ...data.deleted },
  });
  normalizeBrands();
  listeners.forEach(fn => fn({ remote: true }));
  write();
}
// Выход из аккаунта: данные остаются в аккаунте, с устройства удаляются
export function clearLocal() {
  clearTimeout(timer);
  timer = 0;
  try {
    Object.keys(localStorage).filter(k => k.startsWith(KEY)).forEach(k => localStorage.removeItem(k));
  } catch {}
}
const markDeleted = id => { state.deleted[id] = now(); };

export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);
export const now = () => new Date().toISOString();

/* ---------- Чаты ---------- */
export const getChat = id => state.chats.find(c => c.id === id);
export function createChat(direction) {
  const chat = { id: uid(), title: 'Новый чат', direction, messages: [], createdAt: now(), updatedAt: now(), ...(state.brand.id && { brandId: state.brand.id }) };
  state.chats.unshift(chat);
  state.settings.lastDirection = direction;
  save();
  return chat;
}
export function touchChat(chat) {
  chat.updatedAt = now();
  state.chats.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  save();
}
export function deleteChat(id) {
  state.chats = state.chats.filter(c => c.id !== id);
  markDeleted(id);
  save();
}

/* ---------- Задачи ---------- */
export function addTask(fields) {
  const task = { id: uid(), title: '', direction: 'general', status: 'todo', priority: 'medium', createdAt: now(), updatedAt: now(), ...fields };
  state.tasks.unshift(task);
  save();
  return task;
}
export function updateTask(id, patch) {
  const task = state.tasks.find(t => t.id === id);
  if (!task) return;
  Object.assign(task, patch, { updatedAt: now() });
  save();
}
export function removeTask(id) {
  const i = state.tasks.findIndex(t => t.id === id);
  if (i < 0) return null;
  const [task] = state.tasks.splice(i, 1);
  markDeleted(task.id);
  save();
  return { task, index: i };
}
export function restoreTask({ task, index }) {
  delete state.deleted[task.id];
  task.updatedAt = now(); // свежее отметки об удалении, если она уже ушла на сервер
  state.tasks.splice(index, 0, task);
  save();
}

/* ---------- Сценарии калькулятора воронки ---------- */
export const MAX_SCENARIOS = 30;
export function saveScenario(fields) {
  const entry = { id: uid(), createdAt: now(), updatedAt: now(), ...fields };
  state.scenarios.unshift(entry);
  save();
  return entry;
}
export function deleteScenario(id) {
  state.scenarios = state.scenarios.filter(s => s.id !== id);
  markDeleted(id);
  save();
}

/* ---------- Профили бренда ---------- */
const brandFields = b => Object.fromEntries(BRAND_KEYS.map(k => [k, String(b?.[k] ?? '')]));
export const brandFilled = b => BRAND_KEYS.some(k => b?.[k]);
export const brandLabel = b => b?.name?.trim() || 'Без названия';
export const getBrand = id => state.brands.find(b => b.id === id);

// Приводит brand и brands в согласие после загрузки и синхронизации:
// старый одиночный профиль становится первым в списке; одинаковые профили,
// созданные такой миграцией на двух устройствах сразу, склеиваются в один (с меньшим id).
export function normalizeBrands() {
  if (!Array.isArray(state.brands)) state.brands = [];
  if (!state.brands.length && brandFilled(state.brand)) {
    state.brands.push({ id: state.brand.id || uid(), ...brandFields(state.brand), createdAt: now(), updatedAt: now() });
  }
  const seen = new Map();
  const alias = {};
  for (const b of [...state.brands].sort((a, c) => a.id.localeCompare(c.id))) {
    const key = JSON.stringify(brandFields(b));
    if (seen.has(key)) alias[b.id] = seen.get(key);
    else seen.set(key, b.id);
  }
  if (Object.keys(alias).length) state.brands = state.brands.filter(b => !alias[b.id]);
  state.brands.sort((a, c) => (a.createdAt || '').localeCompare(c.createdAt || '') || a.id.localeCompare(c.id));
  for (const c of state.chats) if (alias[c.brandId]) c.brandId = alias[c.brandId];
  const activeId = alias[state.brand.id] || state.brand.id;
  const active = getBrand(activeId) || state.brands[0];
  state.brand = active ? { id: active.id, ...brandFields(active) } : emptyBrand();
}

export function saveBrand(fields) {
  let entry = getBrand(state.brand.id);
  if (!entry) {
    entry = { id: uid(), createdAt: now() };
    state.brands.push(entry);
  }
  Object.assign(entry, brandFields(fields), { updatedAt: now() });
  state.brand = { id: entry.id, ...brandFields(entry) };
  save();
  return entry;
}
export function switchBrand(id) {
  const entry = getBrand(id);
  if (!entry) return;
  state.brand = { id: entry.id, ...brandFields(entry) };
  save();
}
export function createBrand() {
  const entry = { id: uid(), ...emptyBrand(), createdAt: now(), updatedAt: now() };
  state.brands.push(entry);
  state.brand = { id: entry.id, ...emptyBrand() };
  save();
  return entry;
}
export function deleteBrand(id) {
  state.brands = state.brands.filter(b => b.id !== id);
  markDeleted(id);
  if (state.brand.id === id) {
    const next = state.brands[0];
    state.brand = next ? { id: next.id, ...brandFields(next) } : emptyBrand();
  }
  save();
}
// Профиль для чата: тот, с которым чат начат, а если его удалили — активный
export const brandForChat = chat => {
  const b = chat?.brandId && getBrand(chat.brandId);
  return b ? brandFields(b) : brandFields(state.brand);
};

// Старый одиночный профиль → список профилей (после объявления всех функций выше)
normalizeBrands();
