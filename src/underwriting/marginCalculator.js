'use strict';

/**
 * marginCalculator.js — resolves labor rate and the margin to apply.
 *
 * Pricing model (see tierConfig.js): labor is billed at the retail door rate
 * (its profit is in the rate), and parts are marked up via cost-banded margins.
 * The orchestrator's retail formula is retail = (parts + labor) * (1 + margin),
 * so to avoid double-margining labor we return the *blended* margin that makes
 * that formula reproduce "parts marked up + labor at rate":
 *
 *   retail            = parts*(1+partsMargin) + labor
 *   blendedMargin     = (retail / (parts+labor)) - 1
 *                     = parts*partsMargin / (parts+labor)
 *
 * This keeps a single, auditable margin number on each line while the
 * underlying economics stay correct.
 */

const { CUSTOMER_TIER } = require('../utils/constants');

const MIN_PARTS_MARGIN = 12;     // never sell parts below this margin %
const EMERGENCY_MARGIN_CUT = 8;  // emergency base cost is already inflated -> trim margin

class MarginCalculator {
  /**
   * @param {Object} opts
   * @param {Object} opts.tierConfig one entry from TIER_CONFIG (the shop's tier)
   * @param {import('../utils/logger').Logger} [opts.logger]
   */
  constructor(opts = {}) {
    this.tierConfig = opts.tierConfig;
    this.logger = opts.logger || null;
    if (!this.tierConfig) {
      throw new Error('MarginCalculator requires a tierConfig');
    }
  }

  /**
   * @param {Object} params
   * @param {string} [params.shopTier]
   * @param {string} params.vehicleClass
   * @param {string} params.customerTier
   * @returns {number} retail labor rate ($/hr)
   */
  resolveLaborRate({ vehicleClass, customerTier }) {
    const cfg = this.tierConfig;
    const classAdj = cfg.classRateAdjustment[vehicleClass] != null
      ? cfg.classRateAdjustment[vehicleClass]
      : 0;
    const custAdj = (cfg.customerTierAdjustment[customerTier] || {}).laborRateDelta || 0;
    const rate = cfg.baseLaborRate + classAdj + custAdj;
    return Math.max(60, Math.round(rate)); // floor protects against bad config
  }

  /**
   * @param {Object} params
   * @param {string} params.repairCategory
   * @param {string} params.severity
   * @param {string} params.customerTier
   * @param {number} params.partsCostUsd
   * @param {number} params.laborCostUsd
   * @param {boolean} [params.emergencyPricingUsed]
   * @returns {{tier: string, marginPercent: number, partsMarginPercent: number,
   *            laborMarginPercent: number}}
   */
  selectMarginPlan({
    customerTier,
    partsCostUsd,
    laborCostUsd,
    emergencyPricingUsed = false
  }) {
    const cfg = this.tierConfig;

    // 1) Base parts margin from the cost band.
    let partsMargin = this._bandMargin(partsCostUsd);

    // 2) Customer-tier adjustment (fleet discounts, etc.).
    const custAdj = (cfg.customerTierAdjustment[customerTier] || {}).marginDelta || 0;
    partsMargin += custAdj;

    // 3) Emergency pricing already inflated the base cost -> trim margin so we
    //    don't compound the customer's bill during a degraded run.
    if (emergencyPricingUsed) {
      partsMargin -= EMERGENCY_MARGIN_CUT;
    }

    partsMargin = Math.max(MIN_PARTS_MARGIN, partsMargin);

    // 4) Blend onto the (parts + labor) subtotal; labor carries no extra margin.
    const subtotal = num(partsCostUsd) + num(laborCostUsd);
    const blended = subtotal > 0 ? (num(partsCostUsd) * (partsMargin / 100)) / subtotal : 0;
    const marginPercent = round2(blended * 100);

    const tier = customerTier || CUSTOMER_TIER.STANDARD;

    if (this.logger) {
      this.logger.debug('margin.plan', {
        tier, partsMargin, marginPercent, emergencyPricingUsed
      });
    }

    return {
      tier,
      marginPercent,
      partsMarginPercent: round2(partsMargin),
      laborMarginPercent: 0
    };
  }

  _bandMargin(partsCostUsd) {
    const cost = num(partsCostUsd);
    for (const band of this.tierConfig.partsMarginBands) {
      if (cost <= band.upTo) return band.marginPercent;
    }
    return this.tierConfig.partsMarginBands[this.tierConfig.partsMarginBands.length - 1].marginPercent;
  }
}

function num(n) {
  return Number.isFinite(n) ? n : 0;
}

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

module.exports = { MarginCalculator };
