'use strict';

/**
 * vendorAPI.js — simulated parts vendor / catalog integration.
 *
 * Stands in for a real wholesale parts API (WorldPac, NAPA PROLink, etc.). It
 * returns vendor *cost* (pre-margin) for the parts a repair needs, with
 * availability and lead time. Costs scale by vehicle class.
 *
 * Extends Failable so the resilience demo can simulate the catalog being down
 * (the #1 thing the autonomous error loop must survive). Returns fresh objects
 * every call so nothing downstream can mutate the catalog.
 */

const { Failable } = require('../utils/failable');
const { REPAIR_CATEGORY, AVAILABILITY } = require('../utils/constants');

const IN = AVAILABILITY.IN_STOCK;
const SPECIAL = AVAILABILITY.SPECIAL_ORDER;
const BACK = AVAILABILITY.BACKORDER;

/** Component-keyword catalog (most specific first). */
const CATALOG = [
  { re: /control arm bushing/i, parts: [{ partNumber: 'MOOG-K200234', description: 'Control arm bushing (MOOG Problem Solver)', baseCostUsd: 42, availability: IN, leadTimeHours: 6 }] },
  { re: /control arm/i, parts: [{ partNumber: 'MOOG-RK620421', description: 'Control arm w/ ball joint assembly', baseCostUsd: 128, availability: SPECIAL, leadTimeHours: 24 }] },
  { re: /ball joint/i, parts: [{ partNumber: 'MOOG-K500138', description: 'Ball joint (MOOG Problem Solver)', baseCostUsd: 58, availability: IN, leadTimeHours: 6 }] },
  { re: /rack (and|&) pinion|steering rack/i, parts: [
    { partNumber: 'A1C-26-2201R', description: 'Remanufactured rack & pinion assembly', baseCostUsd: 312, availability: SPECIAL, leadTimeHours: 48 },
    { partNumber: 'PSF-DOT3', description: 'Power steering fluid', baseCostUsd: 9, availability: IN, leadTimeHours: 1, ancillary: true }
  ] },
  { re: /tie rod/i, parts: [{ partNumber: 'MOOG-ES800123', description: 'Tie rod end (MOOG)', baseCostUsd: 34, availability: IN, leadTimeHours: 6 }] },
  { re: /wheel bearing|hub/i, parts: [{ partNumber: 'TIMKEN-HA590332', description: 'Hub bearing assembly (Timken)', baseCostUsd: 96, availability: IN, leadTimeHours: 24 }] },
  { re: /sway bar|stabilizer/i, parts: [{ partNumber: 'MOOG-K750456', description: 'Sway bar link kit', baseCostUsd: 28, availability: IN, leadTimeHours: 4 }] },
  { re: /strut|shock/i, parts: [{ partNumber: 'KYB-339201', description: 'Strut assembly (KYB Excel-G)', baseCostUsd: 118, availability: SPECIAL, leadTimeHours: 24 }] },
  { re: /brake pad/i, parts: [{ partNumber: 'WAGNER-ZD1234', description: 'Ceramic brake pad set (Wagner ThermoQuiet)', baseCostUsd: 48, availability: IN, leadTimeHours: 2 }] },
  { re: /rotor/i, parts: [{ partNumber: 'RAYBESTOS-580123', description: 'Brake rotor (Raybestos)', baseCostUsd: 62, availability: IN, leadTimeHours: 2 }] },
  { re: /caliper/i, parts: [{ partNumber: 'CARDONE-19-1234', description: 'Remanufactured brake caliper', baseCostUsd: 74, availability: SPECIAL, leadTimeHours: 24 }] },
  { re: /water pump/i, parts: [{ partNumber: 'GATES-43534', description: 'Water pump (Gates)', baseCostUsd: 88, availability: IN, leadTimeHours: 24 }, { partNumber: 'COOL-GAL', description: 'Coolant (1 gal)', baseCostUsd: 18, availability: IN, leadTimeHours: 1, ancillary: true }] },
  { re: /radiator/i, parts: [{ partNumber: 'SPECTRA-CU2801', description: 'Radiator (Spectra)', baseCostUsd: 145, availability: SPECIAL, leadTimeHours: 48 }] },
  { re: /alternator/i, parts: [{ partNumber: 'BOSCH-AL0815X', description: 'Remanufactured alternator (Bosch)', baseCostUsd: 132, availability: IN, leadTimeHours: 24 }] },
  { re: /starter/i, parts: [{ partNumber: 'DENSO-280-0123', description: 'Starter motor (Denso)', baseCostUsd: 118, availability: IN, leadTimeHours: 24 }] },
  { re: /battery/i, parts: [{ partNumber: 'INTERSTATE-MTP-94R', description: 'AGM battery', baseCostUsd: 165, availability: IN, leadTimeHours: 2 }] },
  { re: /cv (axle|joint|boot)|half.?shaft/i, parts: [{ partNumber: 'GSP-NCV12345', description: 'CV axle assembly', baseCostUsd: 78, availability: IN, leadTimeHours: 24 }] },
  { re: /timing belt/i, parts: [{ partNumber: 'GATES-TCKWP329', description: 'Timing belt kit w/ water pump', baseCostUsd: 215, availability: SPECIAL, leadTimeHours: 48 }] },
  { re: /serpentine|drive belt/i, parts: [{ partNumber: 'GATES-K060923', description: 'Serpentine belt', baseCostUsd: 32, availability: IN, leadTimeHours: 2 }] },
  { re: /spark plug|ignition coil/i, parts: [{ partNumber: 'NGK-ILZKAR7B11', description: 'Iridium spark plug set', baseCostUsd: 56, availability: IN, leadTimeHours: 2 }] },
  { re: /tire/i, parts: [{ partNumber: 'GY-AS-21560R16', description: 'Goodyear all-season tire', baseCostUsd: 142, availability: IN, leadTimeHours: 24 }] },
  { re: /a\/?c|air condition|compressor/i, parts: [{ partNumber: 'DENSO-471-1234', description: 'A/C compressor (Denso)', baseCostUsd: 228, availability: SPECIAL, leadTimeHours: 48 }] }
];

