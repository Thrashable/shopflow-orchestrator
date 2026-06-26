'use strict';

/**
 * llmClient.js — provider-agnostic transport to a real LLM.
 *
 * Design goal: the system runs fully WITHOUT an LLM (deterministic domain
 * simulation in the parser/translator/advisor), and "upgrades" to a real
 * Claude call when an API key is present. This keeps the portfolio instantly
 * runnable (`node scripts/demo.js`, zero install) while showing exactly how a
 * production LLM integration slots in.
 *
 * Activation:
 *   - Set ANTHROPIC_API_KEY in the environment.
 *   - Install the SDK:  npm install @anthropic-ai/sdk  (listed as optional).
 * If either is missing, available() returns false and callers use simulation.
 *
 * Model: defaults to `claude-opus-4-7` (override with ANTHROPIC_MODEL).
 * Prompt caching: the stable domain system prompt is marked cache_control
 *   ephemeral, so repeated calls in a batch reuse the cached prefix.
 */

const DEFAULT_MODEL = process.env.ANTHROPIC_MODEL || 'claude-opus-4-7';

let _sdkLoadAttempted = false;
let _Anthropic = null;

/** Try to load the SDK exactly once; cache the constructor (or null). */
function loadSdk() {
  if (_sdkLoadAttempted) return _Anthropic;
  _sdkLoadAttempted = true;
  try {
    // Lazy require so the dependency is genuinely optional.
    // eslint-disable-next-line global-require, import/no-extraneous-dependencies
    _Anthropic = require('@anthropic-ai/sdk');
  } catch (_e) {
    _Anthropic = null;
  }
  return _Anthropic;
}

class LLMClient {
  /**
   * @param {Object} [opts]
   * @param {import('../utils/logger').Logger} [opts.logger]
   * @param {string} [opts.model]
   * @param {string} [opts.apiKey]
   */
  constructor(opts = {}) {
    this.logger = opts.logger || null;
    this.model = opts.model || DEFAULT_MODEL;
    this.apiKey = opts.apiKey || process.env.ANTHROPIC_API_KEY || null;
    this._client = null;
  }

  /**
   * Whether a real LLM call is possible right now (key present AND SDK loadable).
   * @returns {boolean}
   */
  available() {
    if (!this.apiKey) return false;
    const Anthropic = loadSdk();
    return Boolean(Anthropic);
  }

  /**
   * Human-readable description of the active backend (for startup logs).
   * @returns {string}
   */
  describe() {
    if (this.available()) return `live:anthropic(${this.model})`;
    if (this.apiKey && !loadSdk()) return 'simulated(sdk-not-installed)';
    return 'simulated(no-api-key)';
  }

  _getClient() {
    if (this._client) return this._client;
    const Anthropic = loadSdk();
    if (!Anthropic) {
      const err = new Error('@anthropic-ai/sdk is not installed');
      err.code = 'ESDK_MISSING';
      err.permanent = true;
      throw err;
    }
    const Ctor = Anthropic.default || Anthropic.Anthropic || Anthropic;
    this._client = new Ctor({ apiKey: this.apiKey });
    return this._client;
  }

  /**
   * Single-shot completion. Returns the assistant's text.
   *
   * Throws on any API failure (so the orchestrator's resilience loop can
   * retry / fall back). Callers that prefer simulation on miss should check
   * available() first.
   *
   * @param {Object} params
   * @param {string} params.system   stable domain system prompt (cached)
   * @param {string} params.user     volatile user content
   * @param {number} [params.maxTokens=4096]
   * @param {boolean} [params.thinking=false] enable adaptive thinking
   * @param {string} [params.label]  for logging
   * @returns {Promise<{text: string, model: string, usage: Object, live: boolean}>}
   */
  async complete({ system, user, maxTokens = 4096, thinking = false, label = 'llm' }) {
    const client = this._getClient();

    const request = {
      model: this.model,
      max_tokens: maxTokens,
      // Stable system prompt as a cacheable block (prefix caching).
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: user }]
    };

    // Opus 4.7 uses adaptive thinking; we leave thinking text omitted (default)
    // since we only consume the final structured text.
    if (thinking) {
      request.thinking = { type: 'adaptive' };
    }

    if (this.logger) {
      this.logger.debug('llm.request', { label, model: this.model, maxTokens, thinking });
    }

    const response = await client.messages.create(request);

    // Concatenate all text blocks (thinking blocks carry empty text by default).
    const text = (response.content || [])
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('')
      .trim();

    if (this.logger) {
      this.logger.debug('llm.response', {
        label,
        stopReason: response.stop_reason,
        inputTokens: response.usage && response.usage.input_tokens,
        outputTokens: response.usage && response.usage.output_tokens,
        cacheRead: response.usage && response.usage.cache_read_input_tokens
      });
    }

    return {
      text,
      model: this.model,
      usage: response.usage || {},
      live: true
    };
  }

  /**
   * Completion helper that expects a JSON object back and parses it robustly
   * (handles models that wrap JSON in prose or code fences).
   * @param {Object} params  same as complete()
   * @returns {Promise<{data: any, raw: string, usage: Object}>}
   */
  async completeJson(params) {
    const result = await this.complete(params);
    const data = extractJson(result.text);
    if (data == null) {
      const err = new Error('LLM did not return parseable JSON');
      err.code = 'EBADJSON';
      err.permanent = true; // re-prompting rarely helps; fall back instead
      err.raw = result.text;
      throw err;
    }
    return { data, raw: result.text, usage: result.usage };
  }
}

/**
 * Pull the first balanced JSON object/array out of a string, tolerating code
 * fences and surrounding prose.
 * @param {string} text
 * @returns {any|null}
 */
function extractJson(text) {
  if (!text) return null;
  // Strip ```json ... ``` fences if present.
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;

  // Fast path.
  try {
    return JSON.parse(candidate.trim());
  } catch (_e) {
    /* fall through to bracket scan */
  }

  // Bracket-scan for the first balanced { } or [ ].
  const start = candidate.search(/[[{]/);
  if (start === -1) return null;
  const open = candidate[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < candidate.length; i += 1) {
    const ch = candidate[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') {
      inStr = true;
    } else if (ch === open) {
      depth += 1;
    } else if (ch === close) {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(candidate.slice(start, i + 1));
        } catch (_e) {
          return null;
        }
      }
    }
  }
  return null;
}

module.exports = { LLMClient, extractJson, DEFAULT_MODEL };
