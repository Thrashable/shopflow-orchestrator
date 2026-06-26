'use strict';

/**
 * laborTimeGuide.js — standard repair-time lookups (a simplified Mitchell/ALLDATA
 * style guide).
 *
 * The parser usually supplies estLaborHours; this is the backstop the
 * orchestrator uses when it doesn't (e.g. an LLM omitted it, or a repair came
 * from a digital-inspection item). Times are adjusted by vehicle class because
 * the same job takes longer on a packaging-tight luxury car or a heavy truck.
 */

const { VEHICLE_CLASS } = require('../utils/constants');

/** Base book-times in hours, matched by component keyword (specific first). */
const TIME_TABLE = [
  { re: /control arm bushing/i, hours: 2.0 },
  { re: /control arm/i, hours: 2.5 },
  { re: /ball joint/i, hours: 1.5 },
  { re: /rack (and|&) pinion|steering rack/i, hours: 3.5 },
  { re: /tie rod/i, hours: 1.0 },
  { re: /wheel bearing|hub/i, hours: 1.8 },
  { re: /sway bar|stabilizer/i, hours: 1.0 },
  { re: /strut|shock/i, hours: 2.0 },
  { re: /brake pad/i, hours: 1.2 },
  { re: /rotor/i, hours: 1.2 },
  { re: /caliper/i, hours: 1.5 },
  { re: /brake/i, hours: 1.5 },
  { re: /water pump/i, hours: 2.5 },
  { re: /radiator/i, hours: 2.0 },
  { re: /alternator/i, hours: 1.5 },
  { re: /starter/i, hours: 1.5 },
  { re: /battery/i, hours: 0.5 },
  { re: /cv (axle|joint|boot)|half.?shaft/i, hours: 2.0 },
  { re: /timing belt|timing chain/i, hours: 4.5 },
  { re: /serpentine|drive belt/i, hours: 0.8 },
  { re: /spark plug|ignition coil/i, hours: 1.2 },
  { re: /transmission/i, hours: 2.0 },
  { re: /tire/i, hours: 0.5 },
  { re: /a\/?c|air condition|compressor/i, hours: 2.5 }
];

const CLASS_TIME_MULTIPLIER = {
  [VEHICLE_CLASS.ECONOMY]: 0.95,
  [VEHICLE_CLASS.MIDSIZE]: 1.0,
  [VEHICLE_CLASS.SUV]: 1.08,
  [VEHICLE_CLASS.TRUCK]: 1.15,
  [VEHICLE_CLASS.LUXURY]: 1.25,
  [VEHICLE_CLASS.UNKNOWN]: 1.05
};

class LaborTimeGuide {
  /**
   * @param {Object} [opts]
   * @param {import('../utils/logger').Logger} [opts.logger]
   */
  constructor(opts = {}) {
    this.logger = opts.logger || null;
  }

  /**
   * @param {Object} vehicle
   * @param {string} component
   * @param {string} [side]
   * @returns {number} labor hours (rounded to 0.1)
   */
  lookup(vehicle, component, side = 'n/a') {
    const base = this._baseHours(component);
    const cls = (vehicle && vehicle.class) || VEHICLE_CLASS.UNKNOWN;
    const mult = CLASS_TIME_MULTIPLIER[cls] != null ? CLASS_TIME_MULTIPLIER[cls] : 1.05;

    // Both sides / a full axle take more time, but share setup (not a clean 2x).
    const sideMult = side === 'both' ? 1.8 : 1.0;

    const hours = base * mult * sideMult;
    return Math.max(0.2, Math.round(hours * 10) / 10);
  }

  _baseHours(component) {
    const c = String(component || '');
    for (const row of TIME_TABLE) {
      if (row.re.test(c)) return row.hours;
    }
    return 1.0; // sensible default for an unknown component
  }
}

module.exports = { LaborTimeGuide };
