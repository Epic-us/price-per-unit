/**
 * Движок: находит карточки товаров на странице каталога, считает
 * ₽ за базовую единицу, вешает бейдж и пересортировывает выдачу.
 *
 * Привязываться к классам бесполезно: у 5ka это сгенерированные Chakra-хеши
 * (css-1ithg8s), у Перекрёстка — styled-components (sc-hKgJUU). Поэтому
 * карточка ищется структурно.
 *
 * Карточка — самый внешний предок ценника, который не захватывает ценники
 * соседей. Дальше карточки группируются по «подписи» родителя (тег + классы),
 * а не по самому родителю: у Перекрёстка товары разложены по строкам
 * .product-list-line по четыре штуки, и группировка по конкретному родителю
 * нашла бы четыре товара вместо пятидесяти.
 */

import { parseAmount, pricePerUnit, BASIS } from './unit-parser.js';
import { extractPrice, extractTitle, extractAmountLabel, findPriceLeaves } from './price-parser.js';

const MARK = 'ppu';

const state = {
  sort: true,
  minCards: 3,
  cards: [],
  containers: [],
  original: null,
  win: null,
  doc: null,
};

const inDomOrder = (a, b) => (a.compareDocumentPosition(b) & 4 ? -1 : 1);

/* ------------------------------ поиск карточек ---------------------------- */

/**
 * Узлы, вокруг которых собирается карточка. Микроразметка точнее текста:
 * <meta itemprop="price"> стоит один-два раза на товар, тогда как значков ₽
 * в карточке может быть сколько угодно.
 */
function findSeeds(root) {
  const micro = [...root.querySelectorAll('[itemprop="price"]')];
  return micro.length >= state.minCards ? micro : findPriceLeaves(root);
}

function depthOf(el, root) {
  let d = 0;
  for (let n = el; n && n !== root; n = n.parentElement) d++;
  return d;
}

/**
 * Отсев блоков, которые содержат цену, но товаром не являются.
 *
 * Без него побеждает не грид, а внутренний блок цен: у 5ka в карточке два
 * ценника (акционный и зачёркнутый) в отдельных дивах, и по числу «детей с
 * ценой» такой блок даёт вдвое больше совпадений, чем сам каталог.
 * У товара есть картинка или ссылка; у голого блока цен — нет.
 */
function looksLikeProduct(el) {
  if (el.querySelector('img, a[href]')) return true;
  const t = (el.textContent || '').replace(/\s+/g, ' ');
  return t.length > 20 && /[а-яё]{4}/i.test(t);
}

/**
 * @returns {{cards:Element[], containers:Element[]}}
 */
export function findCards(root, win) {
  const seeds = findSeeds(root);
  if (seeds.length < state.minCards) return { cards: [], containers: [] };

  // Для каждого предка запоминаем, какие его прямые дети лежат на пути
  // хотя бы к одному ценнику.
  const byParent = new Map();
  for (const seed of seeds) {
    let child = seed;
    for (let p = seed.parentElement; p && p !== root.parentElement; child = p, p = p.parentElement) {
      let set = byParent.get(p);
      if (!set) byParent.set(p, (set = new Set()));
      set.add(child);
    }
  }

  // Группируем не по самому родителю, а по его подписи (тег + классы).
  // У Перекрёстка товары разложены по строкам .product-list-line по четыре
  // штуки: группировка по конкретному родителю нашла бы четыре товара
  // вместо пятидесяти двух.
  const bySignature = new Map();
  for (const [parent, kids] of byParent) {
    const cards = [...kids].filter(looksLikeProduct);
    if (!cards.length) continue;
    const sig = `${parent.tagName}|${String(parent.className || '')}`;
    let g = bySignature.get(sig);
    if (!g) bySignature.set(sig, (g = { cards: [], containers: [], depth: depthOf(parent, root) }));
    g.cards.push(...cards);
    g.containers.push(parent);
  }

  // Больше карточек — лучше. При равенстве берём тот уровень, что выше: ниже
  // идут цепочки одиночных обёрток вокруг каждой карточки, и если спуститься
  // в них, в каждом «контейнере» окажется по одному товару и сортировать
  // станет нечего.
  let best = null;
  for (const g of bySignature.values()) {
    if (g.cards.length < state.minCards) continue;
    if (!best || g.cards.length > best.cards.length ||
        (g.cards.length === best.cards.length && g.depth < best.depth)) best = g;
  }
  if (!best) return { cards: [], containers: [] };

  return {
    cards: best.cards.sort(inDomOrder),
    containers: best.containers.sort(inDomOrder),
  };
}

