// Калькулятор метрик: каталог с поиском, экран метрики, калькулятор воронки, «Разобрать с AI».
import { esc, icon, toast, confirmDialog } from './ui.js';
import { GROUPS, METRICS, metricById, searchMetrics, parseNum, fmt, FUNNEL_INPUTS, FUNNEL_BENCHMARKS, computeFunnel, computeReverse, REVERSE_GOALS, MONEY, CURRENCIES, getCurrency, setCurrency, unitLabel } from './metrics.js';
import { state, save, saveScenario, deleteScenario, MAX_SCENARIOS } from './store.js';
import { startChat } from './chat.js';

const lastInputs = {}; // значения полей живут до перезагрузки страницы

const fmtInput = n => (n === null || n === undefined ? '' : new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 4 }).format(n));

/* ---------- Валюта: переключатель в шапке каждого экрана калькулятора ---------- */
const currencySwitch = () => `<div class="segmented currency-switch" role="group" aria-label="Валюта">${
  Object.entries(CURRENCIES).map(([code, c]) => `<button type="button" data-currency="${code}" aria-pressed="${code === getCurrency()}">${c.name}</button>`).join('')}</div>`;

function bindCurrency(main, rerender) {
  main.querySelector('.currency-switch').addEventListener('click', e => {
    const code = e.target.closest('[data-currency]')?.dataset.currency;
    if (!code || code === getCurrency()) return;
    setCurrency(code);
    state.settings.currency = code;
    save();
    rerender();
    main.querySelector(`[data-currency="${code}"]`)?.focus();
  });
}

/* ---------- Каталог ---------- */
export function renderCalcCatalog(main, query) {
  main.innerHTML = `
    <div class="page page-wide">
      <header class="page-head"><div>
        <h1>Калькулятор <span class="accent-word">метрик</span></h1>
        <p class="muted">${METRICS.length} метрик с формулами, ориентирами и разбором от AI.</p>
      </div>${currencySwitch()}</header>
      <a class="card card-gradient card-interactive funnel-promo" href="#/calc/funnel">
        <div>${icon('funnel')}<h2>Калькулятор <span class="accent-word">воронки</span></h2>
        <p class="muted">Бюджет → показы → клики → лиды → продажи → выручка. Покажет ROMI, ДРР и узкое место.</p></div>
        <span class="btn btn-dark">Открыть</span>
      </a>
      <label class="search search-lg"><span class="sr-only">Поиск метрики</span>${icon('search')}
        <input class="input" type="search" id="metric-search" placeholder="Найти метрику: ROMI, ДРР, отток, вовлечённость…" value="${esc(query.q || '')}" autocomplete="off"></label>
      <div data-list></div>
    </div>`;
  const list = main.querySelector('[data-list]');
  const input = main.querySelector('#metric-search');
  const draw = () => {
    const found = new Set(searchMetrics(input.value).map(m => m.id));
    const html = GROUPS.map(g => {
      const items = METRICS.filter(m => m.group === g.id && found.has(m.id));
      if (!items.length) return '';
      return `<section class="metric-group"><h2 class="group-title">${g.name} <span>${items.length}</span></h2>
        <div class="metric-grid">${items.map(m => `<a class="card card-interactive metric-card" href="#/calc/${m.id}">
          <b>${esc(m.name)}</b><span>${esc(m.full)}</span><code>${esc(m.formula)}</code></a>`).join('')}</div></section>`;
    }).join('');
    list.innerHTML = html || `<div class="empty card"><p class="muted">Ничего не нашлось по запросу «${esc(input.value)}».</p></div>`;
  };
  input.addEventListener('input', () => {
    history.replaceState(null, '', `#/calc${input.value ? `?q=${encodeURIComponent(input.value)}` : ''}`);
    draw();
  });
  bindCurrency(main, () => renderCalcCatalog(main, { q: input.value }));
  draw();
}

