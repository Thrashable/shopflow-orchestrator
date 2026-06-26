'use strict';

/**
 * models/index.js — canonical data shapes for the pipeline.
 *
 * These factory/normalizer functions are the single place that guarantees a
 * ParsedRepair or SourcedPart has every field the downstream stages expect.
 * Parsers and the underwriter run their output through these so a missing
 * field can never blow up three stages later.
 *
 * The JSDoc typedefs below are the contract; the orchestrator mirrors them.
 */

const { REPAIR_SEVERITY, REPAIR_CATEGORY, AVAILABILITY } = require('../utils/constants');
const { shortId } = require('../utils/ids');

/**
 * @typedef {Object} ParsedRepair
 * @property {string} repairId
 * @property {string} category              one of REPAIR_CATEGORY
 * @property {string} component             human label, e.g. 'front lower control arm bushing'
 * @property {string} side                  'left'|'right'|'both'|'front'|'rear'|'n/a'
 * @property {string} severity              one of REPAIR_SEVERITY
 * @property {string} mechanicalReasoning   mechanic-to-mechanic justification
 * @property {string} safetyImplication     consequence of leaving it
 * @property {Array<string>} symptoms
 * @property {Array<string>} requiredPartHints
 * @property {number} [estLaborHours]
 * @property {number} confidence            0..1 parser confidence
 * @property {boolean} parserFallbackUsed
 */

const VALID_SEVERITIES = new Set(Object.values(REPAIR_SEVERITY));
const VALID_CATEGORIES = new Set(Object.values(REPAIR_CATEGORY));

/**
 * Normalize a partial repair into a complete, valid ParsedRepair.
 * @param {Partial<ParsedRepair>} partial
 * @returns {ParsedRepair}
 */
function normalizeParsedRepair(partial = {}) {
  const category = VALID_CATEGORIES.has(partial.category)
    ? partial.category
    : REPAIR_CATEGORY.MISC;
  const severity = VALID_SEVERITIES.has(partial.severity)
    ? partial.severity
    : REPAIR_SEVERITY.ADVISORY;

  return {
    repairId: partial.repairId || shortId('rep', 8),
    category,
    component: clean(partial.component) || 'unspecified component',
    side: partial.side || 'n/a',
    severity,
    mechanicalReasoning: clean(partial.mechanicalReasoning) || 'Flagged during inspection.',
    safetyImplication: clean(partial.safetyImplication) || 'See technician note.',
    symptoms: Array.isArray(partial.symptoms) ? partial.symptoms.filter(Boolean) : [],
    requiredPartHints: Array.isArray(partial.requiredPartHints)
      ? partial.requiredPartHints.filter(Boolean)
      : [],
    estLaborHours: Number.isFinite(partial.estLaborHours) ? partial.estLaborHours : undefined,
    confidence: clamp01(partial.confidence != null ? partial.confidence : 0.8),
    parserFallbackUsed: partial.parserFallbackUsed === true
  };
}

/**
 * @typedef {Object} SourcedPart
 * @property {string} partNumber
 * @property {string} description
 * @property {string} vendorId
 * @property {number} unitCostUsd
 * @property {number} quantity
 * @property {string} availability          one of AVAILABILITY
 * @property {number} leadTimeHours
 * @property {boolean} fromEmergencyMatrix
 */

/**
 * Normalize a partial part into a complete, valid SourcedPart.
 * @param {Partial<SourcedPart>} partial
 * @returns {SourcedPart}
 */
function normalizeSourcedPart(partial = {}) {
  return {
    partNumber: clean(partial.partNumber) || 'UNKNOWN',
    description: clean(partial.description) || 'Replacement part',
    vendorId: clean(partial.vendorId) || 'unknown',
    unitCostUsd: Number.isFinite(partial.unitCostUsd) ? round2(partial.unitCostUsd) : 0,
    quantity: Number.isFinite(partial.quantity) && partial.quantity > 0
      ? Math.round(partial.quantity)
      : 1,
    availability: Object.values(AVAILABILITY).includes(partial.availability)
      ? partial.availability
      : AVAILABILITY.SPECIAL_ORDER,
    leadTimeHours: Number.isFinite(partial.leadTimeHours) ? partial.leadTimeHours : 48,
    fromEmergencyMatrix: partial.fromEmergencyMatrix === true
  };
}

function clean(s) {
  if (s == null) return '';
  return String(s).replace(/\s+/g, ' ').trim();
}

function clamp01(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return 0.8;
  return Math.max(0, Math.min(1, x));
}

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

module.exports = {
  normalizeParsedRepair,
  normalizeSourcedPart,
  VALID_SEVERITIES,
  VALID_CATEGORIES
};
