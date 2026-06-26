'use strict';

/**
 * partsUnderwriter.js — sources the parts a repair needs from the live vendor.
 *
 * This is the HAPPY path only. It calls the vendor API and normalizes the
 * result into SourcedPart objects, setting quantity from the repair's side
 * (a "both"/axle job needs two of the primary part; ancillary items like fluid
 * stay at one).
 *
 * It deliberately does NOT catch vendor errors — when the vendor is down it
 * lets the error propagate so the orchestrator's resilience loop owns the
 * fallback decision (cache snapshot -> emergency matrix). Keeping the fallback
 * policy in one place (the orchestrator) is what makes the system's behavior
 * auditable.
 */

const { normalizeSourcedPart } = require('../models');

class PartsUnderwriter {
  /**
   * @param {Object} deps
   * @param {import('./vendorAPI').VendorAPI} deps.vendorAPI
   * @param {import('../data/inventoryCache').InventoryCache} [deps.inventoryCache]
   * @param {import('../utils/logger').Logger} [deps.logger]
   */
  constructor(deps = {}) {
    this.vendorAPI = deps.vendorAPI;
    this.inventoryCache = deps.inventoryCache || null;
    this.logger = deps.logger || null;
  }

  /**
   * @param {import('../models').ParsedRepair} repair
   * @param {Object} vehicle
   * @returns {Promise<Array<import('../models').SourcedPart>>}
   */
  async sourceForRepair(repair, vehicle) {
    const quoted = await this.vendorAPI.quote({
      category: repair.category,
      component: repair.component,
      partHints: repair.requiredPartHints,
      vehicle
    });

    const primaryQty = quantityForSide(repair.side);

    const parts = quoted.map((q) =>
      normalizeSourcedPart({
        partNumber: q.partNumber,
        description: q.description,
        vendorId: q.vendorId,
        unitCostUsd: q.unitCostUsd,
        quantity: q.ancillary ? 1 : primaryQty,
        availability: q.availability,
        leadTimeHours: q.leadTimeHours,
        fromEmergencyMatrix: false
      })
    );

    if (this.logger) {
      this.logger.debug('underwriter.sourced', {
        repairId: repair.repairId,
        parts: parts.length,
        totalUnits: parts.reduce((s, p) => s + p.quantity, 0)
      });
    }
    return parts;
  }
}

function quantityForSide(side) {
  // "both" / a full axle implies two of the primary part.
  if (side === 'both') return 2;
  return 1;
}

module.exports = { PartsUnderwriter };