/* ---------- Экран метрики ---------- */
export function renderMetric(main, id) {
  const m = metricById(id);
  if (!m) { location.hash = '#/calc'; return; }
  const values = lastInputs[id] ||= {};
  const group = GROUPS.find(g => g.id === m.group);
  const related = METRICS.filter(x => x.group === m.group && x.id !== m.id).slice(0, 4);
  main.innerHTML = `
    <div class="page">
      <a class="back" href="#/calc">${icon('back')}<span>Все метрики</span></a>
      <header class="page-head"><div>
        <p class="subtle">${esc(group.name)}</p>
        <h1>${esc(m.name)} <span class="accent-word">${esc(m.full !== m.name ? m.full.toLowerCase() : '')}</span></h1>
        <p class="muted metric-about">${esc(m.about)}</p>
      </div>${m.inputs.some(i => i.unit === MONEY) ? currencySwitch() : ''}</header>
      <div class="calc-layout">
        <form class="card calc-form" novalidate>
          ${m.inputs.map(i => `<label class="field"><span>${esc(i.label)}${i.unit ? `, ${unitLabel(i.unit)}` : ''}</span>
            <input class="input" name="${i.key}" inputmode="decimal" autocomplete="off" value="${fmtInput(values[i.key])}">
            ${i.hint ? `<small>${esc(i.hint)}</small>` : ''}</label>`).join('')}
          <button type="reset" class="btn btn-ghost btn-sm">Очистить</button>
        </form>
        <div class="result-col">
          <section class="card result" data-result aria-live="polite"></section>
          <section class="card formula"><p class="subtle">Формула</p><code>${esc(m.formula)}</code></section>
          <button type="button" class="btn btn-soft" data-ai disabled>${icon('sparkle')}<span>Разобрать с AI</span></button>
        </div>
      </div>
      ${related.length ? `<section><h2 class="block-title">Ещё в разделе <span class="accent-word">${esc(group.name.toLowerCase())}</span></h2>
        <div class="metric-grid">${related.map(x => `<a class="card card-interactive metric-card" href="#/calc/${x.id}"><b>${esc(x.name)}</b><span>${esc(x.full)}</span></a>`).join('')}</div></section>` : ''}
    </div>`;

  const form = main.querySelector('.calc-form');
  const result = main.querySelector('[data-result]');
  const aiBtn = main.querySelector('[data-ai]');
  let current = null;
  const update = () => {
    for (const i of m.inputs) values[i.key] = parseNum(form.elements[i.key].value);
    const r = m.compute(values);
    const a = r === null ? null : m.assess?.(r, values);
    current = r;
    const missing = m.inputs.filter(i => values[i.key] === null && !i.hint).map(i => i.label.toLowerCase());
    const zero = !missing.length && r === null;
    result.className = `card result${a ? ` result-${a.level}` : ''}`;
    result.innerHTML = `
      <p class="subtle">${esc(m.name)}</p>
      <strong class="result-value">${r === null ? '—' : (m.id.match(/^(roi|romi|growth)$/) && r > 0 ? '+' : '') + fmt(r, m.unit)}</strong>
      ${r === null
        ? `<p class="muted">${zero ? 'Знаменатель не может быть равен 0.' : `Заполните: ${esc(missing.join(', '))}.`}</p>`
        : a ? `<p class="assess"><span class="level">${{ good: 'Хорошо', ok: 'Норма', bad: 'Внимание' }[a.level]}</span>${esc(a.text)}</p><p class="subtle">Ориентир, зависит от ниши.</p>` : ''}`;
    aiBtn.disabled = r === null;
  };
  form.addEventListener('input', update);
  form.addEventListener('reset', () => setTimeout(update));
  form.addEventListener('submit', e => e.preventDefault());
  aiBtn.addEventListener('click', () => {
    const parts = m.inputs.filter(i => values[i.key] !== null).map(i => `${i.label.toLowerCase()} ${fmt(values[i.key], i.unit === 'шт' ? '' : i.unit)}`);
    startChat('research', `Разбери расчёт метрики «${m.name}» (${m.full}): ${parts.join(', ')} → ${m.name} ${fmt(current, m.unit)}.\nОбъясни, что это значит для бизнеса, назови вероятные причины и предложи 5 конкретных шагов для улучшения.`);
  });
  if (m.inputs.some(i => i.unit === MONEY)) bindCurrency(main, () => renderMetric(main, id));
  update();
}

