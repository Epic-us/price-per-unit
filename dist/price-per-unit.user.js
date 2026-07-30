// ==UserScript==
// @name         Цена за единицу — 5ka / Перекрёсток / Яндекс Еда
// @namespace    https://github.com/Epic-us/price-per-unit
// @version      0.1.0
// @description  Показывает ₽ за 100 г / литр / штуку рядом с каждым товаром и сортирует выдачу по удельной цене
// @author       Epic-us
// @license      MIT
// @homepageURL  https://github.com/Epic-us/price-per-unit
// @downloadURL  https://raw.githubusercontent.com/Epic-us/price-per-unit/main/dist/price-per-unit.user.js
// @updateURL    https://raw.githubusercontent.com/Epic-us/price-per-unit/main/dist/price-per-unit.user.js
// @match        https://5ka.ru/*
// @match        https://*.5ka.ru/*
// @match        https://www.perekrestok.ru/*
// @match        https://eda.yandex.ru/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

/* eslint-disable */
(function () {
'use strict';

/**
 * Парсер веса/объёма из названия товара.
 *
 * Развитие parseVolume из Monitor/03_parse_perekrestok.js с двумя главными
 * доработками: мультипаки («4х100 г», «2 x 0,5 л», «0,5 л х 6») и явное
 * разделение «сырого» значения и приведённого к базовой единице.
 *
 * Базовые единицы: 'kg' | 'l' | 'pcs'.
 */

const UNIT_MAP = {
  'миллилитр': { factor: 0.001, base: 'l' },
  'мл':        { factor: 0.001, base: 'l' },
  'литр':      { factor: 1,     base: 'l' },
  'л':         { factor: 1,     base: 'l' },
  'килограмм': { factor: 1,     base: 'kg' },
  'кг':        { factor: 1,     base: 'kg' },
  'грамм':     { factor: 0.001, base: 'kg' },
  'гр':        { factor: 0.001, base: 'kg' },
  'г':         { factor: 0.001, base: 'kg' },
  'шт':        { factor: 1,     base: 'pcs' },
  'штук':      { factor: 1,     base: 'pcs' },
};

// Порядок альтернатив важен: длинные варианты раньше коротких, иначе
// «мл» схлопнется в «л», а «кг» — в «г».
const UNIT_ALT = 'миллилитр|килограмм|литр|грамм|штук|шт|мл|кг|гр|л|г';

// (?![а-яё]) вместо \b — в JS граница слова не работает с кириллицей,
// иначе «г» матчился бы внутри «говядина».
const NUM = '\\d+(?:[.,]\\d+)?';
const TAIL = '(?![а-яё])';

// «4х100 г», «2 x 0,5 л», «6*200мл»
const MULTI_LEADING = new RegExp(`(\\d+)\\s*[x]\\s*(${NUM})\\s*(${UNIT_ALT})${TAIL}`, 'gi');
// «0,5 л х 6», «100 г x 4»
const MULTI_TRAILING = new RegExp(`(${NUM})\\s*(${UNIT_ALT})\\s*[x]\\s*(\\d+)${TAIL}`, 'gi');
// одиночное «250 мл»
const SINGLE = new RegExp(`(${NUM})\\s*(${UNIT_ALT})${TAIL}`, 'gi');

/** Приводит все варианты знака умножения к латинской 'x'. */
function normalize(raw) {
  return String(raw)
    .toLowerCase()
    .replace(/[х×✕*]/g, 'x')      // кириллическая «х», знак умножения, звёздочка
    .replace(/ /g, ' ')       // неразрывный пробел
    .replace(/\s+/g, ' ');
}

function toNumber(s) {
  return parseFloat(String(s).replace(',', '.'));
}

function build(value, unitKey, packs = 1) {
  const unit = UNIT_MAP[unitKey];
  if (!unit) return null;
  const total = value * packs;
  if (!isFinite(total) || total <= 0) return null;
  return {
    // сколько всего в упаковке, в базовой единице (кг / л / шт)
    amount: Math.round(total * unit.factor * 1e6) / 1e6,
    unit: unit.base,
    packs,
    // исходное значение одной штуки — для отладки и вывода
    perPack: value,
    perPackUnit: unitKey,
  };
}

/**
 * @param {string} rawName название товара как отдаёт магазин
 * @returns {{amount:number, unit:'kg'|'l'|'pcs', packs:number}|null}
 */
function parseAmount(rawName) {
  if (!rawName) return null;
  const s = normalize(rawName);

  // Мультипаки приоритетнее одиночных: «4х100 г» это 0.4 кг, а не 0.1.
  const lead = [...s.matchAll(MULTI_LEADING)];
  if (lead.length) {
    const m = lead[lead.length - 1];
    const r = build(toNumber(m[2]), m[3], parseInt(m[1], 10));
    if (r) return r;
  }

  const trail = [...s.matchAll(MULTI_TRAILING)];
  if (trail.length) {
    const m = trail[trail.length - 1];
    const r = build(toNumber(m[1]), m[2], parseInt(m[3], 10));
    if (r) return r;
  }

  // Одиночное: берём ПОСЛЕДНЕЕ вхождение — объём почти всегда в конце
  // названия, а первое число часто оказывается жирностью или сортом.
  const single = [...s.matchAll(SINGLE)];
  if (!single.length) return null;
  const m = single[single.length - 1];
  return build(toNumber(m[1]), m[2]);
}

/** Настройки того, в чём показывать цену для каждой базовой единицы. */
const BASIS = {
  kg:  { per: 0.1, label: '100 г' },  // ₽ за 100 г
  l:   { per: 1,   label: 'л' },      // ₽ за литр
  pcs: { per: 1,   label: 'шт' },     // ₽ за штуку
};

/**
 * Цена за базовую единицу.
 * @param {number} price цена за упаковку, ₽
 * @param {{amount:number, unit:string}} amount результат parseAmount
 * @returns {{value:number, label:string, unit:string}|null}
 */
function pricePerUnit(price, amount) {
  if (!amount || !isFinite(price) || price <= 0 || amount.amount <= 0) return null;
  const basis = BASIS[amount.unit];
  if (!basis) return null;
  return {
    value: Math.round((price / amount.amount) * basis.per * 100) / 100,
    label: basis.label,
    unit: amount.unit,
  };
}



/* ---------------------------------------------------------- */

/**
 * Извлечение цены, названия и фасовки из карточки товара.
 *
 * Порядок источников — от надёжного к отчаянному:
 *
 *   1. Микроразметка schema.org. У 5ka.ru в карточке лежат
 *      <meta itemprop="price" content="4000.0"> — чистое число. Старая цена
 *      отличается тем, что завёрнута в itemprop="priceSpecification".
 *   2. Текст. Здесь две ловушки, обе встречены на живых страницах:
 *      - у 5ka цена разорвана на узлы <span>4 500</span><span>00</span><span>₽</span>,
 *        и наивная склейка даёт «4 50000 ₽» — 450 тысяч рублей;
 *      - у Перекрёстка цена упаковки подписана как «108,99 ₽/шт», и если
 *        считать всякий суффикс после ₽ признаком удельной цены, то цена
 *        товара пропадёт целиком.
 *
 * Поэтому суффикс после валюты разбирается по смыслу: «/шт» — это цена за
 * упаковку, а «/кг» и «/л» — уже посчитанная магазином удельная цена.
 */

// Служебный разделитель между текстовыми узлами. Управляющий символ, которого
// заведомо нет в разметке, — по нему безопасно чинить разорванные цены.
const SEP = '\u0001';

// Число + валюта + необязательный суффикс единицы.
const PRICE_RE =
  /(\d[\d   ]*(?:[.,]\d{1,2})?)\s*(?:₽|руб\.?|р\.)\s*(?:\/\s*|за\s+)?(100\s*мл|100\s*г|кг|мл|шт|л|г)?/gi;

// Подпись «цена за кг» стоит перед числом, а не после.
const PREFIX_HINT = /(?:цена\s+)?за\s+(кг|л|100\s*г|100\s*мл)\b/i;

// Суффиксы, которые означают удельную цену, а не цену упаковки.
// «шт» сюда сознательно не входит: «108,99 ₽/шт» — это цена пачки.
const PER_UNIT_SUFFIX = {
  'кг': { unit: 'kg', factor: 0.1 },    // ₽/кг -> ₽/100 г
  'л': { unit: 'l', factor: 1 },
  '100г': { unit: 'kg', factor: 1 },
  '100мл': { unit: 'l', factor: 0.1 },  // ₽/100 мл -> ₽/л
};

const AMOUNT_ONLY = /^\s*\d+(?:[.,]\d+)?\s*(мл|кг|гр|г|л|шт)\.?\s*$/i;

function toNumber(s) {
  return parseFloat(String(s).replace(/[\s  ]/g, '').replace(',', '.'));
}

function suffixKey(raw) {
  return raw ? raw.toLowerCase().replace(/\s+/g, '') : null;
}

/* ----------------------------- источник 1: микроразметка ------------------ */

function microdataPrices(card) {
  const nodes = [...card.querySelectorAll('[itemprop="price"]')];
  if (!nodes.length) return [];

  // priceSpecification описывает справочную (старую) цену — это не то,
  // что покупатель заплатит на кассе.
  const current = nodes.filter((n) => !n.closest('[itemprop="priceSpecification"]'));

  return (current.length ? current : nodes)
    .map((n) => toNumber(n.getAttribute('content') ?? n.textContent))
    .filter((v) => isFinite(v) && v > 0);
}

/* ------------------------------ источник 2: текст ------------------------- */

/**
 * Текст элемента с разделителями между текстовыми узлами и сшиванием копеек.
 * «4 500» + «00» + «₽»  ->  «4 500,00 ₽»
 */
function readableText(el) {
  const parts = [];
  const walk = (n) => {
    if (n.nodeType === 3) {
      const t = n.textContent.trim();
      if (t) parts.push(t);
      return;
    }
    if (n.nodeType !== 1) return;
    for (const k of n.childNodes) walk(k);
  };
  walk(el);
  return parts
    .join(SEP)
    .replace(new RegExp(`(\\d)${SEP}(\\d{2})${SEP}?(?=\\s*(?:₽|руб))`, 'g'), '$1,$2 ')
    .replace(new RegExp(SEP, 'g'), ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isStruckThrough(el, win) {
  for (let n = el, i = 0; n && n.nodeType === 1 && i < 4; n = n.parentElement, i++) {
    const cs = win.getComputedStyle(n);
    if (cs && /line-through/.test(cs.textDecorationLine || cs.textDecoration || '')) return true;
    if (/old|strike|crossed|regular-price/i.test(String(n.className) || '')) return true;
  }
  return false;
}

/** Листовые элементы с валютой — точки, вокруг которых собирается цена. */
function findPriceLeaves(root) {
  const out = [];
  const walk = (el) => {
    let hasElementChild = false;
    for (const k of el.children) { hasElementChild = true; walk(k); }
    if (!hasElementChild && /₽|руб\.?|\dр\./i.test(el.textContent || '')) out.push(el);
  };
  walk(root);
  return out;
}

/**
 * @returns {{pack:number[], perUnit:Array<{value:number, unit:string}>}}
 */
function textPrices(card, win) {
  const pack = [];
  const perUnit = [];

  // Валюта и число часто лежат в соседних узлах, поэтому разбираем не лист,
  // а его ближайшего предка — там уже собрана вся цена целиком.
  const leaves = findPriceLeaves(card);
  const blocks = new Set(leaves.map((l) => l.parentElement || l));
  const scan = blocks.size ? [...blocks] : [card];

  for (const el of scan) {
    if (isStruckThrough(el, win)) continue;
    const text = readableText(el);
    const prefix = text.match(PREFIX_HINT);
    const forced = prefix ? PER_UNIT_SUFFIX[suffixKey(prefix[1])] : null;

    PRICE_RE.lastIndex = 0;
    let m;
    while ((m = PRICE_RE.exec(text)) !== null) {
      const value = toNumber(m[1]);
      if (!isFinite(value) || value <= 0) continue;
      const spec = forced || PER_UNIT_SUFFIX[suffixKey(m[2])];
      if (spec) perUnit.push({ value: Math.round(value * spec.factor * 100) / 100, unit: spec.unit });
      else pack.push(value);
    }
  }
  return { pack, perUnit };
}

/* ---------------------------------- API ----------------------------------- */

/**
 * @returns {{price:number|null, source:'microdata'|'text'|null,
 *            storePerUnit:{value:number, unit:string}|null}}
 */
function extractPrice(card, win) {
  const { pack, perUnit } = textPrices(card, win);
  const storePerUnit = perUnit.length
    ? perUnit.reduce((a, b) => (b.value < a.value ? b : a))
    : null;

  const micro = microdataPrices(card);
  if (micro.length) return { price: Math.min(...micro), source: 'microdata', storePerUnit };
  if (pack.length) return { price: Math.min(...pack), source: 'text', storePerUnit };

  return { price: null, source: null, storePerUnit };
}

/**
 * Название товара.
 *
 * Кандидаты берутся только среди листовых элементов: если брать любые, то у
 * карточки без микроразметки «самым длинным текстом» окажется склейка всего
 * её содержимого вместе с ценой и рейтингом.
 */
function extractTitle(card) {
  const meta = card.querySelector('[itemprop="name"]');
  if (meta) {
    const v = (meta.getAttribute('content') || meta.textContent || '').trim();
    if (v.length > 3) return v;
  }

  const leaves = [];
  const walk = (el) => {
    if (el.children.length) { for (const k of el.children) walk(k); return; }
    const t = (el.textContent || '').trim();
    if (t) leaves.push(t);
  };
  walk(card);

  const named = leaves.filter((t) =>
    t.length > 8 && t.length < 220 && !/₽|руб/.test(t) && /[а-яёa-z]{3}/i.test(t));
  if (named.length) return named.sort((a, b) => b.length - a.length)[0];

  const img = card.querySelector('img[alt]');
  return img && img.alt.trim().length > 3 ? img.alt.trim() : (card.textContent || '').trim();
}

/**
 * Отдельная строка с фасовкой («3 кг», «300 гр»), которую сеть печатает рядом
 * с названием. Запасной источник, если из названия вес не вытащился.
 */
function extractAmountLabel(card) {
  const found = [];
  const walk = (el) => {
    if (el.children.length) { for (const k of el.children) walk(k); return; }
    const t = (el.textContent || '').trim();
    if (AMOUNT_ONLY.test(t)) found.push(t);
  };
  walk(card);
  return found[0] || null;
}



/* ---------------------------------------------------------- */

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
function findCards(root, win) {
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

function analyze(card, win) {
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

function run() {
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

function start(win = window, opts = {}) {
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

const CSS = `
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


/* --------------------------- инициализация -------------------------------- */

(function boot() {
  const style = document.createElement('style');
  style.textContent = CSS;
  (document.head || document.documentElement).appendChild(style);

  const go = () => start(window);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', go, { once: true });
  } else {
    go();
  }
})();

})();
