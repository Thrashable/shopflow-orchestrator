'use strict';

/**
 * tierConfig.js — pricing configuration, keyed by SHOP tier.
 *
 * The orchestrator selects one of these by config.shopTier and hands it to the
 * MarginCalculator. Each config defines:
 *   - baseLaborRate           the retail door rate ($/hr) the shop charges
 *   - classRateAdjustment     +/- $/hr by vehicle class (luxury/trucks cost more)
 *   - partsMarginBands        parts margin %, banded by vendor parts cost
 *                             (smaller parts carry higher margin — industry norm)
 *   - customerTierAdjustment  per-customer-tier rate + margin tweaks
 *
 * Pricing model (documented intent): LABOR is billed at the retail door rate
 * directly (its margin is baked into the rate). PARTS are marked up via the
 * bands. The MarginCalculator converts those two facts into the single blended
 * "marginPercent on subtotal" that the orchestrator's retail formula expects,
 * so labor is never double-margined.
 */

const { CUSTOMER_TIER } = require('../utils/constants');

/** Shared parts-margin band shape. Bands are [maxPartsCostUsd, marginPercent]. */
function bands(offset = 0) {
  return [
    { upTo: 50, marginPercent: 55 + offset },
    { upTo: 150, marginPercent: 45 + offset },
    { upTo: 400, marginPercent: 38 + offset },
    { upTo: 800, marginPercent: 30 + offset },
    { upTo: Infinity, marginPercent: 25 + offset }
  ];
}

const TIER_CONFIG = {
  STANDARD: {
    label: 'STANDARD',
    baseLaborRate: 140,
    classRateAdjustment: { economy: -10, midsize: 0, suv: 8, truck: 12, luxury: 30, unknown: 0 },
    partsMarginBands: bands(0),
    customerTierAdjustment: {
      [CUSTOMER_TIER.STANDARD]: { laborRateDelta: 0, marginDelta: 0 },
      [CUSTOMER_TIER.PREMIUM]: { laborRateDelta: 0, marginDelta: 0 },   // premium = full price, white-glove service
      [CUSTOMER_TIER.FLEET]: { laborRateDelta: -15, marginDelta: -10 }  // fleet = negotiated volume discount
    }
  },
  PREMIUM: {
    label: 'PREMIUM',
    baseLaborRate: 165,
    classRateAdjustment: { economy: -8, midsize: 0, suv: 10, truck: 14, luxury: 35, unknown: 0 },
    partsMarginBands: bands(5),
    customerTierAdjustment: {
      [CUSTOMER_TIER.STANDARD]: { laborRateDelta: 0, marginDelta: 0 },
      [CUSTOMER_TIER.PREMIUM]: { laborRateDelta: 0, marginDelta: 0 },
      [CUSTOMER_TIER.FLEET]: { laborRateDelta: -20, marginDelta: -12 }
    }
  },
  FLEET: {
    label: 'FLEET',
    baseLaborRate: 125,
    classRateAdjustment: { economy: -5, midsize: 0, suv: 6, truck: 10, luxury: 20, unknown: 0 },
    partsMarginBands: bands(-5),
    customerTierAdjustment: {
      [CUSTOMER_TIER.STANDARD]: { laborRateDelta: 0, marginDelta: 0 },
      [CUSTOMER_TIER.PREMIUM]: { laborRateDelta: 0, marginDelta: 2 },
      [CUSTOMER_TIER.FLEET]: { laborRateDelta: -10, marginDelta: -8 }
    }
  }
};

module.exports = { TIER_CONFIG };
