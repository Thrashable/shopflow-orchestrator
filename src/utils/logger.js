'use strict';

/**
 * logger.js — a tiny structured logger with zero dependencies.
 *
 * Two output modes:
 *   - production  -> single-line JSON (machine ingestible: Datadog, CloudWatch)
 *   - development -> colorized, human-readable lines (nice for the demo)
 *
 * Controlled by env:
 *   LOG_LEVEL  = debug | info | warn | error   (default: info)
 *   LOG_FORMAT = json | pretty                  (default: pretty unless NODE_ENV=production)
 *   LOG_SILENT = 1                              (suppress all output, used by tests)
 *
 * child(context) returns a new logger that merges the parent's bound context
 * (jobId, correlationId, repairId, ...) into every line — so you set it once
 * at the top of the pipeline and never thread it through call signatures.
 */

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

const COLORS = {
  debug: '\x1b[90m', // gray
  info: '\x1b[36m',  // cyan
  warn: '\x1b[33m',  // yellow
  error: '\x1b[31m', // red
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  bold: '\x1b[1m'
};

function resolveLevel() {
  const raw = (process.env.LOG_LEVEL || 'info').toLowerCase();
  return LEVELS[raw] != null ? raw : 'info';
}

function resolveFormat() {
  const raw = (process.env.LOG_FORMAT || '').toLowerCase();
  if (raw === 'json' || raw === 'pretty') return raw;
  return process.env.NODE_ENV === 'production' ? 'json' : 'pretty';
}

class Logger {
  /**
   * @param {Object} [opts]
   * @param {string} [opts.service]
   * @param {Object} [opts.context]
   * @param {string} [opts.level]
   * @param {string} [opts.format]
   * @param {Function} [opts.sink] custom write function (defaults to console)
   */
  constructor(opts = {}) {
    this.service = opts.service || 'shopflow';
    this.context = opts.context || {};
    this.level = opts.level || resolveLevel();
    this.format = opts.format || resolveFormat();
    this.silent = process.env.LOG_SILENT === '1' || opts.silent === true;
    this.sink = opts.sink || null;
  }

  /**
   * Derive a child logger with additional bound context.
   * @param {Object} extraContext
   * @returns {Logger}
   */
  child(extraContext = {}) {
    return new Logger({
      service: this.service,
      level: this.level,
      format: this.format,
      silent: this.silent,
      sink: this.sink,
      context: { ...this.context, ...extraContext }
    });
  }

  _enabled(level) {
    return !this.silent && LEVELS[level] >= LEVELS[this.level];
  }

  _emit(level, message, meta) {
    if (!this._enabled(level)) return;

    const record = {
      ts: new Date().toISOString(),
      level,
      service: this.service,
      msg: message,
      ...this.context,
      ...(meta && typeof meta === 'object' ? meta : meta != null ? { detail: meta } : {})
    };

    if (this.sink) {
      this.sink(record);
      return;
    }

    if (this.format === 'json') {
      process.stdout.write(`${JSON.stringify(record)}\n`);
      return;
    }

    this._writePretty(level, message, record);
  }

  _writePretty(level, message, record) {
    const color = COLORS[level] || '';
    const { ts, level: _l, service: _s, msg: _m, ...rest } = record;
    const time = COLORS.dim + new Date(ts).toLocaleTimeString('en-US', { hour12: false }) + COLORS.reset;
    const tag = `${color}${level.toUpperCase().padEnd(5)}${COLORS.reset}`;
    const ctxBits = [];
    if (rest.jobId) ctxBits.push(`${COLORS.dim}${String(rest.jobId).slice(0, 18)}${COLORS.reset}`);
    if (rest.repairId) ctxBits.push(`${COLORS.dim}${rest.repairId}${COLORS.reset}`);
    const ctx = ctxBits.length ? ` ${ctxBits.join(' ')}` : '';

    // Keep the headline clean; dump remaining structured fields compactly.
    const shown = { ...rest };
    delete shown.jobId;
    delete shown.repairId;
    delete shown.correlationId;
    const extra = Object.keys(shown).length
      ? ` ${COLORS.dim}${safeInline(shown)}${COLORS.reset}`
      : '';

    const line = `${time} ${tag}${ctx} ${COLORS.bold}${message}${COLORS.reset}${extra}`;
    const stream = level === 'error' || level === 'warn' ? process.stderr : process.stdout;
    stream.write(`${line}\n`);
  }

  debug(message, meta) { this._emit('debug', message, meta); }
  info(message, meta) { this._emit('info', message, meta); }
  warn(message, meta) { this._emit('warn', message, meta); }
  error(message, meta) { this._emit('error', message, meta); }
}

function safeInline(obj) {
  try {
    return Object.entries(obj)
      .map(([k, v]) => `${k}=${inlineValue(v)}`)
      .join(' ');
  } catch (_e) {
    return '[unserializable]';
  }
}

function inlineValue(v) {
  if (v == null) return String(v);
  if (typeof v === 'object') {
    try {
      const s = JSON.stringify(v);
      return s.length > 160 ? `${s.slice(0, 157)}...` : s;
    } catch (_e) {
      return '[object]';
    }
  }
  return String(v);
}

module.exports = { Logger, LEVELS };
