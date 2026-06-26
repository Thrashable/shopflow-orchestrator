'use strict';

/**
 * vehicleService.js — simulated VIN decode + service history.
 *
 * In production this wraps a VIN-decode provider (NHTSA / DataOne) and the
 * shop's DMS for service history. Here it is a deterministic simulation: the
 * same VIN always returns the same vehicle, so demos and tests are stable.
 *
 * A handful of "known" VINs are seeded for nice demo output; any other VIN is
 * decoded heuristically from its World Manufacturer Identifier and model-year
 * character.
 */

const crypto = require('crypto');
const { Failable } = require('../utils/failable');
const { VEHICLE_CLASS } = require('../utils/constants');

/** Seeded VINs -> rich vehicle records for predictable demos. */
const KNOWN_VINS = {
  '2HKRW2H53HH123456': {
    year: 2017, make: 'Honda', model: 'CR-V', trim: 'EX-L', class: VEHICLE_CLASS.SUV
  },
  '1FTFW1ET5DFC10312': {
    year: 2013, make: 'Ford', model: 'F-150', trim: 'XLT', class: VEHICLE_CLASS.TRUCK
  },
  '5YJ3E1EA7KF000316': {
    year: 2019, make: 'Tesla', model: 'Model 3', trim: 'Standard Range', class: VEHICLE_CLASS.LUXURY
  },
  'JTDKARFU0J3059112': {
    year: 2018, make: 'Toyota', model: 'Prius', trim: 'Two', class: VEHICLE_CLASS.ECONOMY
  }
};

/** First-character / WMI hints -> manufacturer. */
const WMI_MAKES = {
  '1HG': 'Honda', '2HK': 'Honda', 'JHM': 'Honda',
  '1FT': 'Ford', '1FA': 'Ford', '3FA': 'Ford',
  '1G1': 'Chevrolet', '1GC': 'Chevrolet',
  '5YJ': 'Tesla',
  'JTD': 'Toyota', '4T1': 'Toyota', '5TD': 'Toyota',
  'WBA': 'BMW', 'WDD': 'Mercedes-Benz', 'WAU': 'Audi',
  'KMH': 'Hyundai', 'KND': 'Kia',
  '1N4': 'Nissan', 'JN1': 'Nissan'
};

/** VIN position 10 -> model year (2010-2030 cycle). */
const YEAR_CODE = {
  A: 2010, B: 2011, C: 2012, D: 2013, E: 2014, F: 2015, G: 2016, H: 2017,
  J: 2018, K: 2019, L: 2020, M: 2021, N: 2022, P: 2023, R: 2024, S: 2025,
  T: 2026, V: 2027, W: 2028, X: 2029, Y: 2030,
  1: 2001, 2: 2002, 3: 2003, 4: 2004, 5: 2005, 6: 2006, 7: 2007, 8: 2008, 9: 2009
};

const LUXURY_MAKES = new Set(['BMW', 'Mercedes-Benz', 'Audi', 'Tesla', 'Lexus', 'Acura']);
const TRUCK_MODELS = /f-?150|silverado|ram|tundra|sierra|tacoma|ranger/i;
const SUV_MODELS = /cr-v|rav4|explorer|tahoe|highlander|pilot|equinox|rogue|cx-5/i;

class VehicleService extends Failable {
  /**
   * @param {string} vin
   * @returns {Promise<Object>} vehicle record
   */
  async lookupByVin(vin) {
    await this.simulateLatency();
    this.maybeFail('vehicleService.lookupByVin');

    const normalized = String(vin || '').toUpperCase().trim();

    if (KNOWN_VINS[normalized]) {
      const v = KNOWN_VINS[normalized];
      return this._withHistory({
        vin: normalized,
        ...v,
        sourcedFrom: 'vin_decode:seeded'
      });
    }

    // Heuristic decode for arbitrary VINs.
    const wmi = normalized.slice(0, 3);
    const make = WMI_MAKES[wmi] || guessMakeFromChar(normalized) || 'Unknown';
    const yearChar = normalized.charAt(9);
    const year = YEAR_CODE[yearChar] || null;
    const model = 'Unknown';
    const cls = inferClass(make, model);

    return this._withHistory({
      vin: normalized || 'UNKNOWN',
      year,
      make,
      model,
      trim: null,
      class: cls,
      sourcedFrom: normalized ? 'vin_decode:heuristic' : 'vin_decode:empty'
    });
  }

  /**
   * Attach a deterministic service-history record derived from the VIN, so the
   * advisor cheat sheet has real history to reason about.
   * @private
   */
  _withHistory(vehicle) {
    const seed = hashToInt(vehicle.vin);
    const visits = 1 + (seed % 4); // 1..4 prior visits
    const baseMiles = 18_000 + (seed % 90_000);
    const history = [];
    for (let i = 0; i < visits; i += 1) {
      const milesAgo = (visits - i) * (6_000 + (seed % 4_000));
      const mileage = Math.max(3_000, baseMiles - milesAgo);
      history.push({
        date: deterministicDate(seed + i),
        mileage,
        service: SERVICE_ROTATION[(seed + i) % SERVICE_ROTATION.length]
      });
    }
    return { ...vehicle, serviceHistory: history };
  }
}

const SERVICE_ROTATION = [
  'Oil & filter change',
  'Tire rotation & inspection',
  'Brake inspection',
  'Multi-point inspection',
  'Cabin air filter',
  'Coolant service'
];

function inferClass(make, model) {
  if (LUXURY_MAKES.has(make)) return VEHICLE_CLASS.LUXURY;
  if (TRUCK_MODELS.test(model)) return VEHICLE_CLASS.TRUCK;
  if (SUV_MODELS.test(model)) return VEHICLE_CLASS.SUV;
  return VEHICLE_CLASS.MIDSIZE;
}

function guessMakeFromChar(vin) {
  const first = vin.charAt(0);
  if (first === 'J') return 'Toyota';
  if (first === 'K') return 'Hyundai';
  if (first === 'W') return 'Volkswagen';
  if (first === '1' || first === '4' || first === '5') return 'Domestic';
  return null;
}

function hashToInt(s) {
  const h = crypto.createHash('sha256').update(String(s)).digest();
  return h.readUInt32BE(0);
}

function deterministicDate(seed) {
  // Map a seed to a date within roughly the last 3 years (no Date.now nonsense
  // needed — derived purely from the seed for stability).
  const daysAgo = 30 + (seed % 1000);
  const ms = Date.parse('2026-06-24T00:00:00Z') - daysAgo * 24 * 3600 * 1000;
  return new Date(ms).toISOString().slice(0, 10);
}

module.exports = { VehicleService };
