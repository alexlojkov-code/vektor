// Онбординг на первом входе: бизнес → цель и бюджет → первый запрос к AI.
// По ответам заполняется профиль бренда, затем открывается чат с готовым запросом.
import { state, save, saveBrand, brandFilled } from './store.js';
import { esc, icon, toast } from './ui.js';
import { startChat, aiStatus } from './chat.js';

const NICHES = [
  'Кафе и рестораны', 'Красота и здоровье', 'Одежда и товары', 'Интернет-магазин',
  'Образование и курсы', 'Услуги для бизнеса', 'Недвижимость и стройка', 'Другое',
];

const GOALS = [
  { id: 'leads', title: 'Больше заявок и продаж', hint: 'Каналы, бюджет, стоимость заявки', dir: 'performance',
    prompt: 'Составь план привлечения заявок на ближайший месяц: какие каналы запустить первыми, как распределить бюджет, ориентиры по стоимости заявки и что сделать в первую неделю.' },
  { id: 'content', title: 'Контент для соцсетей', hint: 'План постов для Instagram и Telegram', dir: 'smm',
    prompt: 'Сделай контент-план на 2 недели для Instagram и Telegram таблицей: дата, рубрика, тема, формат, площадка, цель, CTA. Добавь 3 готовых поста.' },
  { id: 'launch', title: 'Запуск продукта или услуги', hint: 'Позиционирование и план на 4 недели', dir: 'product',
    prompt: 'Помоги запустить новый продукт или услугу: позиционирование, каналы, план на 4 недели (до запуска, запуск, после) и метрики успеха.' },
  { id: 'awareness', title: 'Узнаваемость бренда', hint: 'Каналы и контент на 3 месяца', dir: 'strategy',
    prompt: 'Как за 3 месяца повысить узнаваемость бренда: каналы, контент, коллаборации, бюджет по месяцам и как измерять результат.' },
  { id: 'marketplace', title: 'Выход на маркетплейс', hint: 'Экономика, карточка, продвижение', dir: 'marketplace',
    prompt: 'Хочу выйти на маркетплейс (Uzum Market и другие). Посчитай экономику на единицу товара, подскажи, как оформить карточку и как продвигаться в первый месяц.' },
  { id: 'custom', title: 'Своя задача', hint: 'Опишите своими словами', dir: 'general', prompt: '' },
];

const BUDGETS = ['до 5 млн сум в месяц', '5–20 млн сум в месяц', '20–50 млн сум в месяц', 'больше 50 млн сум в месяц', 'Пока не знаю'];

export const needsOnboarding = () => !state.readOnly && !state.settings.onboarded
  && !brandFilled(state.brand) && !state.chats.length && !state.tasks.length;

let draft = null;
const fresh = () => ({ step: 1, niche: '', name: '', product: '', geo: '', goal: '', custom: '', budget: '', prompt: '', promptFor: '' });

function finish() {
  state.settings.onboarded = true;
  save();
  draft = null;
}

const chips = (name, list, value) => `<div class="onb-chips" role="radiogroup" aria-labelledby="${name}-label">
  ${list.map(v => `<button type="button" role="radio" class="onb-chip" data-${name}="${esc(v)}" aria-checked="${v === value}">${esc(v)}</button>`).join('')}
</div>`;

function stepHTML(d) {
  if (d.step === 1) return `
    <h1 tabindex="-1">Расскажите о <span class="accent-word">бизнесе</span></h1>
    <p class="muted">Ассистент учтёт это в каждом ответе. Всё можно поменять позже в профиле бренда.</p>
    <p class="onb-label" id="niche-label">Сфера</p>
    ${chips('niche', NICHES, d.niche)}
    <div class="onb-fields">
      <label class="field"><span>Название</span><input class="input" name="name" maxlength="100" placeholder="Кофейня «Зерно»" value="${esc(d.name)}" autocomplete="organization"></label>
      <label class="field"><span>Город или регион</span><input class="input" name="geo" maxlength="100" placeholder="Ташкент или «онлайн, весь Узбекистан»" value="${esc(d.geo)}"></label>
      <label class="field field-wide"><span>Что продаёте <small class="subtle">— необязательно</small></span>
        <textarea class="textarea" name="product" maxlength="400" rows="2" placeholder="Например: кофе с собой и десерты, средний чек 45 000 сум">${esc(d.product)}</textarea></label>
    </div>`;
  if (d.step === 2) return `
    <h1 tabindex="-1">Какая задача <span class="accent-word">сейчас</span> главная?</h1>
    <p class="muted">С неё начнём. Остальные задачи можно решать в чате.</p>
    <div class="onb-goals" role="radiogroup" aria-label="Задача">
      ${GOALS.map(g => `<button type="button" role="radio" class="card card-interactive onb-goal" data-goal="${g.id}" aria-checked="${g.id === d.goal}">
        <b>${esc(g.title)}</b><small>${esc(g.hint)}</small></button>`).join('')}
    </div>
    <label class="field onb-custom" ${d.goal === 'custom' ? '' : 'hidden'}><span>Ваша задача</span>
      <textarea class="textarea" name="custom" maxlength="1000" rows="3" placeholder="Например: открываем второй филиал в Чиланзаре, как привлечь первых гостей?">${esc(d.custom)}</textarea></label>
    <p class="onb-label" id="budget-label">Бюджет на маркетинг <small class="subtle">— примерно</small></p>
    ${chips('budget', BUDGETS, d.budget)}`;
  return `
    <h1 tabindex="-1">Первый план — <span class="accent-word">за минуту</span></h1>
    <p class="muted">Запрос уже составлен по вашим ответам. Поправьте, если нужно, и отправьте.</p>
    <div class="card onb-summary">
      <dl>
        ${d.name ? `<div><dt>Бренд</dt><dd>${esc(d.name)}</dd></div>` : ''}
        ${d.niche ? `<div><dt>Сфера</dt><dd>${esc(d.niche)}</dd></div>` : ''}
        ${d.geo ? `<div><dt>География</dt><dd>${esc(d.geo)}</dd></div>` : ''}
        ${d.budget && d.budget !== 'Пока не знаю' ? `<div><dt>Бюджет</dt><dd>${esc(d.budget)}</dd></div>` : ''}
      </dl>
      <button type="button" class="btn btn-ghost btn-sm" data-go="1">${icon('edit')}<span>Изменить</span></button>
    </div>
    <label class="field"><span>Запрос к ассистенту</span>
      <textarea class="textarea" name="prompt" maxlength="2000" rows="4">${esc(d.prompt)}</textarea></label>
    <p class="subtle" data-ai-note hidden></p>`;
}

