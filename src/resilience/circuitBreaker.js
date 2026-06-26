'use strict';

/**
 * circuitBreaker.js — a classic three-state circuit breaker.
 *
 *   CLOSED      normal; calls flow through. Consecutive failures are counted.
 *   OPEN        tripped; calls are short-circuited to the fallback immediately
 *               (no load on a known-bad dependency) until the cooldown elapses.
 *   HALF_OPEN   cooldown elapsed; allow a single trial call. Success -> CLOSED,
 *               failure -> OPEN (cooldown restarts).
 *
 * The orchestrator checks isOpen() before every guarded call and reports
 * success/failure back via recordSuccess()/recordFailure(). State transitions
 * fire onStateChange so they show up in logs and metrics.
 *
 * Implementation note: there are NO background timers. State is evaluated
 * lazily from timestamps on each isOpen() call, which keeps the breaker
 * allocation-free and trivially testable.
 */

const STATE = Object.freeze({
  CLOSED: 'closed',
  OPEN: 'open',
  HALF_OPEN: 'half_open'
});

class CircuitBreaker {
  /**
   * @param {Object} opts
   * @param {string} opts.name
   * @param {number} [opts.threshold=5] consecutive failures before opening
   * @param {number} [opts.cooldownMs=60000] time before a half-open trial
   * @param {(state: string, meta: Object) => void} [opts.onStateChange]
   * @param {() => number} [opts.now] injectable clock for tests
   */
  constructor(opts = {}) {
    this.name = opts.name || 'unnamed';
    this.threshold = opts.threshold || 5;
    this.cooldownMs = opts.cooldownMs || 60_000;
    this.onStateChange = typeof opts.onStateChange === 'function' ? opts.onStateChange : null;
    this._now = typeof opts.now === 'function' ? opts.now : () => Date.now();

    this.state = STATE.CLOSED;
    this.consecutiveFailures = 0;
    this.openedAt = 0;
    this.lastError = null;
    this.totals = { success: 0, failure: 0, shortCircuited: 0, trips: 0 };
  }

  /**
   * Whether calls should currently be short-circuited. Has the side effect of
   * promoting OPEN -> HALF_OPEN once the cooldown has elapsed.
   * @returns {boolean}
   */
  isOpen() {
    if (this.state === STATE.OPEN) {
      if (this._now() - this.openedAt >= this.cooldownMs) {
        this._transition(STATE.HALF_OPEN);
        return false; // allow exactly one trial call through
      }
      this.totals.shortCircuited += 1;
      return true;
    }
    return false; // CLOSED or HALF_OPEN both allow the call
  }

  /** Record a successful guarded call. */
  recordSuccess() {
    this.totals.success += 1;
    this.consecutiveFailures = 0;
    this.lastError = null;
    if (this.state !== STATE.CLOSED) {
      this._transition(STATE.CLOSED);
    }
  }

  /**
   * Record a failed guarded call.
   * @param {Error} [error]
   */
  recordFailure(error) {
    this.totals.failure += 1;
    this.lastError = error ? { message: error.message, code: error.code } : null;

    if (this.state === STATE.HALF_OPEN) {
      // The trial failed — slam back open and restart the cooldown.
      this._open();
      return;
    }

    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.threshold) {
      this._open();
    }
  }

  /** @returns {Object} a serializable view of breaker health. */
  stats() {
    return {
      name: this.name,
      state: this.state,
      consecutiveFailures: this.consecutiveFailures,
      threshold: this.threshold,
      ...this.totals,
      lastError: this.lastError
    };
  }

  /** Force the breaker closed (admin/manual reset). */
  reset() {
    this.consecutiveFailures = 0;
    this.openedAt = 0;
    if (this.state !== STATE.CLOSED) this._transition(STATE.CLOSED);
  }

  /** Release any resources. No-op here (no timers), present for lifecycle parity. */
  dispose() {
    this.onStateChange = null;
  }

  _open() {
    this.openedAt = this._now();
    this.totals.trips += 1;
    this._transition(STATE.OPEN);
  }

  _transition(next) {
    if (this.state === next) return;
    const prev = this.state;
    this.state = next;
    if (next === STATE.CLOSED) this.consecutiveFailures = 0;
    if (this.onStateChange) {
      try {
        this.onStateChange(next, { breaker: this.name, from: prev });
      } catch (_e) {
        /* never let an observer throw break the breaker */
      }
    }
  }
}

module.exports = { CircuitBreaker, STATE };
