'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const Money = require('../src/utils/money');

test('add is decimal-safe (no floating drift)', () => {
  assert.strictEqual(Money.add(0.1, 0.2), 0.3);
  assert.strictEqual(Money.add(46.2, 320.4), 366.6);
  assert.strictEqual(Money.add(0, 0), 0);
});

test('subtract is decimal-safe', () => {
  assert.strictEqual(Money.subtract(1.1, 0.1), 1.0);
  assert.strictEqual(Money.subtract(100, 0.01), 99.99);
});

test('multiply rounds to cents', () => {
  assert.strictEqual(Money.multiply(2, 148), 296);
  assert.strictEqual(Money.multiply(312, 1.1), 343.2);
  // 19.99 * 3 = 59.97 exactly (no 59.970000000000006)
  assert.strictEqual(Money.multiply(19.99, 3), 59.97);
});

test('sum aggregates without drift', () => {
  assert.strictEqual(Money.sum([0.1, 0.1, 0.1]), 0.3);
  assert.strictEqual(Money.sum([367.63, 314.52, 1005.25]), 1687.4);
});

test('round respects decimals', () => {
  // 1.005 is 1.00499.. in float; the EPSILON nudge rounds it the human way -> 1.01.
  assert.strictEqual(Money.round(1.005, 2), 1.01);
  assert.strictEqual(Money.round(1687.399999, 2), 1687.4);
  assert.strictEqual(Money.round(2.5, 0), 3);
});

test('format renders USD', () => {
  assert.strictEqual(Money.format(1234.5), '$1,234.50');
  assert.strictEqual(Money.format(0), '$0.00');
  assert.strictEqual(Money.format(1005.25), '$1,005.25');
});

test('handles non-finite input safely', () => {
  assert.strictEqual(Money.add(NaN, 5), 5);
  assert.strictEqual(Money.multiply(10, Infinity), 0);
  assert.strictEqual(Money.format(undefined), '$0.00');
});
