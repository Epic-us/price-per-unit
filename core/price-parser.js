/**
 * Извлечение цены, названия и веса из карточки товара.
 *
 * Порядок источников — от надёжного к отчаянному:
 *
 *   1. Микроразметка schema.org. У 5ka.ru (и у большинства сетей на Chakra/Next)
 *      в карточке лежат <meta itemprop="price" content="4000.0">. Это чистое
 *      число без форматирования — брать надо именно его.
 *   2. Текст с ремонтом копеек. В вёрстке 5ka цена разорвана на три узла:
 *      <span>4 500</span><span>00</span><span>₽</span>. Наивная склейка даёт
 *      «4 50000 ₽» — 450 000 рублей. Поэтому текст собирается с разделителями
 *      между узлами и копейки сшиваются отдельным правилом.
 *
 * Старая (зачёркнутая) цена отсекается двумя способами: по микроразметке она
 * лежит внутри itemprop="priceSpecification", по вёрстке — под line-through.
 */

// Служебный разделитель между текстовыми узлами. Управляющий символ, которого
// заведомо нет в разметке, — по нему безопасно чинить разорванные цены.
const SEP = '';

// Цена в уже нормализованном тексте: «1 299,90 ₽», «129.9 руб», «1299₽».
const PRICE_RE = /(\d[\d   ]*(?:[.,]\d{1,2})?)\s*(?:₽|руб\.?|р\.)/gi;

// Подписи, рядом с которыми магазин сам печатает удельную цену.
const PER_UNIT_HINT = /за\s*(кг|л|100\s*г|100\s*мл|шт)|\/\s*(кг|л|шт)/i;

const AMOUNT_ONLY = /^\s*\d+(?:[.,]\d+)?\s*(мл|кг|гр|г|л|шт)\.?\s*$/i;

function toNumber(s) {
  return parseFloat(String(s).replace(/[\s  ]/g, '').replace(',', '.'));
}

/* ----------------------------- источник 1: микроразметка ------------------ */

function microdataPrices(card) {
  const nodes = [...card.querySelectorAll('[itemprop="price"]')];
  if (!nodes.length) return [];

  // priceSpecification описывает справочную (старую) цену — это не то,
  // что покупатель заплатит на кассе.
  const current = nodes.filter((n) => !n.closest('[itemprop="priceSpecification"]'));
  const pool = current.length ? current : nodes;

  return pool
    .map((n) => toNumber(n.getAttribute('content') ?? n.textContent))
    .filter((v) => isFinite(v) && v > 0);
}

/* ------------------------------ источник 2: текст ------------------------- */

/**
 * Текст элемента с разделителями между текстовыми узлами и сшиванием копеек.
 * «4 500» + «00» + «₽»  ->  «4 500,00 ₽»
 */
export function readableText(el) {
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
  const raw = parts.join(SEP);
  return raw
    // рубли, копейки и знак валюты разными узлами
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
export function findPriceLeaves(root) {
  const out = [];
  const walk = (el) => {
    let hasElementChild = false;
    for (const k of el.children) { hasElementChild = true; walk(k); }
    if (!hasElementChild) {
      const t = el.textContent || '';
      if (/₽|руб\.?|р\./i.test(t)) out.push(el);
    }
  };
  walk(root);
  return out;
}

function textPrices(card, win) {
  const out = [];
  // Валюта и число часто в соседних узлах, поэтому разбираем не лист,
  // а его ближайшего предка — там уже собрана вся цена целиком.
  const leaves = findPriceLeaves(card);
  const blocks = new Set(leaves.map((l) => l.parentElement || l));
  const scan = blocks.size ? [...blocks] : [card];

  for (const el of scan) {
    if (isStruckThrough(el, win)) continue;
    const t = readableText(el);
    if (PER_UNIT_HINT.test(t)) continue;
    PRICE_RE.lastIndex = 0;
    let m;
    while ((m = PRICE_RE.exec(t)) !== null) {
      const v = toNumber(m[1]);
      if (isFinite(v) && v > 0) out.push(v);
    }
  }
  return out;
}

/* ---------------------------------- API ----------------------------------- */

/**
 * @returns {{price:number|null, source:'microdata'|'text'|null}}
 */
export function extractPrice(card, win) {
  const micro = microdataPrices(card);
  if (micro.length) return { price: Math.min(...micro), source: 'microdata' };

  const text = textPrices(card, win);
  if (text.length) return { price: Math.min(...text), source: 'text' };

  return { price: null, source: null };
}

/** Название товара: сначала микроразметка, потом эвристика по тексту. */
export function extractTitle(card) {
  const meta = card.querySelector('[itemprop="name"]');
  if (meta) {
    const v = (meta.getAttribute('content') || meta.textContent || '').trim();
    if (v.length > 3) return v;
  }
  const img = card.querySelector('img[alt]');
  if (img && img.alt.trim().length > 3) return img.alt.trim();

  const cands = [...card.querySelectorAll('a, h1, h2, h3, h4, p, span, div')]
    .map((el) => (el.textContent || '').trim())
    .filter((t) => t.length > 6 && t.length < 220 && !/₽|руб/.test(t));
  return cands.sort((a, b) => b.length - a.length)[0] || (card.textContent || '').trim();
}

/**
 * Отдельная строка с фасовкой («3 кг», «450 г»), которую сеть печатает
 * под названием. Запасной источник, если из названия вес не вытащился.
 */
export function extractAmountLabel(card) {
  for (const el of card.querySelectorAll('p, span, div')) {
    if (el.children.length) continue;
    const t = (el.textContent || '').trim();
    if (AMOUNT_ONLY.test(t)) return t;
  }
  return null;
}

export const __internals = { PRICE_RE, toNumber, microdataPrices, textPrices };
