'use strict';

/**
 * failable.js — a small base class that lets any simulated service have
 * deterministic failures injected into it.
 *
 * This is how the resilience demo and the resilience tests prove the
 * self-correcting loop: call `service.injectFailures(n)` and the next `n`
 * calls to the service will throw a transient error, exercising the
 * orchestrator's retry / circuit-breaker / fallback machinery without any
 * real network flakiness.
 *
 * Real production services would not extend this — but the seam it creates
 * (a single `maybeFail()` gate at the top of each I/O method) maps cleanly
 * onto where real failures occur.
 */

class Failable {
  /**
   * @param {Object} [opts]
   * @param {import('./logger').Logger} [opts.logger]
   */
  constructor(opts = {}) {
    this.logger = opts.logger || null;
    this._failuresRemaining = 0;
    this._failCode = 'ECONNRESET';
    this._failMessage = 'Injected failure';
    this._failBusiness = false;
    this._latencyMs = 0;
  }

  /**
   * Arm the next `count` calls to throw.
   * @param {number} count
   * @param {Object} [opts]
   * @param {string} [opts.code='ECONNRESET']
   * @param {string} [opts.message]
   * @param {boolean} [opts.business=false] mark as a non-retryable business error
   * @returns {this}
   */
  injectFailures(count, opts = {}) {
    this._failuresRemaining = Math.max(0, count | 0);
    this._failCode = opts.code || 'ECONNRESET';
    this._failBusiness = opts.business === true;
    if (opts.message) this._failMessage = opts.message;
    return this;
  }

  /** Clear any armed failures. */
  clearFailures() {
    this._failuresRemaining = 0;
    return this;
  }

  /**
   * Simulate per-call latency (ms) so timeouts and p95 metrics are realistic.
   * @param {number} ms
   * @returns {this}
   */
  setLatency(ms) {
    this._latencyMs = Math.max(0, ms | 0);
    return this;
  }

  /**
   * Throw if a failure is currently armed. Call this at the top of every
   * simulated I/O method.
   * @param {string} label
   */
  maybeFail(label) {
    if (this._failuresRemaining > 0) {
      this._failuresRemaining -= 1;
      const err = new Error(`${this._failMessage} @ ${label}`);
      err.code = this._failCode;
      err.injected = true;
      if (this._failBusiness) {
        err.businessError = true;
      } else {
        err.transient = true;
      }
      throw err;
    }
  }

  /**
   * Await the configured artificial latency, if any.
   * @returns {Promise<void>}
   */
  async simulateLatency() {
    if (this._latencyMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this._latencyMs));
    }
  }
}

module.exports = { Failable };
