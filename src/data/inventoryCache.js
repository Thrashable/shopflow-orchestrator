'use strict';

/**
 * inventoryCache.js — a recent local snapshot of vendor pricing.
 *
 * This is the FIRST fallback when the live vendor API is unavailable. A nightly
 * (or rolling) job mirrors common, fast-moving parts so the shop can keep
 * quoting during a vendor outage. Coverage is intentionally partial — only the
 * high-velocity categories are mirrored — which is realistic and lets the
 * resilience demo show both a cache HIT (brakes) and a cache MISS that escalates
 * to the emergency matrix (suspension/steering).
 *
 * Returns null when the repair's category isn't mirrored, signalling the caller
 * to drop to the emergency pricing matrix.
 */

const { Failable } = require('../utils/failable');
const { normalizeSourcedPart } = require('../models');
const { REPAIR_CATEGORY, AVAILABILITY } = require('../utils/constants');

/** Categories the cache mirrors, with representative cached vendor lines. */
const CACHE_SNAPSHOT = {
  [REPAIR_CATEGORY.BRAKES]: [
    { partNumber: 'CACHE-BP-2201', description: 'Ceramic brake pad set (cached)', vendorId: 'cache:napa', unitCostUsd: 62.5, availability: AVAILABILITY.IN_STOCK, leadTimeHours: 2 },
    { partNumber: 'CACHE-RT-7745', description: 'Premium brake rotor (cached)', vendorId: 'cache:napa', unitCostUsd: 79.0, availability: AVAILABILITY.IN_STOCK, leadTimeHours: 2 }
  ],
  [REPAIR_CATEGORY.TIRES]: [
    { partNumber: 'CACHE-TR-ALLSEASON', description: 'All-season tire (cached)', vendorId: 'cache:tirerack', unitCostUsd: 138.0, availability: AVAILABILITY.IN_STOCK, leadTimeHours: 24 }
  ],
  [REPAIR_CATEGORY.FLUIDS]: [
    { partNumber: 'CACHE-FL-ATF', description: 'Full-synthetic fluid service kit (cached)', vendorId: 'cache:valvoline', unitCostUsd: 41.0, availability: AVAILABILITY.IN_STOCK, leadTimeHours: 1 }
  ]
};

class InventoryCache extends Failable {
  /**
   * @param {import('../models').ParsedRepair} repair
   * @param {Object} vehicle
   * @returns {Promise<Array<Object>|null>} cached parts, or null if uncovered
   */
  async lookupForRepair(repair, vehicle) {
    await this.simulateLatency();
    this.maybeFail('inventoryCache.lookupForRepair');

    const lines = CACHE_SNAPSHOT[repair.category];
    if (!lines) {
      if (this.logger) {
        this.logger.debug('inventory_cache.miss', {
          category: repair.category,
          repairId: repair.repairId
        });
      }
      return null;
    }

    const qty = quantityForSide(repair.side);
    if (this.logger) {
      this.logger.info('inventory_cache.hit', {
        category: repair.category,
        repairId: repair.repairId,
        lines: lines.length
      });
    }

    return lines.map((line) =>
      normalizeSourcedPart({
        ...line,
        quantity: line.partNumber.includes('RT') || line.partNumber.includes('TR') ? qty : line.quantity || 1,
        fromEmergencyMatrix: false
      })
    );
  }

  /** Whether the cache currently mirrors a given category. */
  covers(category) {
    return Boolean(CACHE_SNAPSHOT[category]);
  }
}

function quantityForSide(side) {
  if (side === 'both' || side === 'front' || side === 'rear') return 2;
  return 1;
}

module.exports = { InventoryCache };
