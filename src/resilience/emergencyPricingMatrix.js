'use strict';

/**
 * emergencyPricingMatrix.js — the absolute last-resort pricing source.
 *
 * When BOTH the live vendor API and the recent inventory-cache snapshot are
 * unavailable, the underwriter falls back to this hard-coded matrix so the
 * customer still receives a number instead of an error. The numbers here are
 * deliberately CONSERVATIVE (priced high): it is far better to quote slightly
 * high and adjust down at the counter than to quote low and eat the margin.
 *
 * Every line sourced from here is flagged for human review before the customer
 * is allowed to commit (the orchestrator enforces that).
 *
 * Costs are vendor *base costs* (pre-margin). The orchestrator applies an
 * additional emergency markup multiplier on top.
 */

const { REPAIR_CATEGORY } = require('../utils/constants');

/**
 * Component-specific overrides matched by keyword (most specific first).
 * @type {Array<{match: RegExp, parts: Array<Object>}>}
 */
const COMPONENT_OVERRIDES = [
  {
    match: /ball joint/i,
    parts: [{ partNumber: 'EM-BJ-UNIV', description: 'Ball joint (emergency estimate)', baseCostUsd: 78, quantity: 1, leadTimeHours: 24 }]
  },
  {
    match: /control arm/i,
    parts: [{ partNumber: 'EM-CA-UNIV', description: 'Control arm assembly (emergency estimate)', baseCostUsd: 165, quantity: 1, leadTimeHours: 48 }]
  },
  {
    match: /rack and pinion|rack & pinion|steering rack/i,
    parts: [{ partNumber: 'EM-RP-UNIV', description: 'Rack and pinion assembly (emergency estimate)', baseCostUsd: 340, quantity: 1, leadTimeHours: 72 }]
  },
  {
    match: /tie rod/i,
    parts: [{ partNumber: 'EM-TR-UNIV', description: 'Tie rod end (emergency estimate)', baseCostUsd: 52, quantity: 1, leadTimeHours: 24 }]
  },
  {
    match: /wheel bearing|hub bearing/i,
    parts: [{ partNumber: 'EM-WB-UNIV', description: 'Wheel bearing/hub (emergency estimate)', baseCostUsd: 130, quantity: 1, leadTimeHours: 48 }]
  },
  {
    match: /water pump/i,
    parts: [{ partNumber: 'EM-WP-UNIV', description: 'Water pump (emergency estimate)', baseCostUsd: 145, quantity: 1, leadTimeHours: 48 }]
  },
  {
    match: /brake pad|brake/i,
    parts: [
      { partNumber: 'EM-BP-UNIV', description: 'Brake pad set (emergency estimate)', baseCostUsd: 70, quantity: 1, leadTimeHours: 12 },
      { partNumber: 'EM-RT-UNIV', description: 'Brake rotor (emergency estimate)', baseCostUsd: 85, quantity: 2, leadTimeHours: 24 }
    ]
  }
];

/**
 * Category-level fallbacks (one representative line per system).
 * @type {Object<string, Array<Object>>}
 */
const CATEGORY_MATRIX = {
  [REPAIR_CATEGORY.SUSPENSION]: [{ partNumber: 'EM-SUSP', description: 'Suspension component (emergency estimate)', baseCostUsd: 150, quantity: 1, leadTimeHours: 48 }],
  [REPAIR_CATEGORY.STEERING]: [{ partNumber: 'EM-STEER', description: 'Steering component (emergency estimate)', baseCostUsd: 220, quantity: 1, leadTimeHours: 48 }],
  [REPAIR_CATEGORY.BRAKES]: [{ partNumber: 'EM-BRAKE', description: 'Brake system component (emergency estimate)', baseCostUsd: 95, quantity: 1, leadTimeHours: 24 }],
  [REPAIR_CATEGORY.DRIVETRAIN]: [{ partNumber: 'EM-DRIVE', description: 'Drivetrain component (emergency estimate)', baseCostUsd: 260, quantity: 1, leadTimeHours: 72 }],
  [REPAIR_CATEGORY.ENGINE]: [{ partNumber: 'EM-ENGINE', description: 'Engine component (emergency estimate)', baseCostUsd: 240, quantity: 1, leadTimeHours: 72 }],
  [REPAIR_CATEGORY.ELECTRICAL]: [{ partNumber: 'EM-ELEC', description: 'Electrical component (emergency estimate)', baseCostUsd: 140, quantity: 1, leadTimeHours: 48 }],
  [REPAIR_CATEGORY.HVAC]: [{ partNumber: 'EM-HVAC', description: 'HVAC component (emergency estimate)', baseCostUsd: 180, quantity: 1, leadTimeHours: 48 }],
  [REPAIR_CATEGORY.TIRES]: [{ partNumber: 'EM-TIRE', description: 'Tire (emergency estimate)', baseCostUsd: 130, quantity: 1, leadTimeHours: 24 }],
  [REPAIR_CATEGORY.FLUIDS]: [{ partNumber: 'EM-FLUID', description: 'Fluid service (emergency estimate)', baseCostUsd: 45, quantity: 1, leadTimeHours: 4 }],
  [REPAIR_CATEGORY.BODY]: [{ partNumber: 'EM-BODY', description: 'Body component (emergency estimate)', baseCostUsd: 200, quantity: 1, leadTimeHours: 96 }],
  [REPAIR_CATEGORY.MISC]: [{ partNumber: 'EM-MISC', description: 'Component (emergency estimate)', baseCostUsd: 120, quantity: 1, leadTimeHours: 48 }]
};

/** Vehicle-class cost multipliers — luxury and trucks cost more to parts. */
const CLASS_MULTIPLIER = {
  economy: 0.9,
  midsize: 1.0,
  suv: 1.12,
  truck: 1.18,
  luxury: 1.45,
  unknown: 1.05
};

class EmergencyPricingMatrix {
  /**
   * @param {Object} params
   * @param {string} params.category
   * @param {string} [params.component]
   * @param {string} [params.vehicleClass]
   * @returns {Array<{partNumber:string, description:string, baseCostUsd:number,
   *                  quantity:number, leadTimeHours:number}>}
   */
  lookup({ category, component = '', vehicleClass = 'unknown' } = {}) {
    const multiplier = CLASS_MULTIPLIER[vehicleClass] != null
      ? CLASS_MULTIPLIER[vehicleClass]
      : CLASS_MULTIPLIER.unknown;

    // 1) Try the most specific match: component keyword.
    let base = null;
    for (const override of COMPONENT_OVERRIDES) {
      if (override.match.test(component)) {
        base = override.parts;
        break;
      }
    }

    // 2) Fall back to the category line.
    if (!base) {
      base = CATEGORY_MATRIX[category] || CATEGORY_MATRIX[REPAIR_CATEGORY.MISC];
    }

    // Apply the class multiplier and return fresh copies (never share state).
    return base.map((p) => ({
      partNumber: p.partNumber,
      description: p.description,
      baseCostUsd: round2(p.baseCostUsd * multiplier),
      quantity: p.quantity,
      leadTimeHours: p.leadTimeHours
    }));
  }
}

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

module.exports = { EmergencyPricingMatrix, CLASS_MULTIPLIER };
