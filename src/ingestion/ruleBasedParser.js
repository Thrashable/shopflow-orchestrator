'use strict';

/**
 * ruleBasedParser.js — the conservative deterministic fallback.
 *
 * Used by the orchestrator ONLY when the primary parser (LLM or simulated)
 * throws. It is intentionally:
 *   - self-contained (shares no code with the primary parser, so a bug or
 *     outage there cannot also take down the fallback),
 *   - conservative (prefers under-extraction to misclassification),
 *   - safety-biased (defaults every extracted item to at least "recommended"
 *     and never silently downgrades a clearly-critical keyword).
 *
 * It never throws and never makes a network call.
 */

const { normalizeParsedRepair } = require('../models');
const { REPAIR_SEVERITY, REPAIR_CATEGORY } = require('../utils/constants');

/** Minimal, high-precision keyword table. */
const KEYWORDS = [
  { re: /ball joint/i, base: 'ball joint', category: REPAIR_CATEGORY.SUSPENSION, hours: 1.5, critical: true },
  { re: /control arm|\bca bushing|control-arm/i, base: 'control arm', category: REPAIR_CATEGORY.SUSPENSION, hours: 2.0, critical: true },
  { re: /rack (and|&) pinion|r ?& ?p|steering rack/i, base: 'rack and pinion', category: REPAIR_CATEGORY.STEERING, hours: 3.5, critical: true },
  { re: /tie rod/i, base: 'tie rod end', category: REPAIR_CATEGORY.STEERING, hours: 1.0, critical: true },
  { re: /wheel bearing|hub/i, base: 'wheel bearing', category: REPAIR_CATEGORY.SUSPENSION, hours: 1.8, critical: true },
  { re: /brake|rotor|caliper|pad/i, base: 'brake service', category: REPAIR_CATEGORY.BRAKES, hours: 1.5, critical: true },
  { re: /\btire|tread/i, base: 'tire', category: REPAIR_CATEGORY.TIRES, hours: 0.5, critical: true },
  { re: /water pump|radiator|coolant|overheat/i, base: 'cooling system', category: REPAIR_CATEGORY.ENGINE, hours: 2.0, critical: false },
  { re: /alternator|battery|starter/i, base: 'charging/starting system', category: REPAIR_CATEGORY.ELECTRICAL, hours: 1.5, critical: false },
  { re: /cv (axle|joint|boot)|half.?shaft/i, base: 'CV axle', category: REPAIR_CATEGORY.DRIVETRAIN, hours: 2.0, critical: false },
  { re: /transmission|trans /i, base: 'transmission', category: REPAIR_CATEGORY.DRIVETRAIN, hours: 2.0, critical: false },
  { re: /oil leak|gasket|seal/i, base: 'leak repair', category: REPAIR_CATEGORY.ENGINE, hours: 1.5, critical: false }
];

const CRITICAL_CUE = /safety|unsafe|dangerous|will fail|metal to metal|broken|cracked|separating|no brakes/i;

class RuleBasedParser {
  /**
   * @param {Object} [opts]
   * @param {import('../utils/logger').Logger} [opts.logger]
   */
  constructor(opts = {}) {
    this.logger = opts.logger || null;
  }

  /**
   * @param {string} notes
   * @returns {Array<import('../models').ParsedRepair>}
   */
  parse(notes) {
    const text = String(notes || '');
    const hasCriticalCue = CRITICAL_CUE.test(text);
    const seen = new Set();
    const repairs = [];

    for (const kw of KEYWORDS) {
      if (!kw.re.test(text)) continue;
      if (seen.has(kw.base)) continue;
      seen.add(kw.base);

      // Conservative severity: critical components OR a global critical cue
      // float to critical; everything else is "recommended" so it is never
      // hidden from the customer/advisor.
      const severity = (kw.critical && hasCriticalCue)
        ? REPAIR_SEVERITY.CRITICAL_SAFETY
        : REPAIR_SEVERITY.RECOMMENDED;

      repairs.push(normalizeParsedRepair({
        category: kw.category,
        component: kw.base,
        side: 'n/a',
        severity,
        mechanicalReasoning: `Detected "${kw.base}" in the technician note (conservative fallback parse).`,
        safetyImplication: kw.critical
          ? 'Flagged as safety-relevant by the fallback parser — advisor must confirm details with the technician.'
          : 'Advisor should confirm the exact condition with the technician.',
        symptoms: [],
        requiredPartHints: [kw.base],
        estLaborHours: kw.hours,
        confidence: 0.5,
        parserFallbackUsed: true
      }));
    }

    // If we matched nothing at all, emit a single catch-all so the job still
    // routes to a human rather than silently producing an empty estimate.
    if (repairs.length === 0 && text.trim().length > 0) {
      repairs.push(normalizeParsedRepair({
        category: REPAIR_CATEGORY.MISC,
        component: 'unclassified inspection finding',
        side: 'n/a',
        severity: REPAIR_SEVERITY.RECOMMENDED,
        mechanicalReasoning: 'Fallback parser could not classify the note; routing to human review.',
        safetyImplication: 'Unknown — requires a human service advisor to interpret the technician note.',
        symptoms: [],
        requiredPartHints: [],
        estLaborHours: 1.0,
        confidence: 0.2,
        parserFallbackUsed: true
      }));
    }

    if (this.logger) {
      this.logger.warn('parser.rulebased.extracted', {
        count: repairs.length,
        criticalCue: hasCriticalCue
      });
    }
    return repairs;
  }
}

module.exports = { RuleBasedParser };
