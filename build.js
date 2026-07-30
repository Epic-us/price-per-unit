/**
 * Сборка без зависимостей: склеивает ESM-модули из core/ в один плоский файл
 * и заворачивает его в две обёртки — userscript и content script для MV3.
 *
 *   node build.js
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CSS as cssText } from './core/annotator.js';

const root = dirname(fileURLToPath(import.meta.url));
const VERSION = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;

// Порядок важен: зависимости раньше зависимых.
const MODULES = ['core/unit-parser.js', 'core/price-parser.js', 'core/annotator.js'];

const MATCHES = [
  'https://5ka.ru/*',
  'https://*.5ka.ru/*',
  'https://www.perekrestok.ru/*',
  'https://eda.yandex.ru/*',
];

// Прямая ссылка на собранный скрипт в репозитории. Благодаря ей установка на
// любом компьютере — это открыть один адрес, а не копировать файлы; плюс
// Tampermonkey сам подтягивает обновления, когда версия в package.json растёт.
const REPO = 'https://github.com/Epic-us/price-per-unit';
const RAW = 'https://raw.githubusercontent.com/Epic-us/price-per-unit/main/dist/price-per-unit.user.js';

function flatten() {
  return MODULES.map((rel) => {
    const src = readFileSync(join(root, rel), 'utf8');
    return src
      .split('\n')
      .filter((l) => !/^\s*import\s.+from\s+['"]\.\/.+['"];?\s*$/.test(l))
      .filter((l) => !/^export const __internals/.test(l))
      .map((l) => l.replace(/^export\s+(const|let|function|class)\s/, '$1 '))
      .join('\n');
  }).join('\n\n/* ---------------------------------------------------------- */\n\n');
}

const core = flatten();

const body = `
${core}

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
`;

const userscript = `// ==UserScript==
// @name         Цена за единицу — 5ka / Перекрёсток / Яндекс Еда
// @namespace    https://github.com/Epic-us/price-per-unit
// @version      ${VERSION}
// @description  Показывает ₽ за 100 г / литр / штуку рядом с каждым товаром и сортирует выдачу по удельной цене
// @author       Epic-us
// @license      MIT
// @homepageURL  ${REPO}
// @downloadURL  ${RAW}
// @updateURL    ${RAW}
${MATCHES.map((m) => `// @match        ${m}`).join('\n')}
// @run-at       document-idle
// @grant        none
// ==/UserScript==

/* eslint-disable */
(function () {
'use strict';
${body}
})();
`;

const contentScript = `/* price-per-unit content script — сгенерирован build.js, не редактировать */
(function () {
'use strict';
${body}
})();
`;

mkdirSync(join(root, 'dist'), { recursive: true });
mkdirSync(join(root, 'extension'), { recursive: true });

writeFileSync(join(root, 'dist/price-per-unit.user.js'), userscript);
writeFileSync(join(root, 'extension/content.js'), contentScript);

const ICONS = { 16: 'icons/icon16.png', 48: 'icons/icon48.png', 128: 'icons/icon128.png' };

writeFileSync(join(root, 'extension/manifest.json'), JSON.stringify({
  manifest_version: 3,
  name: 'Цена за единицу',
  version: VERSION,
  description: 'Показывает ₽ за 100 г / литр / штуку и сортирует каталог по удельной цене.',
  icons: ICONS,
  content_scripts: [{
    matches: MATCHES,
    js: ['content.js'],
    css: ['styles.css'],
    run_at: 'document_idle',
  }],
}, null, 2) + '\n');

// Стили в отдельном файле: браузер применит их до того, как отработает
// скрипт, и бейджи не мигнут неоформленными.
writeFileSync(join(root, 'extension/styles.css'), cssText);

console.log(`собрано v${VERSION}: dist/price-per-unit.user.js, extension/`);
