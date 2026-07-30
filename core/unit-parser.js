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
export function parseAmount(rawName) {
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
export const BASIS = {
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
export function pricePerUnit(price, amount) {
  if (!amount || !isFinite(price) || price <= 0 || amount.amount <= 0) return null;
  const basis = BASIS[amount.unit];
  if (!basis) return null;
  return {
    value: Math.round((price / amount.amount) * basis.per * 100) / 100,
    label: basis.label,
    unit: amount.unit,
  };
}

export const __internals = { normalize, UNIT_MAP };
