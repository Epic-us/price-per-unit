/**
 * Движок: находит карточки товаров на странице каталога, считает
 * ₽ за базовую единицу, вешает бейдж и пересортировывает выдачу.
 *
 * Принципиально не привязан к классам конкретной сети — у 5ka это
 * сгенерированные Chakra-хеши вида css-1ithg8s, они меняются от сборки
 * к сборке. Грид товаров ищется структурно: берём все «семена» (узлы с
 * ценой), поднимаемся от каждого вверх и выбираем предка, у которого
 * максимальное число прямых детей содержит ровно по одному семени.
 * Это и есть контейнер каталога, а его дети — карточки.
 */

import { parseAmount, pricePerUnit } from './unit-parser.js';
import { extractPrice, extractTitle, extractAmountLabel, findPriceLeaves } from './price-parser.js';

const MARK = 'ppu';

const state = {
  sort: true,
  minCards: 3,
  cards: [],
  container: null,
  win: null,
  doc: null,
};

/* ------------------------------ поиск карточек ---------------------------- */

function depthOf(el, root) {
  let d = 0;
  for (let n = el; n && n !== root; n = n.parentElement) d++;
  return d;
}

/**
 * Узлы, вокруг которых собирается карточка. Микроразметка точнее текста:
 * <meta itemprop="price"> стоит ровно один-два раза на товар, тогда как
 * значков ₽ в карточке может быть сколько угодно.
 */
function findSeeds(root) {
  const micro = [...root.querySelectorAll('[itemprop="price"]')];
  return micro.length >= state.minCards ? micro : findPriceLeaves(root);
}

/**
 * @returns {{container:Element|null, cards:Element[]}}
 */
export function findCards(root, win) {
  const seeds = findSeeds(root);
  if (seeds.length < state.minCards) return { container: null, cards: [] };

  // Для каждого предка запоминаем, какие его прямые дети лежат на пути
  // хотя бы к одному семени. Сколько таких детей — столько карточек.
  const byParent = new Map();
  for (const seed of seeds) {
    let child = seed;
    for (let p = seed.parentElement; p && p !== root.parentElement; child = p, p = p.parentElement) {
      let set = byParent.get(p);
      if (!set) byParent.set(p, (set = new Set()));
      set.add(child);
    }
  }

  let best = null;
  for (const [parent, kids] of byParent) {
    if (kids.size < state.minCards) continue;
    const depth = depthOf(parent, root);
    // Больше карточек — лучше. При равенстве берём тот, что глубже:
    // он плотнее облегает грид и не захватывает шапку со фильтрами.
    if (!best || kids.size > best.count || (kids.size === best.count && depth > best.depth)) {
      best = { container: parent, kids, count: kids.size, depth };
    }
  }
  if (!best) return { container: null, cards: [] };

  // Порядок DOM (4 = DOCUMENT_POSITION_FOLLOWING; константа зашита числом,
  // чтобы не зависеть от глобального Node — его нет в node.js).
  const cards = [...best.kids].sort((a, b) => (a.compareDocumentPosition(b) & 4 ? -1 : 1));
  return { container: best.container, cards };
}

/* ------------------------------- разбор карточки -------------------------- */

export function analyze(card, win) {
  const { price, source } = extractPrice(card, win);
  const title = extractTitle(card);

  // Название приоритетнее отдельной строки с фасовкой: у товаров вроде
  // «Трусы впитывающие … 30 шт» сеть печатает вес брутто (1.866 кг),
  // и ₽ за 100 г такой упаковки не значат ничего.
  let amount = parseAmount(title);
  if (!amount) {
    const label = extractAmountLabel(card);
    if (label) amount = parseAmount(label);
  }

  return { card, title, price, priceSource: source, amount, ppu: pricePerUnit(price, amount) };
}

/* ---------------------------------- бейдж --------------------------------- */

