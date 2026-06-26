'use strict';

/**
 * ingestionEngine.js — the front door of the pipeline.
 *
 * Validates the inbound payload against the contract and normalizes it into a
 * clean internal shape (trimmed strings, uppercased VIN, guaranteed arrays,
 * a receivedAt timestamp). A validation failure throws a ValidationError —
 * the orchestrator deliberately does NOT wrap this in a fallback, because bad
 * input is the one case that should fail fast and loud rather than degrade.
 */

const { validateInspectionPayload } = require('./schemas');

class ValidationError extends Error {
  constructor(message, errors) {
    super(message);
    this.name = 'ValidationError';
    this.code = 'EINVALID';
    this.permanent = true;
    this.errors = errors || [];
  }
}

class IngestionEngine {
  /**
   * @param {Object} [opts]
   * @param {import('../utils/logger').Logger} [opts.logger]
   */
  constructor(opts = {}) {
    this.logger = opts.logger || null;
  }

  /**
   * @param {Object} payload raw inspection payload
   * @returns {Object} normalized payload
   * @throws {ValidationError}
   */
  validateAndNormalize(payload) {
    const { valid, errors } = validateInspectionPayload(payload);
    if (!valid) {
      if (this.logger) this.logger.error('ingestion.validation_failed', { errors });
      throw new ValidationError(`Invalid inspection payload: ${errors.join('; ')}`, errors);
    }

    const normalized = {
      inspectionId: String(payload.inspectionId).trim(),
      shopId: String(payload.shopId).trim(),
      technicianId: payload.technicianId ? String(payload.technicianId).trim() : 'unknown',
      customerId: String(payload.customerId).trim(),
      vin: String(payload.vin).toUpperCase().trim(),
      odometerMiles: Number.isFinite(payload.odometerMiles) ? Math.round(payload.odometerMiles) : 0,
      technicianNotes: typeof payload.technicianNotes === 'string'
        ? payload.technicianNotes.trim()
        : '',
      digitalItems: Array.isArray(payload.digitalItems)
        ? payload.digitalItems.map((it) => ({
            component: String(it.component).trim(),
            status: it.status,
            note: it.note ? String(it.note).trim() : ''
          }))
        : [],
      photoUrls: Array.isArray(payload.photoUrls) ? payload.photoUrls.filter(Boolean) : [],
      receivedAt: payload.receivedAt || new Date().toISOString()
    };

    if (this.logger) {
      this.logger.debug('ingestion.normalized', {
        inspectionId: normalized.inspectionId,
        vin: normalized.vin,
        noteChars: normalized.technicianNotes.length,
        digitalItems: normalized.digitalItems.length
      });
    }

    return normalized;
  }
}

module.exports = { IngestionEngine, ValidationError };