/* ------------------------------- разбор карточки -------------------------- */

export function analyze(card, win) {
  const { price, source, storePerUnit } = extractPrice(card, win);
  const title = extractTitle(card);

  // Название приоритетнее отдельной строки с фасовкой: у товаров вроде
  // «Трусы впитывающие … 30 шт» сеть печатает вес брутто (1.866 кг),
  // и ₽ за 100 г такой упаковки не значат ничего.
  let amount = parseAmount(title);
  if (!amount) {
    const label = extractAmountLabel(card);
    if (label) amount = parseAmount(label);
  }

  let ppu = pricePerUnit(price, amount);

  // Если фасовку разобрать не удалось, но магазин сам напечатал «₽/кг» —
  // берём его число. Так спасаются весовые товары без указанного веса.
  if (!ppu && storePerUnit && BASIS[storePerUnit.unit]) {
    ppu = { value: storePerUnit.value, label: BASIS[storePerUnit.unit].label, unit: storePerUnit.unit };
  }

  return { card, title, price, priceSource: source, amount, ppu };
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

/**
 * Сравнивать ₽/100 г с ₽/л и ₽/шт нельзя — это разные величины. Поэтому
 * товары сначала группируются по базовой единице: вперёд идёт самая массовая
 * группа в выдаче (в категории «Кофе» это вес, в «Воде» — объём), за ней
 * остальные, и уже внутри каждой группы — по возрастанию цены.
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

function canUseOrder(container, win) {
  const d = win.getComputedStyle(container).display;
  return d === 'flex' || d === 'inline-flex' || d === 'grid' || d === 'inline-grid';
}

function domSequence(containers) {
  const out = [];
  for (const c of containers) for (const ch of c.children) out.push(ch);
  return out;
}

function sameSequence(a, b) {
  return a.length === b.length && a.every((el, i) => el === b[i]);
}

function applySort(items, containers, win) {
  const desired = [...sortOrder(items), ...items.filter((i) => !i.ppu)].map((i) => i.card);

  // Один контейнер и он flex/grid — хватает CSS `order`. Это не трогает DOM,
  // поэтому перерисовка React ничего не ломает.
  if (containers.length === 1 && canUseOrder(containers[0], win)) {
    desired.forEach((card, idx) => { card.style.order = String(idx); });
    return;
  }

  // Иначе карточки переставляются физически. Раскладка по строкам-обёрткам
  // сохраняется: каждая строка получает столько карточек, сколько в ней было,
  // иначе поедет вёрстка грида.
  if (sameSequence(domSequence(containers), desired)) return;  // уже отсортировано

  const capacity = containers.map(
    (c) => desired.filter((card) => card.parentElement === c).length);

  let k = 0;
  containers.forEach((c, idx) => {
    const frag = state.doc.createDocumentFragment();
    const take = idx === containers.length - 1 ? desired.length - k : capacity[idx];
    for (let j = 0; j < take && k < desired.length; j++, k++) frag.appendChild(desired[k]);
    c.appendChild(frag);
  });
}

function rememberOriginal(cards) {
  if (state.original) return;
  state.original = cards.map((card) => ({
    card,
    parent: card.parentElement,
    next: card.nextElementSibling,
  }));
}

function clearSort() {
  for (const item of state.cards) item.card.style.order = '';
  if (!state.original) return;
  for (const { card, parent, next } of state.original) {
    if (parent && parent.isConnected) parent.insertBefore(card, next && next.isConnected ? next : null);
  }
}

/* ---------------------------------- прогон -------------------------------- */

export function run() {
  const { cards, containers } = findCards(state.doc.body, state.win);
  if (!cards.length) {
    updatePanel({ total: 0, parsed: 0 });
    return { total: 0, parsed: 0 };
  }
  state.containers = containers;
  rememberOriginal(cards);

  const items = cards.map((c) => analyze(c, state.win));
  const parsed = items.filter((i) => i.ppu);

  const bestByUnit = new Map();
  for (const i of parsed) {
    const cur = bestByUnit.get(i.ppu.unit);
    if (cur === undefined || i.ppu.value < cur) bestByUnit.set(i.ppu.unit, i.ppu.value);
  }

  items.forEach((i) => renderBadge(i, bestByUnit));
  state.cards = items;

  if (state.sort) applySort(items, containers, state.win);
  else clearSort();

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
  state.original = null;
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