function fmt(n) {
  if (n >= 1000) return Math.round(n).toLocaleString('ru-RU');
  if (n >= 100) return String(Math.round(n));
  return n.toFixed(n < 10 ? 2 : 1).replace('.', ',');
}

/**
 * @param {Map<string, number>} bestByUnit минимум отдельно по кг, л и шт —
 *   подсвечивать «самое дешёвое» через все единицы сразу нельзя.
 */
function renderBadge(item, bestByUnit) {
  const { card, ppu } = item;
  let badge = card.querySelector(`.${MARK}-badge`);
  if (!ppu) {
    if (badge) badge.remove();
    delete card.dataset[`${MARK}Ppu`];
    return;
  }
  if (!badge) {
    badge = state.doc.createElement('div');
    badge.className = `${MARK}-badge`;
    if (state.win.getComputedStyle(card).position === 'static') card.style.position = 'relative';
    card.appendChild(badge);
  }
  const best = bestByUnit.get(ppu.unit);
  badge.textContent = `${fmt(ppu.value)} ₽ / ${ppu.label}`;
  badge.dataset.best = best !== undefined && Math.abs(ppu.value - best) < 1e-9 ? '1' : '0';
  card.dataset[`${MARK}Ppu`] = String(ppu.value);
}

/* -------------------------------- сортировка ------------------------------ */

function canUseOrder(container, win) {
  const d = win.getComputedStyle(container).display;
  return d === 'flex' || d === 'inline-flex' || d === 'grid' || d === 'inline-grid';
}

/**
 * Порядок сортировки.
 *
 * Сравнивать ₽/100 г с ₽/л и ₽/шт нельзя — это разные величины. Поэтому
 * товары сначала группируются по базовой единице: вперёд идёт самая
 * массовая группа в выдаче (в категории «Кофе» это вес, в «Воде» — объём),
 * за ней остальные, и уже внутри каждой группы — по возрастанию цены.
 * Товары без распознанной фасовки уходят в конец.
 */