/* ---------- Калькулятор воронки: прямой (бюджет → результат) и обратный (цель → бюджет) ---------- */
// Пример для первого открытия — в масштабе выбранной валюты
const FUNNEL_DEFAULTS = {
  uzs: { budget: 30000000, cpm: 15000, ctr: 1, cr1: 5, cr2: 20, aov: 350000, margin: 50 },
  usd: { budget: 2500, cpm: 1.2, ctr: 1, cr1: 5, cr2: 20, aov: 30, margin: 50 },
};
const REVERSE_TARGETS = { leads: 100, sales: 20, revenue: { uzs: 50000000, usd: 4000 } };
const isDefaults = v => Object.values(FUNNEL_DEFAULTS).some(d => Object.keys(d).every(k => d[k] === v[k]));
const defaultTarget = goal => (goal === 'revenue' ? REVERSE_TARGETS.revenue[getCurrency()] : REVERSE_TARGETS[goal]);
const reverseDefaults = () => {
  const { budget, ...rest } = FUNNEL_DEFAULTS[getCurrency()];
  return { goal: 'leads', target: REVERSE_TARGETS.leads, ...rest };
};
const isReverseDefaults = v => Object.values(FUNNEL_DEFAULTS).some(d => ['cpm', 'ctr', 'cr1', 'cr2', 'aov', 'margin'].every(k => d[k] === v[k]))
  && (v.goal !== 'revenue' || Object.values(REVERSE_TARGETS.revenue).includes(v.target));

const TARGET_LABELS = { leads: 'Сколько заявок нужно', sales: 'Сколько продаж нужно', revenue: 'Какая выручка нужна' };
const goalUnit = goal => REVERSE_GOALS.find(g => g.id === goal).unit;
const compareIds = []; // до двух сценариев для сравнения

const field = (key, label, unit, value, hint) => `<label class="field"><span>${esc(label)}, ${unitLabel(unit)}</span>
  <input class="input" name="${key}" inputmode="decimal" autocomplete="off" value="${fmtInput(value)}">
  ${hint ? `<small>${hint}</small>` : ''}</label>`;
const benchmark = key => (FUNNEL_BENCHMARKS[key] ? `Ориентир: ${fmt(FUNNEL_BENCHMARKS[key], '%')}` : '');