export function renderOnboarding(main, done) {
  draft ||= fresh();
  const d = draft;
  const goal = GOALS.find(g => g.id === d.goal);
  if (d.step === 3 && goal && d.promptFor !== d.goal + d.custom) {
    d.prompt = goal.id === 'custom' ? d.custom.trim() : goal.prompt;
    d.promptFor = d.goal + d.custom;
  }
  main.innerHTML = `
    <div class="page page-narrow onboarding">
      <div class="onb-top">
        <p class="subtle" aria-live="polite">Шаг ${d.step} из 3</p>
        <ol class="onb-progress" aria-hidden="true">${[1, 2, 3].map(i => `<li${i <= d.step ? ' class="is-done"' : ''}></li>`).join('')}</ol>
        <button type="button" class="btn btn-ghost btn-sm" data-skip>Пропустить</button>
      </div>
      <form class="onb-step" novalidate>
        ${stepHTML(d)}
        <div class="form-actions onb-actions">
          ${d.step > 1 ? `<button type="button" class="btn btn-soft onb-back" data-go="${d.step - 1}" aria-label="Назад">${icon('back')}<span>Назад</span></button>` : ''}
          <span class="spacer"></span>
          <button type="submit" class="btn btn-primary">${d.step < 3 ? `<span>Дальше</span>${icon('send')}` : `${icon('sparkle')}<span>Получить план</span>`}</button>
        </div>
      </form>
    </div>`;

  const form = main.querySelector('form');
  const read = () => {
    for (const el of form.elements) if (el.name && el.name in d) d[el.name] = el.value;
  };
  const go = step => { read(); d.step = step; renderOnboarding(main, done); main.querySelector('h1').focus({ preventScroll: true }); window.scrollTo(0, 0); };

  form.addEventListener('click', e => {
    const chip = e.target.closest('[role=radio]');
    if (chip) {
      const key = ['niche', 'budget', 'goal'].find(k => chip.dataset[k] !== undefined);
      d[key] = d[key] === chip.dataset[key] && key !== 'goal' ? '' : chip.dataset[key];
      chip.parentElement.querySelectorAll('[role=radio]').forEach(b => b.setAttribute('aria-checked', String(b.dataset[key] === d[key])));
      if (key === 'goal') {
        const custom = form.querySelector('.onb-custom');
        custom.hidden = d.goal !== 'custom';
        if (!custom.hidden) custom.querySelector('textarea').focus();
      }
    }
    const back = e.target.closest('[data-go]');
    if (back) go(+back.dataset.go);
  });

  form.addEventListener('submit', async e => {
    e.preventDefault();
    read();
    if (d.step === 1) {
      if (!d.niche && !d.name.trim() && !d.product.trim()) { toast('Выберите сферу или напишите название'); return; }
      return go(2);
    }
    if (d.step === 2) {
      if (!d.goal) { toast('Выберите задачу'); return; }
      if (d.goal === 'custom' && !d.custom.trim()) { toast('Опишите задачу'); form.elements.custom.focus(); return; }
      return go(3);
    }
    const text = d.prompt.trim();
    if (!text) { toast('Напишите запрос'); form.elements.prompt.focus(); return; }
    const product = [d.niche !== 'Другое' && d.niche, d.product.trim()].filter(Boolean).join(': ');
    saveBrand({ ...state.brand, name: d.name.trim(), product, geo: d.geo.trim(), budget: d.budget === 'Пока не знаю' ? '' : d.budget });
    const dir = GOALS.find(g => g.id === d.goal).dir;
    finish();
    const s = await aiStatus();
    if (!s.enabled) {
      toast('Профиль сохранён. AI сейчас недоступен — запрос можно отправить позже из чата', { type: 'success' });
      location.hash = `#/chat?dir=${dir}`;
      return;
    }
    startChat(dir, text);
  });

  main.querySelector('[data-skip]').addEventListener('click', () => { finish(); done(); });

  if (d.step === 3) {
    aiStatus().then(s => {
      const note = main.querySelector('[data-ai-note]');
      if (!note) return;
      if (!s.enabled) { note.hidden = false; note.textContent = 'AI сейчас недоступен: профиль сохранится, а запрос можно будет отправить позже.'; }
      else if (s.quota) { note.hidden = false; note.textContent = `Сегодня доступно запросов к AI: ${s.quota.remaining} из ${s.quota.limit}.`; }
    });
  }
}
