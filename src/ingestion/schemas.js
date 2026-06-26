'use strict';

/**
 * schemas.js — inbound payload contract + a dependency-free validator.
 *
 * We hand-roll validation (instead of pulling in ajv) to keep the project
 * zero-dependency. The JSON-Schema object is still exported for documentation
 * and could be fed to ajv in production unchanged.
 */

/** JSON-Schema describing a valid inspection payload (for docs / future ajv). */
const INSPECTION_PAYLOAD_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'InspectionPayload',
  type: 'object',
  required: ['inspectionId', 'shopId', 'customerId', 'vin'],
  properties: {
    inspectionId: { type: 'string', minLength: 1 },
    shopId: { type: 'string', minLength: 1 },
    technicianId: { type: 'string' },
    customerId: { type: 'string', minLength: 1 },
    vin: { type: 'string', minLength: 5, maxLength: 17 },
    odometerMiles: { type: 'number', minimum: 0, maximum: 1_000_000 },
    technicianNotes: { type: 'string' },
    digitalItems: {
      type: 'array',
      items: {
        type: 'object',
        required: ['component', 'status'],
        properties: {
          component: { type: 'string' },
          status: { enum: ['pass', 'attention', 'fail'] },
          note: { type: 'string' }
        }
      }
    },
    photoUrls: { type: 'array', items: { type: 'string' } },
    receivedAt: { type: 'string' }
  },
  // Either free-text notes OR structured digital items must be present.
  anyOf: [
    { required: ['technicianNotes'] },
    { required: ['digitalItems'] }
  ]
};

/**
 * Validate a payload against the contract.
 * @param {any} payload
 * @returns {{valid: boolean, errors: Array<string>}}
 */
function validateInspectionPayload(payload) {
  const errors = [];

  if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, errors: ['payload must be a non-null object'] };
  }

  requireString(payload, 'inspectionId', errors);
  requireString(payload, 'shopId', errors);
  requireString(payload, 'customerId', errors);
  requireString(payload, 'vin', errors, { minLength: 5, maxLength: 17 });

  if (payload.odometerMiles != null) {
    if (typeof payload.odometerMiles !== 'number' || !Number.isFinite(payload.odometerMiles)) {
      errors.push('odometerMiles must be a finite number');
    } else if (payload.odometerMiles < 0 || payload.odometerMiles > 1_000_000) {
      errors.push('odometerMiles out of range (0..1,000,000)');
    }
  }

  const hasNotes = typeof payload.technicianNotes === 'string' && payload.technicianNotes.trim().length > 0;
  const hasDigital = Array.isArray(payload.digitalItems) && payload.digitalItems.length > 0;
  if (!hasNotes && !hasDigital) {
    errors.push('payload must include non-empty technicianNotes or a non-empty digitalItems array');
  }

  if (payload.digitalItems != null) {
    if (!Array.isArray(payload.digitalItems)) {
      errors.push('digitalItems must be an array');
    } else {
      payload.digitalItems.forEach((item, i) => {
        if (item == null || typeof item !== 'object') {
          errors.push(`digitalItems[${i}] must be an object`);
          return;
        }
        if (typeof item.component !== 'string' || !item.component.trim()) {
          errors.push(`digitalItems[${i}].component is required`);
        }
        if (!['pass', 'attention', 'fail'].includes(item.status)) {
          errors.push(`digitalItems[${i}].status must be pass|attention|fail`);
        }
      });
    }
  }

  if (payload.photoUrls != null && !Array.isArray(payload.photoUrls)) {
    errors.push('photoUrls must be an array of strings');
  }

  return { valid: errors.length === 0, errors };
}

function requireString(obj, key, errors, opts = {}) {
  const v = obj[key];
  if (typeof v !== 'string' || v.trim().length === 0) {
    errors.push(`${key} is required and must be a non-empty string`);
    return;
  }
  if (opts.minLength && v.trim().length < opts.minLength) {
    errors.push(`${key} must be at least ${opts.minLength} characters`);
  }
  if (opts.maxLength && v.trim().length > opts.maxLength) {
    errors.push(`${key} must be at most ${opts.maxLength} characters`);
  }
}

module.exports = { INSPECTION_PAYLOAD_SCHEMA, validateInspectionPayload };