export function renderFunnel(main, query = {}) {
  const mode = query.mode === 'reverse' ? 'reverse' : 'forward';
  // Если пользователь ничего не менял, пример переключается вместе с валютой
  if (!lastInputs.funnel || isDefaults(lastInputs.funnel)) lastInputs.funnel = { ...FUNNEL_DEFAULTS[getCurrency()] };
  if (!lastInputs.reverse || isReverseDefaults(lastInputs.reverse)) {
    const goal = lastInputs.reverse?.goal || 'leads';
    lastInputs.reverse = { ...reverseDefaults(), goal, target: lastInputs.reverse && goal !== 'revenue' ? lastInputs.reverse.target : defaultTarget(goal) };
  }
  const values = mode === 'reverse' ? lastInputs.reverse : lastInputs.funnel;
  const inputs = mode === 'reverse'
    ? FUNNEL_INPUTS.filter(i => i.key !== 'budget')
    : FUNNEL_INPUTS;
  main.innerHTML = `
    <div class="page page-wide">
      <a class="back" href="#/calc">${icon('back')}<span>Все метрики</span></a>
      <header class="page-head"><div>
        <h1>Калькулятор <span class="accent-word">воронки</span></h1>
        <p class="muted">${mode === 'reverse'
          ? 'Сколько денег нужно на рекламу, чтобы получить нужное число заявок, продаж или выручку.'
          : 'Сколько продаж и прибыли принесёт рекламный бюджет и где воронка теряет больше всего.'}</p>
      </div>${currencySwitch()}</header>
      <div class="segmented funnel-mode" role="group" aria-label="Режим расчёта">
        <button type="button" data-mode="forward" aria-pressed="${mode === 'forward'}">Бюджет → результат</button>
        <button type="button" data-mode="reverse" aria-pressed="${mode === 'reverse'}">Цель → бюджет</button>
      </div>
      <div class="funnel-layout">
        <form class="card calc-form" novalidate>
          ${mode === 'reverse' ? `
            <div class="field"><span id="goal-label">Цель на месяц</span>
              <div class="segmented goal-switch" role="group" aria-labelledby="goal-label">${REVERSE_GOALS.map(g =>
                `<button type="button" data-goal="${g.id}" aria-pressed="${g.id === values.goal}">${g.label}</button>`).join('')}</div></div>
            ${field('target', TARGET_LABELS[values.goal], goalUnit(values.goal), values.target)}` : ''}
          ${inputs.map(i => field(i.key, i.label, i.unit, values[i.key], benchmark(i.key))).join('')}
        </form>
        <div class="funnel-out" aria-live="polite">
          ${mode === 'reverse' ? '<section class="card card-gradient need-budget" data-need></section>' : ''}
          <section class="card" data-stages></section>
          <div class="kpi-grid" data-kpis></div>
          <div class="funnel-actions">
            <button type="button" class="btn btn-soft" data-ai>${icon('sparkle')}<span>Разобрать с AI</span></button>
            <button type="button" class="btn btn-ghost" data-save>${icon('plus')}<span>Сохранить сценарий</span></button>
          </div>
        </div>
      </div>
      <section class="scenarios-block" data-scenarios></section>
    </div>`;
  const form = main.querySelector('.calc-form');
  const stages = main.querySelector('[data-stages]');
  const kpis = main.querySelector('[data-kpis]');
  const need = main.querySelector('[data-need]');
  const aiBtn = main.querySelector('[data-ai]');
  const saveBtn = main.querySelector('[data-save]');
  let res = null;
  const rerender = () => renderFunnel(main, { mode });

  const update = () => {
    for (const el of form.elements) if (el.name) values[el.name] = parseNum(el.value);
    res = mode === 'reverse' ? computeReverse(values) : computeFunnel(values);
    aiBtn.disabled = saveBtn.disabled = !res;
    if (!res) {
      if (need) need.innerHTML = '<p>Заполните поля: цель, CPM, CTR и конверсии должны быть больше нуля.</p>';
      stages.innerHTML = `<p class="muted">${mode === 'reverse' ? 'Здесь появится воронка на нужный бюджет.' : 'Заполните все поля: бюджет и CPM должны быть больше нуля.'}</p>`;
      kpis.innerHTML = '';
      return;
    }
    if (need) {
      const goal = REVERSE_GOALS.find(g => g.id === values.goal);
      need.innerHTML = `<small>Нужный бюджет в месяц</small><strong>${fmt(res.budget, MONEY)}</strong>
        <p>Чтобы получить ${goal.id === 'revenue' ? `выручку ${fmt(values.target, MONEY)}` : `${fmt(values.target)} ${goal.label.toLowerCase()}`}: ${fmt(res.impressions)} показов → ${fmt(res.clicks)} кликов → ${fmt(res.leads)} заявок → ${fmt(res.sales)} продаж.</p>`;
    }
    drawFunnel(stages, kpis, res, values);
  };
  form.addEventListener('input', update);
  form.addEventListener('submit', e => e.preventDefault());
  form.querySelector('.goal-switch')?.addEventListener('click', e => {
    const goal = e.target.closest('[data-goal]')?.dataset.goal;
    if (!goal || goal === values.goal) return;
    values.goal = goal;
    values.target = defaultTarget(goal);
    rerender();
    main.querySelector(`[data-goal="${goal}"]`)?.focus();
  });
  main.querySelector('.funnel-mode').addEventListener('click', e => {
    const m = e.target.closest('[data-mode]')?.dataset.mode;
    if (m && m !== mode) location.hash = m === 'reverse' ? '#/calc/funnel?mode=reverse' : '#/calc/funnel';
  });
  aiBtn.addEventListener('click', () => { if (res) startChat('research', aiPrompt(mode, values, res)); });
  saveBtn.addEventListener('click', () => {
    if (!res) return;
    if (state.scenarios.length >= MAX_SCENARIOS) { toast(`Можно сохранить до ${MAX_SCENARIOS} сценариев — удалите старые`); return; }
    const inputs = Object.fromEntries(FUNNEL_INPUTS.map(i => [i.key, i.key === 'budget' ? res.budget ?? values.budget : values[i.key]]));
    if (mode === 'reverse') Object.assign(inputs, { goal: values.goal, target: values.target });
    saveScenario({ name: scenarioName(mode, values, res), mode, currency: getCurrency(), inputs });
    toast('Сценарий сохранён', { type: 'success' });
    drawScenarios();
    main.querySelector('[data-scenarios]').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'nearest' });
  });

  /* ---- Сохранённые сценарии и сравнение ---- */
  const box = main.querySelector('[data-scenarios]');
  function drawScenarios() {
    const cur = getCurrency();
    const mine = state.scenarios.filter(s => s.currency === cur);
    const other = state.scenarios.length - mine.length;
    for (let i = compareIds.length - 1; i >= 0; i--) if (!mine.some(s => s.id === compareIds[i])) compareIds.splice(i, 1);
    if (!state.scenarios.length) {
      box.innerHTML = `<h2 class="block-title">Сохранённые <span class="accent-word">сценарии</span></h2>
        <div class="card empty"><p class="muted">Сохраните расчёт, чтобы вернуться к нему или сравнить два варианта: например, бюджет 20 и 30 млн сум или разные CPM.</p></div>`;
      return;
    }
    const picked = compareIds.map(id => mine.find(s => s.id === id)).filter(Boolean);
    box.innerHTML = `<h2 class="block-title">Сохранённые <span class="accent-word">сценарии</span></h2>
      ${picked.length === 2 ? compareHTML(picked[0], picked[1]) : `<p class="subtle">Отметьте два сценария, чтобы сравнить их.</p>`}
      ${mine.length ? `<ul class="scenario-list">${mine.map(sc => {
        const r = computeFunnel(sc.inputs);
        const on = compareIds.includes(sc.id);
        return `<li class="card scenario-row${on ? ' is-picked' : ''}">
          <label class="scenario-pick"><input type="checkbox" data-pick="${esc(sc.id)}"${on ? ' checked' : ''}><span class="sr-only">Сравнить «${esc(sc.name)}»</span></label>
          <div class="scenario-main"><b>${esc(sc.name)}</b>
            <small>${sc.mode === 'reverse' ? 'Цель → бюджет' : 'Бюджет → результат'} · ${new Date(sc.createdAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}</small></div>
          <dl class="scenario-nums"><div><dt>Бюджет</dt><dd>${fmt(sc.inputs.budget, MONEY)}</dd></div>
            <div><dt>Продажи</dt><dd>${fmt(r?.sales)}</dd></div>
            <div><dt>ROMI</dt><dd class="${r && r.romi >= 0 ? 'is-good' : 'is-bad'}">${r ? (r.romi > 0 ? '+' : '') + fmt(r.romi, '%') : '—'}</dd></div></dl>
          <div class="scenario-acts">
            <button type="button" class="btn btn-soft btn-sm" data-open="${esc(sc.id)}">Открыть</button>
            <button type="button" class="btn btn-icon" data-del="${esc(sc.id)}" aria-label="Удалить «${esc(sc.name)}»">${icon('trash')}</button>
          </div></li>`;
      }).join('')}</ul>` : ''}
      ${other ? `<p class="subtle">Ещё ${other} в ${cur === 'uzs' ? 'долларах' : 'сумах'} — переключите валюту, чтобы их увидеть.</p>` : ''}`;
  }
  box.addEventListener('change', e => {
    const id = e.target.dataset.pick;
    if (!id) return;
    const i = compareIds.indexOf(id);
    if (e.target.checked && i < 0) { compareIds.push(id); if (compareIds.length > 2) compareIds.shift(); }
    if (!e.target.checked && i >= 0) compareIds.splice(i, 1);
    drawScenarios();
    if (compareIds.length === 2) box.querySelector('.compare')?.scrollIntoView({ block: 'nearest' });
  });
  box.addEventListener('click', async e => {
    const open = e.target.closest('[data-open]');
    if (open) {
      const sc = state.scenarios.find(s => s.id === open.dataset.open);
      if (!sc) return;
      if (sc.mode === 'reverse') {
        const { budget, ...rest } = sc.inputs;
        lastInputs.reverse = { ...rest };
      } else lastInputs.funnel = { ...sc.inputs };
      const hash = sc.mode === 'reverse' ? '#/calc/funnel?mode=reverse' : '#/calc/funnel';
      if (location.hash === hash) renderFunnel(main, { mode: sc.mode }); else location.hash = hash;
      window.scrollTo(0, 0);
      toast(`Открыт сценарий «${sc.name}»`);
      return;
    }
    const del = e.target.closest('[data-del]');
    if (del) {
      const sc = state.scenarios.find(s => s.id === del.dataset.del);
      if (!sc || !(await confirmDialog('Удалить сценарий?', `«${sc.name}» будет удалён.`))) return;
      deleteScenario(sc.id);
      drawScenarios();
    }
  });

  bindCurrency(main, rerender);
  update();
  drawScenarios();
}

