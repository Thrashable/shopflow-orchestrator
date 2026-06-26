'use strict';

/**
 * money.js — decimal-safe currency helpers.
 *
 * JavaScript floating-point math is not safe for money (0.1 + 0.2 !== 0.3).
 * Every arithmetic operation here normalizes through integer cents so the
 * pipeline never accumulates penny drift across parts + labor + margin + tax.
 *
 * All public functions accept and return plain Numbers (USD). Internally we
 * round to the nearest cent at each step, which is the correct behavior for an
 * estimate that will be presented to a customer.
 */

/**
 * Coerce an arbitrary value into a finite number of cents (integer).
 * @param {number|string} value
 * @returns {number} integer cents
 */
function toCents(value) {
  const n = typeof value === 'string' ? Number(value) : value;
  if (!Number.isFinite(n)) return 0;
  // Math.round on (n * 100) is correct for the magnitudes we handle (< $1M).
  return Math.round(n * 100);
}

/**
 * Convert integer cents back into a dollar Number.
 * @param {number} cents
 * @returns {number}
 */
function fromCents(cents) {
  return cents / 100;
}

/**
 * Add two currency amounts without floating drift.
 * @param {number} a
 * @param {number} b
 * @returns {number}
 */
function add(a, b) {
  return fromCents(toCents(a) + toCents(b));
}

/**
 * Subtract b from a.
 * @param {number} a
 * @param {number} b
 * @returns {number}
 */
function subtract(a, b) {
  return fromCents(toCents(a) - toCents(b));
}

/**
 * Multiply a currency amount by a (possibly fractional) factor.
 * The factor is NOT money, so we keep it as a float and round the result.
 * @param {number} amount
 * @param {number} factor
 * @returns {number}
 */
function multiply(amount, factor) {
  const f = Number(factor);
  if (!Number.isFinite(f)) return 0;
  return fromCents(Math.round(toCents(amount) * f));
}

/**
 * Round a value to a fixed number of decimal places (default 2).
 * @param {number} value
 * @param {number} [decimals=2]
 * @returns {number}
 */
function round(value, decimals = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const factor = 10 ** decimals;
  return Math.round((n + Number.EPSILON) * factor) / factor;
}

/**
 * Sum an array of amounts safely.
 * @param {Array<number>} amounts
 * @returns {number}
 */
function sum(amounts) {
  if (!Array.isArray(amounts)) return 0;
  return fromCents(amounts.reduce((acc, a) => acc + toCents(a), 0));
}

/**
 * Format a number as a USD currency string, e.g. 1234.5 -> "$1,234.50".
 * Falls back to a manual formatter if Intl is unavailable for any reason.
 * @param {number} value
 * @returns {string}
 */
function format(value) {
  const n = Number(value);
  const safe = Number.isFinite(n) ? n : 0;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(safe);
  } catch (_e) {
    const fixed = Math.abs(safe).toFixed(2);
    const [whole, frac] = fixed.split('.');
    const withCommas = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return `${safe < 0 ? '-' : ''}$${withCommas}.${frac}`;
  }
}

module.exports = {
  toCents,
  fromCents,
  add,
  subtract,
  multiply,
  round,
  sum,
  format
};
