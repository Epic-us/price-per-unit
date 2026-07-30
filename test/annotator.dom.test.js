/**
 * Проверка движка на синтетической копии каталога 5ka.ru.
 *
 * Фикстура повторяет то, что реально отдаёт сайт (снято с
 * /catalog/skidki-nedeli--251C17046/ 30.07.2026):
 *   - классы — сгенерированные Chakra-хеши, зацепиться не за что;
 *   - карточка обёрнута в три бессмысленных дива, грид — только на 4 уровне;
 *   - цена разорвана на узлы: <span>4 500</span><span>00</span><span>₽</span>;
 *   - старая цена лежит внутри itemprop="priceSpecification";
 *   - вес продублирован отдельной строкой <p>3 кг</p>.
 *
 * Требует jsdom. Если его нет — тесты пропускаются, а не падают:
 *   npm install --no-save jsdom
 */
import test from 'node:test';
import assert from 'node:assert/strict';

let JSDOM;
try {
  ({ JSDOM } = await import('jsdom'));
} catch {
  JSDOM = null;
}

const skip = JSDOM ? false : 'нужен jsdom: npm install --no-save jsdom';

// название, старая цена, текущая цена, строка фасовки
const PRODUCTS = [
  ['Кофе растворимый Jacobs Monarch 95 г', 459.9, 389.9, '95 г'],
  ['Кофе растворимый Jacobs Monarch 240 г', null, 799, '240 г'],
  ['Кофе растворимый Nescafe Gold 190 г', 849, 699, '190 г'],
  ['Кофе Egoiste Noir молотый 4х100 г', null, 999, '400 г'],
  ['Пакет-майка «Пятёрочка» большой', null, 7.9, null],
  ['Трусы впитывающие Seni Active Large 30шт.', 3689, 2999.99, '1.866 кг'],
];

/** Цена в вёрстке 5ka: рубли, копейки и знак валюты — три разных узла. */
function priceMarkup(value, spec) {
  const rub = Math.floor(value).toLocaleString('ru-RU').replace(/ /g, ' ');
  const kop = String(Math.round((value - Math.floor(value)) * 100)).padStart(2, '0');
  const inner = `
    <span class="css-1x53jpj">${rub}</span>
    <meta itemprop="price" content="${value.toFixed(1)}">
    <span class="css-t7jqfn">${kop}</span>
    <span class="css-1x53jpj">₽</span>
    <meta itemprop="priceCurrency" content="RUB">`;
  return spec
    ? `<div class="css-1gnr8ln" itemprop="priceSpecification">${inner}</div>`
    : `<div class="css-111ndf">${inner}</div>`;
}

function buildPage({ microdata = true, containerDisplay = 'grid' } = {}) {
  const cards = PRODUCTS.map(([name, oldPrice, price, label]) => `
    <div class="css-6n4fw9">
      <div class="chakra-stack css-1ovawgy">
        <div class="css-i9gxme">
          <a class="chakra-link css-vw88mn" href="/product/x--123">
            <div class="chakra-stack css-10ru3ta">
              <div class="css-12zque5"><div class="chakra-aspect-ratio css-1ugx766">
                <img alt="${name}"></div></div>
              <div class="css-p5esxm">
                ${microdata ? `<meta itemprop="name" content="${name}">` : ''}
                <div class="css-9ncz4i">${name}</div>
                ${label ? `<p class="css-kh0jyy">${label}</p>` : ''}
              </div>
              <div class="css-0" ${microdata ? 'itemprop="offers"' : ''}>
                <div class="chakra-stack css-173ea5z">
                  ${oldPrice ? priceMarkup(oldPrice, true) : ''}
                  ${priceMarkup(price, false)}
                </div>
              </div>
            </div>
          </a>
        </div>
        <button class="css-addtocart">В корзину</button>
      </div>
    </div>`).join('');

  const html = `<!doctype html><html><body>
    <header><div>Корзина <span>0</span><span>₽</span></div></header>
    <aside><div>Фильтры</div><div>Цена от <input> ₽ до <input> ₽</div></aside>
    <main><div class="css-1ithg8s" style="display:${containerDisplay}">${cards}</div></main>
  </body></html>`;

  const dom = new JSDOM(html, { pretendToBeVisual: true });
  if (!microdata) {
    dom.window.document.querySelectorAll('meta[itemprop]').forEach((m) => m.remove());
    dom.window.document.querySelectorAll('[itemprop]').forEach((m) => m.removeAttribute('itemprop'));
  }
  return dom;
}

const load = () => import('../core/annotator.js');
const near = (a, b, eps = 0.05) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('находит грид сквозь три обёртки и не цепляет фильтры', { skip }, async () => {
  const dom = buildPage();
  const { findCards } = await load();
  const { container, cards } = findCards(dom.window.document.body, dom.window);

  assert.equal(container?.className, 'css-1ithg8s');
  assert.equal(cards.length, PRODUCTS.length);
  // карточка — прямой ребёнок грида, а не сама ссылка глубоко внутри
  assert.ok(cards.every((c) => c.parentElement === container));
});