function drawFunnel(stages, kpis, res, values) {
  const rows = [
    ['Показы', res.impressions, ''], ['Клики', res.clicks, 'ctr'], ['Лиды', res.leads, 'cr1'], ['Продажи', res.sales, 'cr2'],
  ];
  const max = Math.log10(Math.max(res.impressions, 10));
  stages.innerHTML = `<h2 class="block-title-sm">Воронка</h2><ol class="funnel">${rows.map(([name, n, key]) => {
    const w = Math.max(14, Math.log10(Math.max(n, 1)) / max * 100);
    const weak = res.bottleneck?.key === key;
    return `<li class="${weak ? 'weak' : ''}"><span class="bar" data-w="${w}"><b>${fmt(n)}</b></span>
      <span class="stage-name">${name}${key ? ` · ${fmt(values[key], '%')}` : ''}${weak ? ' · узкое место' : ''}</span></li>`;
  }).join('')}
    <li class="revenue"><span class="bar" data-w="100"><b>${fmt(res.revenue, MONEY)}</b></span><span class="stage-name">Выручка</span></li></ol>
    ${res.bottleneck ? `<p class="bottleneck">${icon('sparkle')}<span><b>Узкое место — ${esc(res.bottleneck.name.toLowerCase())}</b>: ${fmt(res.bottleneck.value, '%')} при ориентире ${fmt(res.bottleneck.benchmark, '%')}. Улучшение этого этапа даст самый большой прирост продаж.</span></p>`
      : '<p class="subtle">Все этапы на уровне ориентиров или выше.</p>'}`;
  stages.querySelectorAll('.bar[data-w]').forEach(b => { b.style.width = `${b.dataset.w}%`; });
  const romiLevel = res.romi > 0 ? 'good' : res.romi === 0 ? 'ok' : 'bad';
  const drrLevel = res.drr === null ? '' : res.drr < values.margin ? 'good' : 'bad';
  kpis.innerHTML = [
    ['ROMI', (res.romi > 0 ? '+' : '') + fmt(res.romi, '%'), romiLevel],
    ['Прибыль', fmt(res.profit, MONEY), res.profit >= 0 ? 'good' : 'bad'],
    ['ДРР', fmt(res.drr, '%'), drrLevel],
    ['CPC', fmt(res.cpc, MONEY), ''], ['CPL', fmt(res.cpl, MONEY), ''], ['CPA', fmt(res.cpa, MONEY), ''],
  ].map(([k, v, l]) => `<div class="card kpi${l ? ` kpi-${l}` : ''}"><small>${k}</small><strong>${v}</strong></div>`).join('');
}

