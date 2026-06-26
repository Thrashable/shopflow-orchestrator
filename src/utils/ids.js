'use strict';

/**
 * ids.js — identifier generation.
 *
 * Job IDs are sortable-by-time (a lightweight ULID-style scheme): a base36
 * millisecond timestamp prefix followed by random entropy. This means a raw
 * lexicographic sort of job IDs is also a chronological sort, which is handy
 * for log grepping and audit trails.
 */

const crypto = require('crypto');

const ENCODING = '0123456789abcdefghijklmnopqrstuvwxyz';

/**
 * Encode a non-negative integer into a fixed-width base36 string.
 * @param {number} num
 * @param {number} width
 * @returns {string}
 */
function encodeBase36(num, width) {
  let n = Math.max(0, Math.floor(num));
  let out = '';
  while (n > 0) {
    out = ENCODING[n % 36] + out;
    n = Math.floor(n / 36);
  }
  return out.padStart(width, '0');
}

/**
 * Random base36 string of the requested length.
 * @param {number} length
 * @returns {string}
 */
function randomBase36(length) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += ENCODING[bytes[i] % 36];
  }
  return out;
}

/**
 * Generate a time-sortable job identifier, e.g. "job_lq8r3k2a_f3k9zx".
 * @returns {string}
 */
function newJobId() {
  const ts = encodeBase36(Date.now(), 9);
  return `job_${ts}_${randomBase36(6)}`;
}

/**
 * Generate a correlation identifier used to tie together all log lines and
 * downstream calls for a single inbound request.
 * @returns {string}
 */
function newCorrelationId() {
  if (typeof crypto.randomUUID === 'function') {
    return `corr_${crypto.randomUUID()}`;
  }
  return `corr_${randomBase36(8)}_${randomBase36(8)}`;
}

/**
 * Generate a short opaque id with a caller-supplied prefix.
 * @param {string} prefix
 * @param {number} [length=8]
 * @returns {string}
 */
function shortId(prefix, length = 8) {
  return `${prefix}_${randomBase36(length)}`;
}

module.exports = {
  newJobId,
  newCorrelationId,
  shortId,
  encodeBase36,
  randomBase36
};
