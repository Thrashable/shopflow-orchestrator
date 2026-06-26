'use strict';

/**
 * metrics.js — an in-memory metrics collector with a Prometheus-style surface.
 *
 * In production this would push to StatsD/Prometheus; here it accumulates
 * counters and histograms in memory and exposes snapshot() so the demo and the
 * /metrics HTTP endpoint can render what the pipeline actually did.
 *
 * Histograms keep a bounded reservoir of samples plus running aggregates, so
 * we can report count / min / max / mean / p50 / p95 without unbounded growth.
 */

const MAX_SAMPLES = 1000;

class MetricsCollector {
  /**
   * @param {Object} [opts]
   * @param {boolean} [opts.enabled=true]
   */
  constructor(opts = {}) {
    this.enabled = opts.enabled !== false;
    this.counters = new Map();
    this.histograms = new Map();
    this.startedAt = Date.now();
  }

  /**
   * Increment a named counter.
   * @param {string} name
   * @param {number} [by=1]
   */
  increment(name, by = 1) {
    if (!this.enabled) return;
    this.counters.set(name, (this.counters.get(name) || 0) + by);
  }

  /**
   * Record a value into a named histogram (e.g. a duration in ms).
   * @param {string} name
   * @param {number} value
   */
  observe(name, value) {
    if (!this.enabled) return;
    const n = Number(value);
    if (!Number.isFinite(n)) return;
    let h = this.histograms.get(name);
    if (!h) {
      h = { count: 0, sum: 0, min: Infinity, max: -Infinity, samples: [] };
      this.histograms.set(name, h);
    }
    h.count += 1;
    h.sum += n;
    h.min = Math.min(h.min, n);
    h.max = Math.max(h.max, n);
    if (h.samples.length < MAX_SAMPLES) {
      h.samples.push(n);
    } else {
      // Reservoir-style replacement keeps the sample set representative.
      const idx = Math.floor(Math.random() * h.count);
      if (idx < MAX_SAMPLES) h.samples[idx] = n;
    }
  }

  /**
   * Convenience: time an async function and observe its duration.
   * @param {string} name
   * @param {() => Promise<any>} fn
   * @returns {Promise<any>}
   */
  async time(name, fn) {
    const start = Number(process.hrtime.bigint() / 1_000_000n);
    try {
      return await fn();
    } finally {
      this.observe(name, Number(process.hrtime.bigint() / 1_000_000n) - start);
    }
  }

  _percentile(sortedSamples, p) {
    if (sortedSamples.length === 0) return 0;
    const idx = Math.min(
      sortedSamples.length - 1,
      Math.floor((p / 100) * sortedSamples.length)
    );
    return sortedSamples[idx];
  }

  /**
   * Produce a plain-object snapshot suitable for JSON serialization.
   * @returns {Object}
   */
  snapshot() {
    const counters = {};
    for (const [k, v] of this.counters.entries()) counters[k] = v;

    const histograms = {};
    for (const [k, h] of this.histograms.entries()) {
      const sorted = [...h.samples].sort((a, b) => a - b);
      histograms[k] = {
        count: h.count,
        min: h.count ? round2(h.min) : 0,
        max: h.count ? round2(h.max) : 0,
        mean: h.count ? round2(h.sum / h.count) : 0,
        p50: round2(this._percentile(sorted, 50)),
        p95: round2(this._percentile(sorted, 95))
      };
    }

    return {
      uptimeMs: Date.now() - this.startedAt,
      counters,
      histograms
    };
  }

  /** Reset all collected metrics (used between test cases). */
  reset() {
    this.counters.clear();
    this.histograms.clear();
    this.startedAt = Date.now();
  }
}

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

module.exports = { MetricsCollector };