function scenarioName(mode, v, res) {
  if (mode === 'reverse') {
    const what = v.goal === 'revenue' ? `выручка ${fmt(v.target, MONEY)}` : `${fmt(v.target)} ${v.goal === 'leads' ? 'заявок' : 'продаж'}`;
    return `${what} → ${fmt(res.budget, MONEY)}`;
  }
  return `${fmt(v.budget, MONEY)} → ${fmt(res.sales)} продаж`;
}

// Строки сравнения: better — какое направление изменения хорошее (1 — больше, −1 — меньше, 0 — нейтрально)
const COMPARE_ROWS = [
  ['Бюджет', s => s.inputs.budget, MONEY, 0], ['CPM', s => s.inputs.cpm, MONEY, -1], ['CTR', s => s.inputs.ctr, '%', 1],
  ['Конверсия в лид', s => s.inputs.cr1, '%', 1], ['Конверсия в продажу', s => s.inputs.cr2, '%', 1],
  ['Средний чек', s => s.inputs.aov, MONEY, 1], ['Маржинальность', s => s.inputs.margin, '%', 1],
  ['Лиды', (s, r) => r?.leads, '', 1], ['Продажи', (s, r) => r?.sales, '', 1], ['Выручка', (s, r) => r?.revenue, MONEY, 1],
  ['Прибыль', (s, r) => r?.profit, MONEY, 1], ['ROMI', (s, r) => r?.romi, '%', 1], ['ДРР', (s, r) => r?.drr, '%', -1],
  ['CPL', (s, r) => r?.cpl, MONEY, -1], ['CPA', (s, r) => r?.cpa, MONEY, -1],
];

