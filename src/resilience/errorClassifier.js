'use strict';

/**
 * errorClassifier.js — taxonomy that drives retry decisions.
 *
 * The orchestrator's self-correcting loop asks "should I retry this?" The
 * answer depends on the kind of error:
 *
 *   transient  network blips, timeouts, 429/503, connection resets.
 *              -> RETRY with backoff. These usually clear on their own.
 *   permanent  bad request, 404, schema violation, programmer error.
 *              -> DO NOT retry; go straight to fallback. Retrying wastes time.
 *   business   a valid-but-negative outcome (e.g. part discontinued, customer
 *              opted out). -> DO NOT retry; the fallback path is the answer.
 */

const TRANSIENT_CODES = new Set([
  'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'ENOTFOUND',
  'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'ESOCKETTIMEDOUT'
]);

const TRANSIENT_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const PERMANENT_STATUS = new Set([400, 401, 403, 404, 405, 409, 410, 422]);

class ErrorClassifier {
  /**
   * @param {Error & {code?: string, status?: number, statusCode?: number,
   *                  transient?: boolean, businessError?: boolean}} err
   * @returns {'transient'|'permanent'|'business'}
   */
  classify(err) {
    if (!err) return 'transient';

    // Explicit markers win — services can self-describe their failures.
    if (err.businessError === true) return 'business';
    if (err.transient === true) return 'transient';
    if (err.permanent === true) return 'permanent';

    const code = err.code || '';
    const status = err.status || err.statusCode || 0;

    if (TRANSIENT_CODES.has(code)) return 'transient';
    if (TRANSIENT_STATUS.has(status)) return 'transient';
    if (PERMANENT_STATUS.has(status)) return 'permanent';

    // Timeouts thrown by our own _withTimeout helper.
    if (code === 'ETIMEDOUT' || /timeout/i.test(err.message || '')) return 'transient';

    // Validation / type errors are programmer/permanent errors.
    if (err.name === 'TypeError' || err.name === 'RangeError' || err.name === 'SyntaxError') {
      return 'permanent';
    }
    if (err.code === 'EINVALID' || err.name === 'ValidationError') return 'permanent';

    // Unknown errors are treated as transient ONCE — a single cheap retry is a
    // reasonable bet, and the retry ceiling bounds the downside.
    return 'transient';
  }

  /**
   * @param {Error} err
   * @returns {boolean} convenience predicate
   */
  isRetryable(err) {
    return this.classify(err) === 'transient';
  }
}

module.exports = { ErrorClassifier };