/** Category fallback when no component keyword matches. */
const CATEGORY_FALLBACK = {
  [REPAIR_CATEGORY.SUSPENSION]: { partNumber: 'GEN-SUSP', description: 'Suspension component', baseCostUsd: 95, availability: SPECIAL, leadTimeHours: 48 },
  [REPAIR_CATEGORY.STEERING]: { partNumber: 'GEN-STEER', description: 'Steering component', baseCostUsd: 140, availability: SPECIAL, leadTimeHours: 48 },
  [REPAIR_CATEGORY.BRAKES]: { partNumber: 'GEN-BRAKE', description: 'Brake component', baseCostUsd: 70, availability: IN, leadTimeHours: 12 },
  [REPAIR_CATEGORY.DRIVETRAIN]: { partNumber: 'GEN-DRIVE', description: 'Drivetrain component', baseCostUsd: 180, availability: SPECIAL, leadTimeHours: 72 },
  [REPAIR_CATEGORY.ENGINE]: { partNumber: 'GEN-ENGINE', description: 'Engine component', baseCostUsd: 160, availability: SPECIAL, leadTimeHours: 72 },
  [REPAIR_CATEGORY.ELECTRICAL]: { partNumber: 'GEN-ELEC', description: 'Electrical component', baseCostUsd: 110, availability: IN, leadTimeHours: 24 },
  [REPAIR_CATEGORY.HVAC]: { partNumber: 'GEN-HVAC', description: 'HVAC component', baseCostUsd: 130, availability: SPECIAL, leadTimeHours: 48 },
  [REPAIR_CATEGORY.TIRES]: { partNumber: 'GEN-TIRE', description: 'Tire', baseCostUsd: 120, availability: IN, leadTimeHours: 24 },
  [REPAIR_CATEGORY.FLUIDS]: { partNumber: 'GEN-FLUID', description: 'Fluid service kit', baseCostUsd: 35, availability: IN, leadTimeHours: 2 },
  [REPAIR_CATEGORY.BODY]: { partNumber: 'GEN-BODY', description: 'Body component', baseCostUsd: 175, availability: SPECIAL, leadTimeHours: 96 },
  [REPAIR_CATEGORY.MISC]: { partNumber: 'GEN-MISC', description: 'Component', baseCostUsd: 90, availability: SPECIAL, leadTimeHours: 48 }
};

const CLASS_COST_MULTIPLIER = {
  economy: 0.9, midsize: 1.0, suv: 1.1, truck: 1.15, luxury: 1.5, unknown: 1.05
};

class VendorAPI extends Failable {
  /**
   * Get vendor cost lines for a repair.
   * @param {Object} params
   * @param {string} params.category
   * @param {string} params.component
   * @param {Array<string>} [params.partHints]
   * @param {Object} [params.vehicle]
   * @returns {Promise<Array<Object>>}
   */
  async quote({ category, component, partHints = [], vehicle = {} }) {
    await this.simulateLatency();
    this.maybeFail('vendorAPI.quote');

    const haystack = `${component} ${partHints.join(' ')}`.toLowerCase();
    const mult = CLASS_COST_MULTIPLIER[vehicle.class] != null
      ? CLASS_COST_MULTIPLIER[vehicle.class]
      : CLASS_COST_MULTIPLIER.unknown;

    let lines = null;
    for (const row of CATALOG) {
      if (row.re.test(haystack)) {
        lines = row.parts;
        break;
      }
    }
    if (!lines) {
      lines = [CATEGORY_FALLBACK[category] || CATEGORY_FALLBACK[REPAIR_CATEGORY.MISC]];
    }

    const quoted = lines.map((p) => ({
      partNumber: p.partNumber,
      description: p.description,
      vendorId: 'vendor:worldpac',
      unitCostUsd: round2(p.baseCostUsd * mult),
      availability: p.availability,
      leadTimeHours: p.leadTimeHours,
      ancillary: p.ancillary === true
    }));

    if (this.logger) {
      this.logger.debug('vendor.quote', {
        component, lines: quoted.length, vehicleClass: vehicle.class
      });
    }
    return quoted;
  }
}

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

module.exports = { VendorAPI };
