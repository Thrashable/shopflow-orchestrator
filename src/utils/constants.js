'use strict';

/**
 * constants.js — shared domain enums and vocabularies.
 *
 * REPAIR_SEVERITY values here MUST match the literals the orchestrator compares
 * against (it keeps a local copy for self-containment). They are the single
 * source of truth for the parsing, pricing, and translation layers.
 */

/** Customer-facing urgency buckets. */
const REPAIR_SEVERITY = Object.freeze({
  CRITICAL_SAFETY: 'critical_safety', // pull-the-keys-now
  RECOMMENDED: 'recommended',         // will fail soon
  ADVISORY: 'advisory'                // monitor
});

/** Mechanical system categories used throughout sourcing + copy. */
const REPAIR_CATEGORY = Object.freeze({
  SUSPENSION: 'suspension',
  STEERING: 'steering',
  BRAKES: 'brakes',
  DRIVETRAIN: 'drivetrain',
  ENGINE: 'engine',
  ELECTRICAL: 'electrical',
  HVAC: 'hvac',
  TIRES: 'tires',
  FLUIDS: 'fluids',
  BODY: 'body',
  MISC: 'misc'
});

/** Part availability states surfaced by the vendor + cache + emergency layers. */
const AVAILABILITY = Object.freeze({
  IN_STOCK: 'in_stock',
  BACKORDER: 'backorder',
  SPECIAL_ORDER: 'special_order'
});

/** Customer pricing/loyalty tiers. */
const CUSTOMER_TIER = Object.freeze({
  STANDARD: 'STANDARD',
  PREMIUM: 'PREMIUM',
  FLEET: 'FLEET'
});

/** Vehicle classes used for labor-rate and labor-time adjustments. */
const VEHICLE_CLASS = Object.freeze({
  ECONOMY: 'economy',
  MIDSIZE: 'midsize',
  SUV: 'suv',
  TRUCK: 'truck',
  LUXURY: 'luxury',
  UNKNOWN: 'unknown'
});

const SENTIMENT = Object.freeze({
  POSITIVE: 'positive',
  NEUTRAL: 'neutral',
  NEGATIVE: 'negative',
  UNKNOWN: 'unknown'
});

/**
 * Mechanical shorthand expansion table. Technicians write fast; this restores
 * the longhand the parser and customer copy need. Matched as whole words,
 * case-insensitively, longest-key-first.
 */
const SHORTHAND = Object.freeze({
  'ca': 'control arm',
  'lca': 'lower control arm',
  'uca': 'upper control arm',
  'r&p': 'rack and pinion',
  'r & p': 'rack and pinion',
  'cv': 'constant velocity',
  'wp': 'water pump',
  'ac': 'air conditioning',
  'a/c': 'air conditioning',
  'abs': 'anti-lock brake system',
  'tps': 'throttle position sensor',
  'o2': 'oxygen sensor',
  'pcv': 'positive crankcase ventilation',
  'tie rod': 'tie rod',
  'sway': 'sway bar',
  'rotor': 'rotor',
  'lf': 'left front',
  'rf': 'right front',
  'lr': 'left rear',
  'rr': 'right rear',
  'frt': 'front',
  'rad': 'radiator',
  'temp': 'temperature',
  'susp': 'suspension',
  'trans': 'transmission',
  'diff': 'differential',
  'whl': 'wheel',
  'brg': 'bearing',
  'blown': 'blown',
  'cyl': 'cylinder'
});

module.exports = {
  REPAIR_SEVERITY,
  REPAIR_CATEGORY,
  AVAILABILITY,
  CUSTOMER_TIER,
  VEHICLE_CLASS,
  SENTIMENT,
  SHORTHAND
};