function sortOrder(items) {
  const withPpu = items.filter((i) => i.ppu);
  const freq = new Map();
  for (const i of withPpu) freq.set(i.ppu.unit, (freq.get(i.ppu.unit) || 0) + 1);
  const rank = [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .reduce((acc, [unit], idx) => acc.set(unit, idx), new Map());

  return withPpu.sort((a, b) =>
    rank.get(a.ppu.unit) - rank.get(b.ppu.unit) || a.ppu.value - b.ppu.value);
}

/**
 * Там, где контейнер flex/grid, сортируем через CSS `order` — это не трогает
 * DOM и потому переживает перерисовку React. Иначе переставляем узлы физически.
 */
function applySort(items, container, win) {
  const sortable = sortOrder(items);
  const rest = items.filter((i) => !i.ppu);

  if (canUseOrder(container, win)) {
    sortable.forEach((it, idx) => { it.card.style.order = String(idx); });
    rest.forEach((it) => { it.card.style.order = String(sortable.length + 500); });
  } else {
    const frag = state.doc.createDocumentFragment();
    [...sortable, ...rest].forEach((it) => frag.appendChild(it.card));
    container.appendChild(frag);
  }
}

function clearSort(items) {
  items.forEach((it) => { it.card.style.order = ''; });
}

/* ---------------------------------- прогон -------------------------------- */

export function run() {
  const { container, cards } = findCards(state.doc.body, state.win);
  if (!container) {
    updatePanel({ total: 0, parsed: 0 });
    return { total: 0, parsed: 0 };
  }
  state.container = container;

  const items = cards.map((c) => analyze(c, state.win));
  const parsed = items.filter((i) => i.ppu);

  const bestByUnit = new Map();
  for (const i of parsed) {
    const cur = bestByUnit.get(i.ppu.unit);
    if (cur === undefined || i.ppu.value < cur) bestByUnit.set(i.ppu.unit, i.ppu.value);
  }

  items.forEach((i) => renderBadge(i, bestByUnit));
  if (state.sort) applySort(items, container, state.win);
  else clearSort(items);

  state.cards = items;
  const stats = { total: items.length, parsed: parsed.length };
  updatePanel(stats);
  return stats;
}

/* --------------------------------- панель --------------------------------- */

let panelEl = null;

function buildPanel() {
  const p = state.doc.createElement('div');
  p.className = `${MARK}-panel`;
  p.innerHTML = `
    <div class="${MARK}-panel__row">
      <strong>₽ за единицу</strong>
      <button class="${MARK}-panel__close" title="Скрыть">×</button>
    </div>
    <label class="${MARK}-panel__row ${MARK}-panel__toggle">
      <input type="checkbox" class="${MARK}-sort" ${state.sort ? 'checked' : ''}>
      <span>сортировать по ₽/ед.</span>
    </label>
    <div class="${MARK}-panel__stats"></div>
  `;
  p.querySelector(`.${MARK}-sort`).addEventListener('change', (e) => {
    state.sort = e.target.checked;
    run();
  });
  p.querySelector(`.${MARK}-panel__close`).addEventListener('click', () => p.remove());
  state.doc.body.appendChild(p);
  return p;
}

function updatePanel(stats) {
  if (!panelEl || !panelEl.isConnected) panelEl = buildPanel();
  panelEl.querySelector(`.${MARK}-panel__stats`).textContent = stats.total
    ? `${stats.parsed} из ${stats.total} карточек с весом`
    : 'карточки не найдены';
}

/* ---------------------------------- старт --------------------------------- */

export function start(win = window, opts = {}) {
  state.win = win;
  state.doc = win.document;
  Object.assign(state, opts);

  let timer = null;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { try { run(); } catch (e) { console.warn('[ppu]', e); } }, 400);
  };

  schedule();
  new win.MutationObserver((muts) => {
    // Игнорируем собственные вставки, иначе observer зациклится сам на себе.
    let external = false;
    for (const m of muts) {
      const t = m.target;
      if (t && t.nodeType === 1 && String(t.className || '').startsWith(MARK)) continue;
      for (const n of m.addedNodes) {
        if (n.nodeType === 1 && String(n.className || '').startsWith(MARK)) continue;
        external = true;
      }
      if (m.removedNodes.length) external = true;
    }
    if (external) schedule();
  }).observe(state.doc.body, { childList: true, subtree: true });

  win.addEventListener('popstate', schedule);
  return { run, state };
}

export const CSS = `
.${MARK}-badge{
  position:absolute; top:6px; left:6px; z-index:20;
  background:#1f2933; color:#fff; font:600 11px/1.4 system-ui,-apple-system,sans-serif;
  padding:3px 6px; border-radius:6px; pointer-events:none; letter-spacing:.2px;
  box-shadow:0 1px 3px rgba(0,0,0,.3); white-space:nowrap;
}
.${MARK}-badge[data-best="1"]{ background:#12855a; }
.${MARK}-panel{
  position:fixed; right:12px; bottom:12px; z-index:2147483000;
  background:#fff; color:#1f2933; border:1px solid #d6dde3; border-radius:10px;
  padding:10px 12px; min-width:190px; font:13px/1.5 system-ui,-apple-system,sans-serif;
  box-shadow:0 6px 20px rgba(0,0,0,.18);
}
.${MARK}-panel__row{ display:flex; align-items:center; gap:6px; justify-content:space-between; }
.${MARK}-panel__toggle{ margin-top:6px; justify-content:flex-start; cursor:pointer; }
.${MARK}-panel__close{
  border:0; background:transparent; font-size:18px; line-height:1; cursor:pointer; color:#7b8794;
}
.${MARK}-panel__stats{ margin-top:6px; color:#7b8794; font-size:12px; }
@media (prefers-color-scheme: dark){
  .${MARK}-panel{ background:#1f2933; color:#e4e7eb; border-color:#3e4c59; }
  .${MARK}-panel__stats{ color:#9aa5b1; }
}
`;
