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
export function findPriceLeaves(root) {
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
export function extractPrice(card, win) {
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
export function extractTitle(card) {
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
export function extractAmountLabel(card) {
  const found = [];
  const walk = (el) => {
    if (el.children.length) { for (const k of el.children) walk(k); return; }
    const t = (el.textContent || '').trim();
    if (AMOUNT_ONLY.test(t)) found.push(t);
  };
  walk(card);
  return found[0] || null;
}

export const __internals = { PRICE_RE, toNumber, microdataPrices, textPrices };