// Компактные числа для таблицы сравнения: 34,3 млн сум, $4,2 тыс.
const compactNum = new Intl.NumberFormat('ru-RU', { notation: 'compact', maximumFractionDigits: 1 });
function fmtC(n, unit) {
  if (!Number.isFinite(n) || Math.abs(n) < 10000) return fmt(n, unit);
  const s = compactNum.format(Math.abs(n)).replace(/ /g, ' ');
  const sign = n < 0 ? '−' : '';
  if (unit === MONEY) return getCurrency() === 'usd' ? `${sign}$${s}` : `${sign}${s} сум`;
  return `${sign}${s}${unit ? ` ${unit}` : ''}`;
}

function compareHTML(a, b) {
  const ra = computeFunnel(a.inputs);
  const rb = computeFunnel(b.inputs);
  return `<div class="card compare">
    <ol class="compare-legend"><li><span class="compare-n">1</span>${esc(a.name)}</li><li><span class="compare-n">2</span>${esc(b.name)}</li></ol>
    <div class="table-wrap"><table>
    <thead><tr><th scope="col">Показатель</th><th scope="col"><span class="compare-n">1</span></th><th scope="col"><span class="compare-n">2</span></th><th scope="col">2 − 1</th></tr></thead>
    <tbody>${COMPARE_ROWS.map(([label, get, unit, better]) => {
      const x = get(a, ra), y = get(b, rb);
      const ok = Number.isFinite(x) && Number.isFinite(y);
      // Разница меньше погрешности округления — считаем равенством
      const d = !ok ? null : Math.abs(y - x) < 1e-9 * Math.max(1, Math.abs(x), Math.abs(y)) ? 0 : y - x;
      const tone = !ok || !d || !better ? '' : (d > 0) === (better > 0) ? 'is-good' : 'is-bad';
      const pct = ok && x && unit !== '%' ? `<small> ${d > 0 ? '+' : '−'}${fmt(Math.abs(d / x * 100), '%')}</small>` : '';
      const diff = !ok ? '—' : d === 0 ? '=' : `${d > 0 ? '+' : '−'}${fmtC(Math.abs(d), unit === '%' ? 'п. п.' : unit)}${pct}`;
      return `<tr><th scope="row">${label}</th><td>${fmtC(x, unit)}</td><td>${fmtC(y, unit)}</td><td class="${tone}">${diff}</td></tr>`;
    }).join('')}</tbody></table></div></div>`;
}

function aiPrompt(mode, v, res) {
  const inputs = `CPM ${fmt(v.cpm, MONEY)}, CTR ${fmt(v.ctr, '%')}, конверсия в лид ${fmt(v.cr1, '%')}, конверсия лида в продажу ${fmt(v.cr2, '%')}, средний чек ${fmt(v.aov, MONEY)}, маржинальность ${fmt(v.margin, '%')}`;
  const result = `${fmt(res.impressions)} показов → ${fmt(res.clicks)} кликов → ${fmt(res.leads)} лидов → ${fmt(res.sales)} продаж, выручка ${fmt(res.revenue, MONEY)}, прибыль ${fmt(res.profit, MONEY)}, ROMI ${fmt(res.romi, '%')}, ДРР ${fmt(res.drr, '%')}, CPA ${fmt(res.cpa, MONEY)}.`;
  const weak = res.bottleneck ? `Узкое место по ориентирам: ${res.bottleneck.name.toLowerCase()} (${fmt(res.bottleneck.value, '%')} при ориентире ${fmt(res.bottleneck.benchmark, '%')}).` : 'Все этапы на уровне ориентиров.';
  if (mode === 'reverse') {
    const goal = v.goal === 'revenue' ? `выручка ${fmt(v.target, MONEY)}` : `${fmt(v.target)} ${v.goal === 'leads' ? 'заявок' : 'продаж'}`;
    return `Я посчитал бюджет под цель. Цель на месяц: ${goal}.
Вводные: ${inputs}.
Нужный бюджет: ${fmt(res.budget, MONEY)}. Воронка: ${result}
${weak}
Оцени, реалистичны ли вводные, как снизить нужный бюджет и какие 5 шагов сделать, чтобы выйти на цель.`;
  }
  return `Разбери мою рекламную воронку.
Вводные: бюджет ${fmt(v.budget, MONEY)}, ${inputs}.
Результат: ${result}
${weak}
Объясни, что это значит, и предложи 5 конкретных шагов для роста ROMI.`;
}
