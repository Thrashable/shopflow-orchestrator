'use strict';

/**
 * customerProfileService.js — simulated CRM lookup.
 *
 * Returns the loyalty / lifetime-value / sentiment signals the advisor cheat
 * sheet and margin logic use to tailor their output. Deterministic per
 * customerId so demos are stable; a few seeded customers give the demo nice,
 * legible profiles (a long-loyal regular, a fleet account, an at-risk customer).
 */

const crypto = require('crypto');
const { Failable } = require('../utils/failable');
const { CUSTOMER_TIER, SENTIMENT } = require('../utils/constants');

const KNOWN_CUSTOMERS = {
  'cust_regular_betty': {
    name: 'Betty Alvarez',
    tier: CUSTOMER_TIER.PREMIUM,
    loyaltyYears: 8,
    lifetimeValueUsd: 14_200,
    sentiment: SENTIMENT.POSITIVE,
    lastVisitAt: '2026-02-11',
    visitsLast12mo: 3,
    notes: 'Trusts the shop; always approves safety work. Prefers text updates.'
  },
  'cust_fleet_northwind': {
    name: 'Northwind Logistics (Fleet)',
    tier: CUSTOMER_TIER.FLEET,
    loyaltyYears: 4,
    lifetimeValueUsd: 86_500,
    sentiment: SENTIMENT.NEUTRAL,
    lastVisitAt: '2026-06-09',
    visitsLast12mo: 22,
    notes: 'Fleet manager approves via PO. Downtime is their biggest cost.'
  },
  'cust_atrisk_dwyer': {
    name: 'Sean Dwyer',
    tier: CUSTOMER_TIER.STANDARD,
    loyaltyYears: 1,
    lifetimeValueUsd: 620,
    sentiment: SENTIMENT.NEGATIVE,
    lastVisitAt: '2026-05-30',
    visitsLast12mo: 2,
    notes: 'Disputed a prior invoice. Price-sensitive; wants itemized justification.'
  }
};

class CustomerProfileService extends Failable {
  /**
   * @param {string} customerId
   * @returns {Promise<Object>} customer profile
   */
  async getProfile(customerId) {
    await this.simulateLatency();
    this.maybeFail('customerProfileService.getProfile');

    const id = String(customerId || '').trim();

    if (KNOWN_CUSTOMERS[id]) {
      return { customerId: id, ...KNOWN_CUSTOMERS[id], sourcedFrom: 'crm:seeded' };
    }

    // Deterministic synthesis for arbitrary ids.
    const seed = hashToInt(id || 'anonymous');
    const tier = pickTier(seed);
    const loyaltyYears = seed % 12;
    const sentiment = pickSentiment(seed);

    return {
      customerId: id || 'anonymous',
      name: null,
      tier,
      loyaltyYears,
      lifetimeValueUsd: 250 + (seed % 20_000),
      sentiment,
      lastVisitAt: loyaltyYears > 0 ? deterministicDate(seed) : null,
      visitsLast12mo: seed % 6,
      notes: null,
      sourcedFrom: 'crm:synthesized'
    };
  }
}

function pickTier(seed) {
  const r = seed % 100;
  if (r < 10) return CUSTOMER_TIER.FLEET;
  if (r < 35) return CUSTOMER_TIER.PREMIUM;
  return CUSTOMER_TIER.STANDARD;
}

function pickSentiment(seed) {
  const r = (seed >> 3) % 100;
  if (r < 15) return SENTIMENT.NEGATIVE;
  if (r < 55) return SENTIMENT.NEUTRAL;
  return SENTIMENT.POSITIVE;
}

function hashToInt(s) {
  const h = crypto.createHash('sha256').update(String(s)).digest();
  return h.readUInt32BE(4);
}

function deterministicDate(seed) {
  const daysAgo = 14 + (seed % 400);
  const ms = Date.parse('2026-06-24T00:00:00Z') - daysAgo * 24 * 3600 * 1000;
  return new Date(ms).toISOString().slice(0, 10);
}

module.exports = { CustomerProfileService };