test('берёт цену по акции, а не зачёркнутую', { skip }, async () => {
  const dom = buildPage();
  const { findCards, analyze } = await load();
  const { cards } = findCards(dom.window.document.body, dom.window);
  const items = cards.map((c) => analyze(c, dom.window));

  const jacobs95 = items.find((i) => /Jacobs Monarch 95/.test(i.title));
  assert.equal(jacobs95.priceSource, 'microdata');
  near(jacobs95.price, 389.9);          // не 459.90 из priceSpecification

  const nescafe = items.find((i) => /Nescafe/.test(i.title));
  near(nescafe.price, 699);
});

test('склеивает разорванную цену, когда микроразметки нет', { skip }, async () => {
  const dom = buildPage({ microdata: false });
  const { findCards, analyze } = await load();
  const { cards } = findCards(dom.window.document.body, dom.window);
  const items = cards.map((c) => analyze(c, dom.window));

  const jacobs95 = items.find((i) => /Jacobs Monarch 95/.test(i.title));
  assert.equal(jacobs95.priceSource, 'text');
  // главное — не 45990 ₽ от наивной склейки «4 500» + «00»
  near(jacobs95.price, 389.9);

  const seni = items.find((i) => /Seni/.test(i.title));
  near(seni.price, 2999.99);
});

test('считает ₽ за 100 г и ловит мультипак', { skip }, async () => {
  const dom = buildPage();
  const { findCards, analyze } = await load();
  const { cards } = findCards(dom.window.document.body, dom.window);
  const items = cards.map((c) => analyze(c, dom.window));

  const small = items.find((i) => /Jacobs Monarch 95/.test(i.title));
  const big = items.find((i) => /Jacobs Monarch 240/.test(i.title));
  near(small.ppu.value, 410.42);   // 389.90 / 0.095 кг / 10
  near(big.ppu.value, 332.92);
  assert.ok(small.ppu.value > big.ppu.value, 'банка 95 г дороже за 100 г');

  const multi = items.find((i) => /Egoiste/.test(i.title));
  near(multi.ppu.value, 249.75);   // 4х100 г = 400 г, а не 100 г
});

test('для штучного товара считает ₽/шт, а не ₽ за вес брутто', { skip }, async () => {
  const dom = buildPage();
  const { findCards, analyze } = await load();
  const { cards } = findCards(dom.window.document.body, dom.window);
  const seni = cards.map((c) => analyze(c, dom.window)).find((i) => /Seni/.test(i.title));

  // в карточке есть строка «1.866 кг» — это вес упаковки, он тут бессмысленнен
  assert.equal(seni.ppu.unit, 'pcs');
  assert.equal(seni.ppu.label, 'шт');
  near(seni.ppu.value, 100);       // 2999.99 / 30
});

test('вешает бейджи, подсвечивает лучший и сортирует через CSS order', { skip }, async () => {
  const dom = buildPage({ containerDisplay: 'grid' });
  const { start } = await load();
  const stats = start(dom.window).run();

  assert.equal(stats.total, 6);
  assert.equal(stats.parsed, 5);   // пакет-майка без веса

  const badges = [...dom.window.document.querySelectorAll('.ppu-badge')];
  assert.equal(badges.length, 5);

  // лучший считается отдельно по каждой базовой единице: ₽/100 г и ₽/шт
  // между собой не сравнимы
  const best = badges.filter((b) => b.dataset.best === '1').map((b) => b.textContent);
  assert.equal(best.length, 2, 'по одному лучшему на вес и на штуки');
  assert.ok(best.some((t) => /100 г/.test(t) && /250/.test(t)), `вес: ${best}`);
  assert.ok(best.some((t) => /шт/.test(t) && /100/.test(t)), `штуки: ${best}`);

  const cards = [...dom.window.document.querySelectorAll('.css-6n4fw9')];
  const seq = cards
    .map((c, i) => ({
      order: Number(c.style.order),
      ppu: Number(c.dataset.ppuPpu),
      name: PRODUCTS[i][0],
    }))
    .filter((x) => isFinite(x.ppu) && x.ppu > 0)
    .sort((a, b) => a.order - b.order);

  // сначала весь вес по возрастанию, потом штучное — группы не перемешиваются
  const kg = seq.filter((x) => !/шт/.test(x.name));
  const pcs = seq.filter((x) => /шт/.test(x.name));
  assert.deepEqual(kg.map((x) => x.ppu), [...kg.map((x) => x.ppu)].sort((a, b) => a - b));
  assert.ok(
    Math.max(...kg.map((x) => x.order)) < Math.min(...pcs.map((x) => x.order)),
    'товары в кг идут раньше штучных: их в выдаче большинство',
  );

  const bagIdx = PRODUCTS.findIndex(([n]) => /Пакет/.test(n));
  assert.ok(Number(cards[bagIdx].style.order) > 400, 'товар без веса уходит в конец');
});

test('переставляет узлы, если контейнер не flex/grid', { skip }, async () => {
  const dom = buildPage({ containerDisplay: 'block' });
  const { start } = await load();
  start(dom.window).run();

  const kg = [...dom.window.document.querySelectorAll('.css-6n4fw9')]
    .filter((c) => /100 г/.test(c.querySelector('.ppu-badge')?.textContent || ''))
    .map((c) => Number(c.dataset.ppuPpu));
  assert.ok(kg.length >= 3);
  assert.deepEqual(kg, [...kg].sort((a, b) => a - b), 'DOM-порядок отсортирован');
});
