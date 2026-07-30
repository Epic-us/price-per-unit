import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAmount, pricePerUnit } from '../core/unit-parser.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('одиночный объём в мл', () => {
  const r = parseAmount('Молоко Parmalat ультрапастеризованное 250мл');
  close(r.amount, 0.25);
  assert.equal(r.unit, 'l');
});

test('литры с точкой и с запятой', () => {
  close(parseAmount('Молоко Домик в деревне 0.93 л').amount, 0.93);
  close(parseAmount('Сок Добрый 0,95 л').amount, 0.95);
});

test('граммы приводятся к кг', () => {
  const r = parseAmount('Творог Простоквашино 5% 300 г');
  close(r.amount, 0.3);
  assert.equal(r.unit, 'kg');
});

test('жирность не путается с объёмом', () => {
  const r = parseAmount('Молоко 3,2% 1 л');
  close(r.amount, 1);
  assert.equal(r.unit, 'l');
});

test('«г» внутри слова не матчится', () => {
  assert.equal(parseAmount('Говядина тушёная высший сорт'), null);
});

test('штуки', () => {
  const r = parseAmount('Яйца куриные С1 10 шт');
  close(r.amount, 10);
  assert.equal(r.unit, 'pcs');
});

test('мультипак с кириллической х', () => {
  const r = parseAmount('Йогурт Активиа 4х130 г');
  close(r.amount, 0.52);
  assert.equal(r.packs, 4);
});

test('мультипак с латинской x и пробелами', () => {
  close(parseAmount('Вода Святой Источник 2 x 0,5 л').amount, 1);
});

test('мультипак со знаком умножения', () => {
  close(parseAmount('Сок J7 6×200 мл').amount, 1.2);
});

test('мультипак в обратном порядке', () => {
  const r = parseAmount('Пиво светлое 0,5 л х 6');
  close(r.amount, 3);
  assert.equal(r.packs, 6);
});

test('кг', () => {
  close(parseAmount('Сахар-песок 5 кг').amount, 5);
});

test('нет веса — null', () => {
  assert.equal(parseAmount('Пакет-майка'), null);
  assert.equal(parseAmount(''), null);
  assert.equal(parseAmount(null), null);
});

test('₽ за 100 г для граммовки', () => {
  const r = pricePerUnit(89.9, parseAmount('Кофе молотый 250 г'));
  close(r.value, 35.96);
  assert.equal(r.label, '100 г');
});

test('₽ за литр', () => {
  const r = pricePerUnit(99, parseAmount('Молоко 0,93 л'));
  close(r.value, 106.45);
  assert.equal(r.label, 'л');
});

test('маленькая пачка честно выглядит дорого', () => {
  const small = pricePerUnit(49, parseAmount('Приправа 20 г'));
  const big = pricePerUnit(199, parseAmount('Приправа 500 г'));
  assert.ok(small.value > big.value, 'пачка 20 г должна быть дороже за 100 г');
  close(small.value, 245);
  close(big.value, 39.8);
});

test('битые входные данные не роняют расчёт', () => {
  assert.equal(pricePerUnit(0, parseAmount('Хлеб 400 г')), null);
  assert.equal(pricePerUnit(50, null), null);
  assert.equal(pricePerUnit(NaN, parseAmount('Хлеб 400 г')), null);
});
