'use strict';

/**
 * ShopFlow-Orchestrator :: Primary Pipeline Controller
 *
 * Owns the end-to-end lifecycle of an inspection job:
 *   raw technician text  -->  validated input
 *                        -->  priced repair order
 *                        -->  customer-facing notification
 *                        -->  advisor cheat sheet
 *                        -->  finalized dispatch payload
 *
 * Resilience contract: NO single dependency failure may abort the pipeline.
 * Every external call is wrapped in a circuit breaker + retry policy + a
 * deterministic fallback path. When a fallback is used, the job is flagged
 * for human review but the customer/advisor still receive a payload.
 */

const EventEmitter = require('events');
const crypto = require('crypto');
const { setTimeout: sleep } = require('timers/promises');

// ---------------------------------------------------------------------------
// Subsystem imports
// ---------------------------------------------------------------------------
const { IngestionEngine } = require('./ingestion/ingestionEngine');
const { TechnicianNoteParser } = require('./ingestion/technicianNoteParser');
const { RuleBasedParser } = require('./ingestion/ruleBasedParser');

const { PartsUnderwriter } = require('./underwriting/partsUnderwriter');
const { VendorAPI } = require('./underwriting/vendorAPI');
const { MarginCalculator } = require('./underwriting/marginCalculator');
const { LaborTimeGuide } = require('./underwriting/laborTimeGuide');
const { TIER_CONFIG } = require('./underwriting/tierConfig');

const { CustomerTranslator } = require('./translation/customerTranslator');
const { AdvisorCheatSheetGenerator } = require('./translation/advisorCheatSheet');

const { CircuitBreaker } = require('./resilience/circuitBreaker');
const { EmergencyPricingMatrix } = require('./resilience/emergencyPricingMatrix');
const { HumanReviewQueue } = require('./resilience/humanReviewQueue');
const { ErrorClassifier } = require('./resilience/errorClassifier');

const { VehicleService } = require('./data/vehicleService');
const { CustomerProfileService } = require('./data/customerProfileService');
const { InventoryCache } = require('./data/inventoryCache');

const { Logger } = require('./utils/logger');
const { MetricsCollector } = require('./utils/metrics');
const { newJobId, newCorrelationId } = require('./utils/ids');
const Money = require('./utils/money');

// ---------------------------------------------------------------------------
// Enums & constants (kept local for self-containment; the canonical copy
// lives in /utils/constants.js and is re-exported below).
// ---------------------------------------------------------------------------
const PIPELINE_STAGES = Object.freeze({
  INITIALIZED:           'initialized',
  INGESTION:             'ingestion',
  UNDERWRITING:          'underwriting',
  CUSTOMER_TRANSLATION:  'customer_translation',
  ADVISOR_CHEAT_SHEET:   'advisor_cheat_sheet',
  FINALIZE:              'finalize',
  COMPLETED:             'completed',
  TERMINAL_FAILURE:      'terminal_failure'
});

const REPAIR_SEVERITY = Object.freeze({
  CRITICAL_SAFETY: 'critical_safety',  // Pull-the-keys-now level
  RECOMMENDED:     'recommended',      // Will fail soon; quote now
  ADVISORY:        'advisory'          // Monitor; quote optional
});

const FALLBACK_REASONS = Object.freeze({
  VENDOR_API_UNAVAILABLE:        'vendor_api_unavailable',
  VENDOR_API_TIMEOUT:            'vendor_api_timeout',
  LLM_PARSER_FAILURE:            'llm_parser_failure',
  LLM_TRANSLATOR_FAILURE:        'llm_translator_failure',
  LLM_ADVISOR_FAILURE:           'llm_advisor_failure',
  EMERGENCY_PRICING_INVOKED:     'emergency_pricing_invoked',
  CUSTOMER_PROFILE_UNAVAILABLE:  'customer_profile_unavailable',
  VEHICLE_SERVICE_UNAVAILABLE:   'vehicle_service_unavailable',
  CIRCUIT_OPEN:                  'circuit_open'
});

const DEFAULT_CONFIG = Object.freeze({
  maxRetries:                       3,
  retryBaseDelayMs:                 250,
  retryMaxDelayMs:                  4000,
  retryJitterRatio:                 0.3,
  circuitBreakerThreshold:          5,
  circuitBreakerCooldownMs:         60_000,
  pipelineTimeoutMs:                30_000,
  perStageTimeoutMs:                12_000,
  emergencyPricingMarkupMultiplier: 1.85,
  enableMetrics:                    true,
  shopTier:                         'STANDARD',
  smsMaxChars:                      480,         // ~3 segments, safely under MMS
  approvalLinkBaseUrl:              'https://approve.shopflow.app/r/',
  flagForReviewThresholdUsd:        1500
});

// ===========================================================================
// ShopFlowOrchestrator
// ===========================================================================
class ShopFlowOrchestrator extends EventEmitter {
  /**
   * @param {Object} [config]
   */
  constructor(config = {}) {
    super();

    this.config = Object.freeze({ ...DEFAULT_CONFIG, ...config });

    this.logger  = config.logger  || new Logger({ service: 'orchestrator' });
    this.metrics = config.metrics || new MetricsCollector({ enabled: this.config.enableMetrics });

    // --- Ingestion subsystems ---
    this.ingestionEngine = config.ingestionEngine
      || new IngestionEngine({ logger: this.logger });
    this.llmParser = config.llmParser
      || new TechnicianNoteParser({ logger: this.logger });
    this.ruleBasedParser = config.ruleBasedParser
      || new RuleBasedParser({ logger: this.logger });

    // --- Underwriting subsystems ---
    this.vendorAPI = config.vendorAPI
      || new VendorAPI({ logger: this.logger });
    this.inventoryCache = config.inventoryCache
      || new InventoryCache({ logger: this.logger });
    this.partsUnderwriter = config.partsUnderwriter
      || new PartsUnderwriter({
           vendorAPI: this.vendorAPI,
           inventoryCache: this.inventoryCache,
           logger: this.logger
         });
    this.laborTimeGuide = config.laborTimeGuide
      || new LaborTimeGuide({ logger: this.logger });
    this.marginCalculator = config.marginCalculator
      || new MarginCalculator({
           tierConfig: TIER_CONFIG[this.config.shopTier] || TIER_CONFIG.STANDARD,
           logger: this.logger
         });

    // --- Translation subsystems ---
    this.customerTranslator = config.customerTranslator
      || new CustomerTranslator({ logger: this.logger });
    this.advisorCheatSheetGen = config.advisorCheatSheetGen
      || new AdvisorCheatSheetGenerator({ logger: this.logger });

    // --- Resilience subsystems ---
    this.emergencyPricing = config.emergencyPricing
      || new EmergencyPricingMatrix();
    this.humanReviewQueue = config.humanReviewQueue
      || new HumanReviewQueue({ logger: this.logger });
    this.errorClassifier = config.errorClassifier
      || new ErrorClassifier();

    // --- Data subsystems ---
    this.vehicleService = config.vehicleService
      || new VehicleService({ logger: this.logger });
    this.customerProfileService = config.customerProfileService
      || new CustomerProfileService({ logger: this.logger });

    // --- Circuit breakers (one per fragile dependency) ---
    this.circuitBreakers = {
      vendorAPI:        this._buildBreaker('vendorAPI'),
      llmParser:        this._buildBreaker('llmParser'),
      llmTranslator:    this._buildBreaker('llmTranslator'),
      llmAdvisor:       this._buildBreaker('llmAdvisor'),
      vehicleService:   this._buildBreaker('vehicleService'),
      customerProfile:  this._buildBreaker('customerProfile')
    };

    this._activeJobs = new Map();
    this._shuttingDown = false;
  }

  // -------------------------------------------------------------------------
  // PUBLIC API
  // -------------------------------------------------------------------------

  /**
   * Run a single inspection through the full pipeline.
   *
   * Never throws under normal operation — every dependency failure is caught,
   * fallback-handled, and surfaced via `degradedMode` / `fallbacksTriggered`
   * on the returned payload. Only invalid input or a fatally broken
   * orchestrator itself causes a thrown error.
   *
   * @param {InspectionPayload} inspectionPayload
   * @returns {Promise<FinalPayload>}
   */
  async processInspection(inspectionPayload) {
    if (this._shuttingDown) {
      throw new Error('Orchestrator is shutting down; rejecting new jobs.');
    }

    const jobId          = newJobId();
    const correlationId  = inspectionPayload?.correlationId || newCorrelationId();
    const startedAtMs    = Number(process.hrtime.bigint() / 1_000_000n);
    const startedAtIso   = new Date().toISOString();

    /** @type {JobContext} */
    const ctx = {
      jobId,
      correlationId,
      startedAtIso,
      startedAtMs,
      stage: PIPELINE_STAGES.INITIALIZED,
      payload: inspectionPayload,
      fallbacksTriggered: [],
      warnings: [],
      degradedMode: false,
      humanReviewRequired: false,
      shopTier: this.config.shopTier,
      // Cross-stage state:
      validatedInput: null,
      pricedRepairOrder: null,
      customerNotification: null,
      advisorBrief: null
    };

    this._activeJobs.set(jobId, ctx);
    this.metrics.increment('orchestrator.jobs.started');
    this.emit('job:started', { jobId, correlationId, receivedAt: inspectionPayload?.receivedAt });

    const log = this.logger.child({ jobId, correlationId });
    const pipelineTimer = this._installPipelineTimeout(ctx, log);

    try {
      // ---- Stage 1: Ingestion ------------------------------------------------
      ctx.validatedInput = await this._runStage(
        ctx, PIPELINE_STAGES.INGESTION, log,
        () => this._stageIngestion(ctx, log)
      );

      // ---- Stage 2: Parts & Margin Underwriting -----------------------------
      ctx.pricedRepairOrder = await this._runStage(
        ctx, PIPELINE_STAGES.UNDERWRITING, log,
        () => this._stageUnderwriting(ctx, log)
      );

      // ---- Stage 3: Customer Translation Layer ------------------------------
      ctx.customerNotification = await this._runStage(
        ctx, PIPELINE_STAGES.CUSTOMER_TRANSLATION, log,
        () => this._stageCustomerTranslation(ctx, log)
      );

      // ---- Stage 4: Advisor Cheat Sheet -------------------------------------
      ctx.advisorBrief = await this._runStage(
        ctx, PIPELINE_STAGES.ADVISOR_CHEAT_SHEET, log,
        () => this._stageAdvisorCheatSheet(ctx, log)
      );

      // ---- Stage 5: Finalize -------------------------------------------------
      const finalPayload = await this._runStage(
        ctx, PIPELINE_STAGES.FINALIZE, log,
        () => this._stageFinalize(ctx, log)
      );

      ctx.stage = PIPELINE_STAGES.COMPLETED;
      this.metrics.increment('orchestrator.jobs.succeeded');
      this.metrics.observe('orchestrator.jobs.duration_ms', finalPayload.durationMs);

      if (ctx.degradedMode) {
        this.metrics.increment('orchestrator.jobs.degraded');
      }

      this.emit('job:completed', { jobId, correlationId, payload: finalPayload });
      log.info('pipeline.completed', {
        durationMs: finalPayload.durationMs,
        degradedMode: ctx.degradedMode,
        fallbacks: ctx.fallbacksTriggered
      });

      return finalPayload;
    } catch (terminalError) {
      ctx.stage = PIPELINE_STAGES.TERMINAL_FAILURE;
      this.metrics.increment('orchestrator.jobs.failed');
      log.error('pipeline.terminal_failure', {
        stage: ctx.stage,
        error: this._serializeError(terminalError)
      });

      // Even on terminal failure, we surface the in-flight context for forensics.
      await this.humanReviewQueue.enqueue({
        jobId, correlationId,
        reason: 'terminal_pipeline_failure',
        stage: ctx.stage,
        error: this._serializeError(terminalError),
        snapshot: this._snapshotContext(ctx)
      });

      this.emit('job:failed', {
        jobId, correlationId,
        error: this._serializeError(terminalError),
        context: this._snapshotContext(ctx)
      });

      throw terminalError;
    } finally {
      clearTimeout(pipelineTimer);
      this._activeJobs.delete(jobId);
    }
  }

  /**
   * Inspect the live state of an in-flight job.
   * @param {string} jobId
   * @returns {Object|null}
   */
  getJobStatus(jobId) {
    const ctx = this._activeJobs.get(jobId);
    if (!ctx) return null;
    return this._snapshotContext(ctx);
  }

  /**
   * Stop accepting new jobs and wait for in-flight work to finish.
   * @param {Object} [opts]
   * @param {number} [opts.gracePeriodMs=15000]
   * @returns {Promise<void>}
   */
  async shutdown({ gracePeriodMs = 15_000 } = {}) {
    this._shuttingDown = true;
    this.emit('shutdown:initiated');
    this.logger.info('orchestrator.shutdown.initiated', {
      inFlight: this._activeJobs.size,
      gracePeriodMs
    });

    const deadline = Date.now() + gracePeriodMs;
    while (this._activeJobs.size > 0 && Date.now() < deadline) {
      await sleep(200);
    }

    if (this._activeJobs.size > 0) {
      this.logger.warn('orchestrator.shutdown.forced', {
        abandoned: this._activeJobs.size
      });
    }

    Object.values(this.circuitBreakers).forEach(cb => cb.dispose?.());
    this.emit('shutdown:complete');
  }

  // -------------------------------------------------------------------------
  // STAGE 1 — INGESTION
  // -------------------------------------------------------------------------
  async _stageIngestion(ctx, log) {
    log.debug('stage.ingestion.begin');

    // 1a. Schema-validate the payload (pure logic — no fallbacks, just throws).
    const normalized = this.ingestionEngine.validateAndNormalize(ctx.payload);

    // 1b. Enrich with vehicle metadata (VIN -> year/make/model + service history).
    let vehicle;
    try {
      vehicle = await this._executeWithResilience({
        ctx, log,
        operation: 'vehicleService.lookup',
        breaker: this.circuitBreakers.vehicleService,
        attempt: () => this.vehicleService.lookupByVin(normalized.vin),
        fallback: () => this._fallbackVehicleMetadata(normalized),
        fallbackReason: FALLBACK_REASONS.VEHICLE_SERVICE_UNAVAILABLE
      });
    } catch (e) {
      // _executeWithResilience should never throw because we provide a fallback;
      // a throw here means the fallback itself blew up. Use the rawest fallback.
      log.warn('vehicle.fallback.fallback_failed', { error: this._serializeError(e) });
      vehicle = this._minimalVehicleMetadata(normalized);
      this._registerFallback(ctx, FALLBACK_REASONS.VEHICLE_SERVICE_UNAVAILABLE);
    }

    // 1c. Enrich with customer profile (loyalty / LTV / sentiment).
    let customerProfile;
    try {
      customerProfile = await this._executeWithResilience({
        ctx, log,
        operation: 'customerProfile.lookup',
        breaker: this.circuitBreakers.customerProfile,
        attempt: () => this.customerProfileService.getProfile(normalized.customerId),
        fallback: () => this._fallbackCustomerProfile(normalized),
        fallbackReason: FALLBACK_REASONS.CUSTOMER_PROFILE_UNAVAILABLE
      });
    } catch (e) {
      log.warn('customer.fallback.fallback_failed', { error: this._serializeError(e) });
      customerProfile = this._minimalCustomerProfile(normalized);
      this._registerFallback(ctx, FALLBACK_REASONS.CUSTOMER_PROFILE_UNAVAILABLE);
    }

    // 1d. Parse the technician's raw notes into structured repairs.
    //     Primary: LLM. Fallback: deterministic rule-based parser.
    const parsedRepairs = await this._executeWithResilience({
      ctx, log,
      operation: 'llmParser.parse',
      breaker: this.circuitBreakers.llmParser,
      attempt: () => this.llmParser.parse({
        notes: normalized.technicianNotes,
        digitalItems: normalized.digitalItems,
        vehicle
      }),
      fallback: () => this._fallbackTechnicianParse(normalized),
      fallbackReason: FALLBACK_REASONS.LLM_PARSER_FAILURE
    });

    // 1e. Reconcile parsed repairs with the optional structured digital
    //     inspection items so we don't double-count or miss anything.
    const repairs = this._reconcileRepairs(parsedRepairs, normalized.digitalItems);

    // 1f. Stamp estimated labor hours from the standard time guide.
    const enrichedRepairs = repairs.map(r => ({
      ...r,
      estLaborHours: r.estLaborHours
        || this.laborTimeGuide.lookup(vehicle, r.component, r.side)
    }));

    log.info('stage.ingestion.done', {
      repairsExtracted: enrichedRepairs.length,
      parserFallback: enrichedRepairs.some(r => r.parserFallbackUsed)
    });

    return {
      normalized,
      vehicle,
      customerProfile,
      repairs: enrichedRepairs
    };
  }

  // -------------------------------------------------------------------------
  // STAGE 2 — PARTS & MARGIN UNDERWRITING
  // -------------------------------------------------------------------------
  async _stageUnderwriting(ctx, log) {
    log.debug('stage.underwriting.begin');

    const { repairs, vehicle, customerProfile } = ctx.validatedInput;
    const laborRate = this.marginCalculator.resolveLaborRate({
      shopTier: ctx.shopTier,
      vehicleClass: vehicle.class,
      customerTier: customerProfile.tier
    });

    /** @type {Array<PricedRepairItem>} */
    const pricedItems = [];

    for (const repair of repairs) {
      const itemLog = log.child({ repairId: repair.repairId });
      const appliedFallbacks = [];

      // 2a. Source parts (vendor API → cached snapshot → emergency matrix).
      let sourcedParts;
      try {
        sourcedParts = await this._executeWithResilience({
          ctx, log: itemLog,
          operation: 'partsUnderwriter.source',
          breaker: this.circuitBreakers.vendorAPI,
          attempt: () => this.partsUnderwriter.sourceForRepair(repair, vehicle),
          fallback: async () => {
            // Primary fallback: inventory cache (recent vendor snapshot).
            const cached = await this.inventoryCache.lookupForRepair(repair, vehicle);
            if (cached && cached.length > 0) {
              return cached.map(p => ({ ...p, fromEmergencyMatrix: false }));
            }
            // Secondary fallback: hard-coded emergency pricing matrix.
            appliedFallbacks.push(FALLBACK_REASONS.EMERGENCY_PRICING_INVOKED);
            this._registerFallback(ctx, FALLBACK_REASONS.EMERGENCY_PRICING_INVOKED);
            return this._resolveEmergencyParts(repair, vehicle);
          },
          fallbackReason: FALLBACK_REASONS.VENDOR_API_UNAVAILABLE
        });
      } catch (e) {
        // Final safety net: emergency pricing matrix directly.
        itemLog.error('parts.fallback.fallback_failed', {
          error: this._serializeError(e)
        });
        sourcedParts = this._resolveEmergencyParts(repair, vehicle);
        appliedFallbacks.push(FALLBACK_REASONS.EMERGENCY_PRICING_INVOKED);
        this._registerFallback(ctx, FALLBACK_REASONS.EMERGENCY_PRICING_INVOKED);
      }

      const partsCost = sourcedParts.reduce(
        (sum, p) => Money.add(sum, Money.multiply(p.unitCostUsd, p.quantity)),
        0
      );

      // 2b. Compute labor cost.
      const laborHours = Math.max(0.1, Number(repair.estLaborHours) || 0.5);
      const laborCost  = Money.multiply(laborHours, laborRate);

      // 2c. Pick the margin tier (severity + customer tier + parts cost).
      const marginPlan = this.marginCalculator.selectMarginPlan({
        repairCategory: repair.category,
        severity: repair.severity,
        customerTier: customerProfile.tier,
        partsCostUsd: partsCost,
        laborCostUsd: laborCost,
        emergencyPricingUsed: appliedFallbacks.includes(
          FALLBACK_REASONS.EMERGENCY_PRICING_INVOKED
        )
      });

      // 2d. Compute retail.
      const subtotal = Money.add(partsCost, laborCost);
      const retail   = Money.round(
        Money.multiply(subtotal, 1 + (marginPlan.marginPercent / 100)),
        2
      );

      pricedItems.push({
        repair,
        parts: sourcedParts,
        partsCostUsd: Money.round(partsCost, 2),
        laborHours,
        laborRateUsd: laborRate,
        laborCostUsd: Money.round(laborCost, 2),
        marginTier: marginPlan.tier,
        marginPercent: marginPlan.marginPercent,
        retailPriceUsd: retail,
        appliedFallbacks
      });
    }

    // 2e. Flag for human review if total exceeds threshold AND we used
    //     ANY fallback — emergency pricing on a big-ticket job needs a human.
    const subtotalUsd = pricedItems.reduce(
      (acc, item) => Money.add(acc, item.retailPriceUsd), 0
    );
    if (
      subtotalUsd >= this.config.flagForReviewThresholdUsd &&
      ctx.fallbacksTriggered.length > 0
    ) {
      ctx.humanReviewRequired = true;
      await this.humanReviewQueue.enqueue({
        jobId: ctx.jobId,
        correlationId: ctx.correlationId,
        reason: 'high_value_with_fallback',
        subtotalUsd,
        fallbacks: ctx.fallbacksTriggered.slice()
      });
    }

    log.info('stage.underwriting.done', {
      items: pricedItems.length,
      subtotalUsd: Money.round(subtotalUsd, 2),
      fallbacks: pricedItems.flatMap(i => i.appliedFallbacks)
    });

    return pricedItems;
  }

  // -------------------------------------------------------------------------
  // STAGE 3 — CUSTOMER TRANSLATION LAYER
  // -------------------------------------------------------------------------
  async _stageCustomerTranslation(ctx, log) {
    log.debug('stage.customer_translation.begin');

    const pricedItems = ctx.pricedRepairOrder;
    const { vehicle, customerProfile } = ctx.validatedInput;

    /** @type {Array<CustomerLineItem>} */
    const translated = [];

    for (const priced of pricedItems) {
      let lineItem;
      try {
        lineItem = await this._executeWithResilience({
          ctx, log,
          operation: 'customerTranslator.translate',
          breaker: this.circuitBreakers.llmTranslator,
          attempt: async () => {
            const t = await this.customerTranslator.translateRepair({
              repair: priced.repair,
              priceUsd: priced.retailPriceUsd,
              vehicle,
              customerProfile
            });
            return {
              repairId: priced.repair.repairId,
              plainTitle: t.plainTitle,
              plainExplanation: t.plainExplanation,
              safetyExplanation: t.safetyExplanation,
              priceUsd: priced.retailPriceUsd,
              translationFallbackUsed: false
            };
          },
          fallback: () => this._fallbackCustomerLineItem(priced),
          fallbackReason: FALLBACK_REASONS.LLM_TRANSLATOR_FAILURE
        });
      } catch (e) {
        log.error('translation.fallback.fallback_failed', {
          repairId: priced.repair.repairId,
          error: this._serializeError(e)
        });
        lineItem = this._fallbackCustomerLineItem(priced);
        this._registerFallback(ctx, FALLBACK_REASONS.LLM_TRANSLATOR_FAILURE);
      }
      translated.push(lineItem);
    }

    // Bucket by severity.
    const urgent      = [];
    const recommended = [];
    const advisory    = [];
    for (let i = 0; i < pricedItems.length; i += 1) {
      const severity = pricedItems[i].repair.severity;
      const line     = translated[i];
      if (severity === REPAIR_SEVERITY.CRITICAL_SAFETY)      urgent.push(line);
      else if (severity === REPAIR_SEVERITY.RECOMMENDED)     recommended.push(line);
      else                                                   advisory.push(line);
    }

    const totalUrgentUsd = Money.round(
      urgent.reduce((s, l) => Money.add(s, l.priceUsd), 0), 2
    );
    const totalAllUsd = Money.round(
      [...urgent, ...recommended, ...advisory]
        .reduce((s, l) => Money.add(s, l.priceUsd), 0),
      2
    );

    const vehicleSummary =
      `${vehicle.year || ''} ${vehicle.make || ''} ${vehicle.model || ''}`.trim()
      || 'your vehicle';

    const approvalUrl =
      `${this.config.approvalLinkBaseUrl}${this._signApprovalToken(ctx.jobId, ctx.payload.customerId)}`;

    const headline = this._buildCustomerHeadline({
      urgentCount: urgent.length,
      recommendedCount: recommended.length,
      vehicleSummary,
      degradedMode: ctx.degradedMode
    });

    const smsBody = this._buildSmsBody({
      headline,
      vehicleSummary,
      urgent,
      recommended,
      totalUrgentUsd,
      approvalUrl,
      maxChars: this.config.smsMaxChars
    });

    const webMessageHtml = this._buildWebMessageHtml({
      headline, vehicleSummary, urgent, recommended, advisory,
      totalUrgentUsd, totalAllUsd, approvalUrl,
      degradedMode: ctx.degradedMode
    });

    log.info('stage.customer_translation.done', {
      urgent: urgent.length,
      recommended: recommended.length,
      advisory: advisory.length,
      smsLength: smsBody.length
    });

    return {
      jobId: ctx.jobId,
      customerId: ctx.payload.customerId,
      vehicleSummary,
      headline,
      urgent, recommended, advisory,
      totalUrgentUsd, totalAllUsd,
      approvalUrl,
      smsBody,
      webMessageHtml,
      degradedMode: ctx.degradedMode
    };
  }

  // -------------------------------------------------------------------------
  // STAGE 4 — ADVISOR CHEAT SHEET
  // -------------------------------------------------------------------------
  async _stageAdvisorCheatSheet(ctx, log) {
    log.debug('stage.advisor_cheat_sheet.begin');

    const { vehicle, customerProfile, normalized } = ctx.validatedInput;
    const pricedItems = ctx.pricedRepairOrder;

    let brief;
    try {
      brief = await this._executeWithResilience({
        ctx, log,
        operation: 'advisorCheatSheet.generate',
        breaker: this.circuitBreakers.llmAdvisor,
        attempt: async () => {
          const result = await this.advisorCheatSheetGen.generate({
            vehicle,
            customerProfile,
            odometerMiles: normalized.odometerMiles,
            pricedItems,
            degradedMode: ctx.degradedMode,
            fallbacksTriggered: ctx.fallbacksTriggered.slice()
          });
          return { ...result, fallbackUsed: false };
        },
        fallback: () => this._fallbackAdvisorBrief(ctx, pricedItems),
        fallbackReason: FALLBACK_REASONS.LLM_ADVISOR_FAILURE
      });
    } catch (e) {
      log.error('advisor.fallback.fallback_failed', {
        error: this._serializeError(e)
      });
      brief = this._fallbackAdvisorBrief(ctx, pricedItems);
      this._registerFallback(ctx, FALLBACK_REASONS.LLM_ADVISOR_FAILURE);
    }

    // Hard escalation rules — appended regardless of LLM output, because these
    // are policy, not generation. Better to be redundant than to omit them.
    const policyEscalations = this._policyEscalationCriteria({
      ctx, customerProfile, pricedItems
    });
    brief.escalationCriteria = Array.from(new Set([
      ...(brief.escalationCriteria || []),
      ...policyEscalations
    ]));

    brief.jobId = ctx.jobId;
    brief.customerSnapshot = this._formatCustomerSnapshot(customerProfile);

    log.info('stage.advisor_cheat_sheet.done', {
      talkingPoints: brief.talkingPoints.length,
      objections: brief.objectionResponses.length,
      escalations: brief.escalationCriteria.length,
      fallback: brief.fallbackUsed
    });

    return brief;
  }

  // -------------------------------------------------------------------------
  // STAGE 5 — FINALIZE
  // -------------------------------------------------------------------------
  async _stageFinalize(ctx, log) {
    log.debug('stage.finalize.begin');

    const completedAtMs = Number(process.hrtime.bigint() / 1_000_000n);
    const subtotalUsd = Money.round(
      ctx.pricedRepairOrder.reduce(
        (acc, item) => Money.add(acc, item.retailPriceUsd), 0
      ), 2
    );

    // Tax is estimated, not authoritative — POS system computes final tax.
    const taxRate = this._estimateTaxRate(ctx.validatedInput);
    const taxEstimateUsd = Money.round(Money.multiply(subtotalUsd, taxRate), 2);
    const grandTotalUsd  = Money.round(Money.add(subtotalUsd, taxEstimateUsd), 2);

    /** @type {FinalPayload} */
    const payload = {
      jobId: ctx.jobId,
      correlationId: ctx.correlationId,
      stage: PIPELINE_STAGES.COMPLETED,
      startedAt: ctx.startedAtIso,
      completedAt: new Date().toISOString(),
      durationMs: Math.max(0, completedAtMs - ctx.startedAtMs),
      degradedMode: ctx.degradedMode,
      humanReviewRequired: ctx.humanReviewRequired,
      fallbacksTriggered: Array.from(new Set(ctx.fallbacksTriggered)),
      warnings: ctx.warnings.slice(),
      repairOrder: ctx.pricedRepairOrder,
      subtotalUsd,
      taxEstimateUsd,
      grandTotalUsd,
      customerNotification: ctx.customerNotification,
      advisorBrief: ctx.advisorBrief
    };

    if (ctx.humanReviewRequired || ctx.degradedMode) {
      await this.humanReviewQueue.enqueue({
        jobId: ctx.jobId,
        correlationId: ctx.correlationId,
        reason: ctx.humanReviewRequired
          ? 'high_value_with_fallback'
          : 'degraded_mode_completed',
        finalPayloadSnapshot: this._snapshotFinalPayload(payload),
        fallbacks: payload.fallbacksTriggered
      });
    }

    log.debug('stage.finalize.done', {
      subtotalUsd, taxEstimateUsd, grandTotalUsd
    });
    return payload;
  }

  // -------------------------------------------------------------------------
  // RESILIENCE PRIMITIVES
  // -------------------------------------------------------------------------

  /**
   * Run a single stage with timeout + structured error context.
   * @private
   */
  async _runStage(ctx, stageName, log, fn) {
    ctx.stage = stageName;
    this._emitStageTransition(ctx, stageName);
    this.metrics.increment(`orchestrator.stage.${stageName}.entered`);

    const stageStart = Number(process.hrtime.bigint() / 1_000_000n);

    try {
      const result = await this._withTimeout(
        fn(),
        this.config.perStageTimeoutMs,
        `stage:${stageName}`
      );
      const elapsed = Number(process.hrtime.bigint() / 1_000_000n) - stageStart;
      this.metrics.observe(`orchestrator.stage.${stageName}.duration_ms`, elapsed);
      return result;
    } catch (err) {
      this.metrics.increment(`orchestrator.stage.${stageName}.failed`);
      log.error('stage.failure', {
        stage: stageName,
        error: this._serializeError(err)
      });
      throw err;
    }
  }

  /**
   * The autonomous self-correcting error loop. Wraps an external dependency
   * call with circuit-breaking, retry/backoff, classification, and a
   * deterministic fallback path. Guarantees a result OR a thrown error from
   * the fallback (which the caller is expected to catch).
   *
   * @private
   */
  async _executeWithResilience({
    ctx, log, operation, breaker, attempt, fallback, fallbackReason
  }) {
    // Short-circuit if the breaker is open.
    if (breaker.isOpen()) {
      log.warn('resilience.circuit_open', { operation });
      this._registerFallback(ctx, FALLBACK_REASONS.CIRCUIT_OPEN);
      this.metrics.increment(`orchestrator.${operation}.circuit_open`);
      return fallback();
    }

    let lastError;
    for (let attemptN = 1; attemptN <= this.config.maxRetries; attemptN += 1) {
      try {
        const result = await this._withTimeout(
          attempt(),
          this.config.perStageTimeoutMs,
          `op:${operation}:attempt_${attemptN}`
        );
        breaker.recordSuccess();
        this.metrics.increment(`orchestrator.${operation}.success`);
        return result;
      } catch (err) {
        lastError = err;
        const classification = this.errorClassifier.classify(err);
        log.warn('resilience.attempt_failed', {
          operation, attemptN,
          classification,
          error: this._serializeError(err)
        });
        breaker.recordFailure(err);
        this.metrics.increment(`orchestrator.${operation}.failure`);

        // Permanent / business errors are non-retryable.
        if (classification === 'permanent' || classification === 'business') {
          break;
        }
        // Don't sleep after the final attempt.
        if (attemptN < this.config.maxRetries) {
          const delay = this._backoffDelay(attemptN);
          log.debug('resilience.retry_scheduled', { operation, delay, attemptN });
          await sleep(delay);
        }
      }
    }

    // All retries exhausted → fallback.
    log.error('resilience.fallback_invoked', {
      operation,
      reason: fallbackReason,
      lastError: this._serializeError(lastError)
    });
    this._registerFallback(ctx, fallbackReason);
    this.metrics.increment(`orchestrator.${operation}.fallback`);
    return fallback();
  }

  /** @private */
  _backoffDelay(attemptN) {
    const exp = this.config.retryBaseDelayMs * (2 ** (attemptN - 1));
    const capped = Math.min(exp, this.config.retryMaxDelayMs);
    const jitter = capped * this.config.retryJitterRatio;
    const lo = capped - jitter;
    const hi = capped + jitter;
    return Math.floor(lo + (crypto.randomInt(0, 1_000_000) / 1_000_000) * (hi - lo));
  }

  /** @private */
  _withTimeout(promise, ms, label) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const err = new Error(`Timeout after ${ms}ms: ${label}`);
        err.code = 'ETIMEDOUT';
        err.transient = true;
        reject(err);
      }, ms);
      Promise.resolve(promise).then(
        v => { clearTimeout(timer); resolve(v); },
        e => { clearTimeout(timer); reject(e); }
      );
    });
  }

  /** @private */
  _installPipelineTimeout(ctx, log) {
    return setTimeout(() => {
      log.error('pipeline.timeout', {
        jobId: ctx.jobId,
        stage: ctx.stage,
        timeoutMs: this.config.pipelineTimeoutMs
      });
      this.emit('job:timeout', { jobId: ctx.jobId, stage: ctx.stage });
    }, this.config.pipelineTimeoutMs);
  }

  /** @private */
  _registerFallback(ctx, reason) {
    if (!ctx.fallbacksTriggered.includes(reason)) {
      ctx.fallbacksTriggered.push(reason);
    }
    ctx.degradedMode = true;
    ctx.humanReviewRequired = true;
  }

  /** @private */
  _buildBreaker(name) {
    return new CircuitBreaker({
      name,
      threshold: this.config.circuitBreakerThreshold,
      cooldownMs: this.config.circuitBreakerCooldownMs,
      onStateChange: (state) => {
        this.logger.info('circuit.state_change', { breaker: name, state });
        this.metrics.increment(`orchestrator.circuit.${name}.${state}`);
        this.emit('circuit:state_change', { breaker: name, state });
      }
    });
  }

  // -------------------------------------------------------------------------
  // FALLBACK BUILDERS — deterministic, dependency-free outputs.
  // -------------------------------------------------------------------------

  /** @private */
  _fallbackVehicleMetadata(normalized) {
    return {
      vin: normalized.vin,
      year: null, make: null, model: null,
      class: 'unknown',
      serviceHistory: [],
      sourcedFrom: 'fallback:minimal'
    };
  }

  /** @private */
  _minimalVehicleMetadata(normalized) {
    return this._fallbackVehicleMetadata(normalized);
  }

  /** @private */
  _fallbackCustomerProfile(normalized) {
    return {
      customerId: normalized.customerId,
      tier: 'STANDARD',
      loyaltyYears: 0,
      lifetimeValueUsd: 0,
      sentiment: 'unknown',
      lastVisitAt: null,
      sourcedFrom: 'fallback:minimal'
    };
  }

  /** @private */
  _minimalCustomerProfile(normalized) {
    return this._fallbackCustomerProfile(normalized);
  }

  /**
   * Rule-based parsing of technician notes when the LLM is unavailable.
   * Conservative — prefers under-extraction to misclassification.
   * @private
   */
  _fallbackTechnicianParse(normalized) {
    const repairs = this.ruleBasedParser.parse(normalized.technicianNotes || '');
    return repairs.map(r => ({ ...r, parserFallbackUsed: true }));
  }

  /**
   * Resolve emergency parts pricing when both the live vendor API and the
   * inventory cache are unavailable. Pulls from the hard-coded last-resort
   * matrix and applies the conservative markup multiplier.
   * @private
   */
  _resolveEmergencyParts(repair, vehicle) {
    const matrixEntries = this.emergencyPricing.lookup({
      category: repair.category,
      component: repair.component,
      vehicleClass: vehicle.class
    });

    if (!matrixEntries || matrixEntries.length === 0) {
      // Truly nothing — return a single placeholder line at conservative cost.
      return [{
        partNumber: 'EMERGENCY-UNKNOWN',
        description: `Estimated parts for ${repair.component}`,
        vendorId: 'emergency_matrix',
        unitCostUsd: Money.round(
          250 * this.config.emergencyPricingMarkupMultiplier, 2
        ),
        quantity: 1,
        availability: 'special_order',
        leadTimeHours: 72,
        fromEmergencyMatrix: true
      }];
    }

    return matrixEntries.map(entry => ({
      partNumber: entry.partNumber || `EM-${repair.category.toUpperCase()}`,
      description: entry.description,
      vendorId: 'emergency_matrix',
      unitCostUsd: Money.round(
        entry.baseCostUsd * this.config.emergencyPricingMarkupMultiplier, 2
      ),
      quantity: entry.quantity || 1,
      availability: 'special_order',
      leadTimeHours: entry.leadTimeHours || 48,
      fromEmergencyMatrix: true
    }));
  }

  /**
   * Template-based customer line item used when the translation LLM is down.
   * Keeps the same empathetic structure but uses static phrasing per category.
   * @private
   */
  _fallbackCustomerLineItem(priced) {
    const { repair } = priced;
    const labels = this._categoryLabels(repair.category);
    const safetyBlurb = this._categorySafetyBlurb(repair.severity, repair.category);

    return {
      repairId: repair.repairId,
      plainTitle: `${labels.title}${repair.side !== 'n/a' ? ` (${repair.side})` : ''}`,
      plainExplanation:
        `Our technician found that the ${labels.componentDescriptor} on your vehicle needs ` +
        `attention. ${labels.actionDescription} ` +
        `This affects how your ${labels.systemImpact} performs day to day.`,
      safetyExplanation: safetyBlurb,
      priceUsd: priced.retailPriceUsd,
      translationFallbackUsed: true
    };
  }

  /**
   * Deterministic advisor brief when the advisor LLM is unavailable.
   * @private
   */
  _fallbackAdvisorBrief(ctx, pricedItems) {
    const { customerProfile, vehicle, normalized } = ctx.validatedInput;

    const talkingPoints = pricedItems.map(item => ({
      repairId: item.repair.repairId,
      hook: this._fallbackHook(item, vehicle, normalized.odometerMiles),
      technicalBacking:
        `Technician identified: ${item.repair.component}. ` +
        `Reasoning: ${item.repair.mechanicalReasoning}.`,
      costJustification:
        `Parts ${Money.format(item.partsCostUsd)} + ` +
        `labor ${item.laborHours.toFixed(1)}h @ ${Money.format(item.laborRateUsd)}/h ` +
        `= ${Money.format(item.retailPriceUsd)} ` +
        `(${item.marginTier} tier).`
    }));

    const objectionResponses = [
      {
        objection: 'I can\'t afford this right now.',
        response:
          'Of course — let\'s separate what affects your safety today from what we can ' +
          'plan for. The critical items keep you and your family safe on the road. ' +
          'We also have a financing partner with same-day approval.',
        supportingEvidence:
          customerProfile.loyaltyYears
            ? `Customer of ${customerProfile.loyaltyYears} years; ` +
              `lifetime spend ${Money.format(customerProfile.lifetimeValueUsd)}.`
            : 'New customer relationship; lead with safety, not price.'
      },
      {
        objection: 'Can I get a second opinion?',
        response:
          'Absolutely encouraged. We can hand you the inspection photos and the ' +
          'technician notes so any shop can review what we found.',
        supportingEvidence: 'Inspection photos and notes attached to the customer record.'
      },
      {
        objection: 'My car drives fine.',
        response:
          'That\'s actually common with this kind of wear — symptoms often appear ' +
          'only after the part has already failed. The technician caught it before ' +
          'it left you stranded.',
        supportingEvidence:
          pricedItems
            .filter(i => i.repair.severity === REPAIR_SEVERITY.CRITICAL_SAFETY)
            .map(i => `${i.repair.component}: ${i.repair.safetyImplication}`)
            .join('; ') || 'No critical-safety items in this estimate.'
      }
    ];

    const totalUsd = pricedItems.reduce(
      (s, i) => Money.add(s, i.retailPriceUsd), 0
    );

    return {
      jobId: ctx.jobId,
      customerSnapshot: this._formatCustomerSnapshot(customerProfile),
      talkingPoints,
      objectionResponses,
      nextBestAction: totalUsd > 1500
        ? 'Offer financing up front; lead with critical-safety items.'
        : 'Quote in full; ask which items they want to approve today.',
      escalationCriteria: [],
      fallbackUsed: true
    };
  }

  /** @private */
  _fallbackHook(item, vehicle, miles) {
    const v = `${vehicle.year || ''} ${vehicle.make || ''} ${vehicle.model || ''}`.trim()
              || 'your vehicle';
    const milesPhrase = miles ? `${miles.toLocaleString()} miles` : 'current mileage';
    if (item.repair.severity === REPAIR_SEVERITY.CRITICAL_SAFETY) {
      return `On the ${v} at ${milesPhrase}, we found a safety issue we need to address ` +
             `before you drive again — the ${item.repair.component}.`;
    }
    if (item.repair.severity === REPAIR_SEVERITY.RECOMMENDED) {
      return `On the ${v} at ${milesPhrase}, the ${item.repair.component} is showing ` +
             `wear that will leave you stranded if we don't get ahead of it.`;
    }
    return `On the ${v} at ${milesPhrase}, the ${item.repair.component} is something ` +
           `to keep an eye on — not urgent yet.`;
  }

  // -------------------------------------------------------------------------
  // COPY BUILDERS
  // -------------------------------------------------------------------------

  /** @private */
  _buildCustomerHeadline({ urgentCount, recommendedCount, vehicleSummary, degradedMode }) {
    if (urgentCount > 0) {
      return `Important update on your ${vehicleSummary}: ${urgentCount} item${
        urgentCount === 1 ? '' : 's'
      } we'd like to address today.`;
    }
    if (recommendedCount > 0) {
      return `Your ${vehicleSummary} inspection is complete — ${recommendedCount} ` +
             `recommended item${recommendedCount === 1 ? '' : 's'} for your review.`;
    }
    return degradedMode
      ? `Your ${vehicleSummary} inspection is complete. (Some details are pending review.)`
      : `Your ${vehicleSummary} inspection is complete and everything looks good.`;
  }

  /**
   * SMS body — composed to fit `maxChars`, prioritizing urgent items and the
   * approval link. Truncation strategy: drop advisory tail first, then trim
   * explanations to titles only.
   * @private
   */
  _buildSmsBody({ headline, vehicleSummary, urgent, recommended,
                  totalUrgentUsd, approvalUrl, maxChars }) {
    const sections = [];
    sections.push(`ShopFlow: ${headline}`);

    if (urgent.length > 0) {
      const urgentLines = urgent.map(
        u => `- ${u.plainTitle}: ${Money.format(u.priceUsd)}`
      );
      sections.push(`Safety items:\n${urgentLines.join('\n')}`);
      sections.push(`Today's safety total: ${Money.format(totalUrgentUsd)}`);
    }
    if (recommended.length > 0) {
      const recLines = recommended.map(
        r => `- ${r.plainTitle}: ${Money.format(r.priceUsd)}`
      );
      sections.push(`Recommended:\n${recLines.join('\n')}`);
    }
    sections.push(`Review & approve: ${approvalUrl}`);
    sections.push('Reply STOP to opt out.');

    let body = sections.join('\n\n');
    if (body.length <= maxChars) return body;

    // First truncation pass: drop the "Recommended" section.
    const minimal = [
      `ShopFlow: ${headline}`,
      urgent.length > 0
        ? `${urgent.length} safety item${urgent.length === 1 ? '' : 's'} ` +
          `totaling ${Money.format(totalUrgentUsd)}.`
        : `Review your ${vehicleSummary} inspection.`,
      `Approve: ${approvalUrl}`,
      'Reply STOP to opt out.'
    ].join('\n');
    if (minimal.length <= maxChars) return minimal;

    // Hard truncation: only headline + link survive.
    const lastDitch = `ShopFlow: Review your ${vehicleSummary} inspection: ${approvalUrl}`;
    return lastDitch.slice(0, maxChars);
  }

  /** @private */
  _buildWebMessageHtml({ headline, vehicleSummary, urgent, recommended, advisory,
                         totalUrgentUsd, totalAllUsd, approvalUrl, degradedMode }) {
    const renderSection = (title, items, klass) => {
      if (!items || items.length === 0) return '';
      const rows = items.map(i => `
        <li class="${klass}-item">
          <div class="title">${escapeHtml(i.plainTitle)}</div>
          <div class="explanation">${escapeHtml(i.plainExplanation)}</div>
          ${i.safetyExplanation
            ? `<div class="safety">${escapeHtml(i.safetyExplanation)}</div>` : ''}
          <div class="price">${escapeHtml(Money.format(i.priceUsd))}</div>
        </li>`).join('');
      return `<section class="${klass}">
        <h3>${escapeHtml(title)}</h3>
        <ul>${rows}</ul>
      </section>`;
    };

    const degradedBanner = degradedMode
      ? `<div class="degraded-banner">A team member will follow up to confirm details.</div>`
      : '';

    return `<article class="shopflow-notification">
      ${degradedBanner}
      <header>
        <h1>${escapeHtml(headline)}</h1>
        <p class="vehicle">${escapeHtml(vehicleSummary)}</p>
      </header>
      ${renderSection('Address today (safety)', urgent, 'urgent')}
      ${renderSection('Recommended soon', recommended, 'recommended')}
      ${renderSection('Keep an eye on', advisory, 'advisory')}
      <footer>
        <p class="totals">
          Today's safety total: <strong>${escapeHtml(Money.format(totalUrgentUsd))}</strong><br/>
          Full estimate: <strong>${escapeHtml(Money.format(totalAllUsd))}</strong>
        </p>
        <a class="cta" href="${escapeHtml(approvalUrl)}">Review &amp; approve</a>
      </footer>
    </article>`;
  }

  // -------------------------------------------------------------------------
  // CATEGORY KNOWLEDGE — fallback copy heuristics
  // -------------------------------------------------------------------------
  /** @private */
  _categoryLabels(category) {
    const map = {
      suspension: {
        title: 'Suspension repair',
        componentDescriptor: 'suspension component',
        actionDescription: 'Worn suspension parts cause uneven tire wear and unsafe handling, especially in sudden maneuvers.',
        systemImpact: 'steering and ride quality'
      },
      steering: {
        title: 'Steering repair',
        componentDescriptor: 'steering component',
        actionDescription: 'Steering wear reduces your control of the vehicle and gets worse over time.',
        systemImpact: 'steering response'
      },
      brakes: {
        title: 'Brake service',
        componentDescriptor: 'brake component',
        actionDescription: 'Brake wear directly affects how quickly you can stop in an emergency.',
        systemImpact: 'stopping distance'
      },
      drivetrain: {
        title: 'Drivetrain repair',
        componentDescriptor: 'drivetrain component',
        actionDescription: 'Drivetrain wear leads to power loss and, eventually, the vehicle leaving you stranded.',
        systemImpact: 'power delivery'
      },
      engine: {
        title: 'Engine service',
        componentDescriptor: 'engine component',
        actionDescription: 'Engine issues caught early are dramatically cheaper than the damage they cause when ignored.',
        systemImpact: 'reliability and fuel economy'
      },
      electrical: {
        title: 'Electrical repair',
        componentDescriptor: 'electrical component',
        actionDescription: 'Electrical issues can cause unpredictable behavior in safety systems.',
        systemImpact: 'starting, charging, and safety systems'
      },
      hvac: {
        title: 'HVAC service',
        componentDescriptor: 'climate control component',
        actionDescription: 'A working HVAC system is essential for safe windshield defrosting and driver comfort.',
        systemImpact: 'visibility and comfort'
      },
      tires: {
        title: 'Tire service',
        componentDescriptor: 'tire',
        actionDescription: 'Tire condition is the single largest factor in your stopping distance.',
        systemImpact: 'traction and braking'
      },
      fluids: {
        title: 'Fluid service',
        componentDescriptor: 'fluid',
        actionDescription: 'Fluids degrade and stop protecting the systems they lubricate or cool.',
        systemImpact: 'long-term reliability'
      },
      body: {
        title: 'Body repair',
        componentDescriptor: 'body component',
        actionDescription: 'Body damage can hide structural issues and accelerate corrosion.',
        systemImpact: 'safety in a future collision'
      }
    };
    return map[category] || {
      title: 'Vehicle repair',
      componentDescriptor: 'component',
      actionDescription: 'Our technician identified an issue that should be addressed.',
      systemImpact: 'vehicle'
    };
  }

  /** @private */
  _categorySafetyBlurb(severity, category) {
    if (severity === REPAIR_SEVERITY.CRITICAL_SAFETY) {
      return 'This is a safety-critical item. We recommend addressing it before driving again.';
    }
    if (severity === REPAIR_SEVERITY.RECOMMENDED) {
      const sev = {
        brakes:    'Putting this off increases your stopping distance over time.',
        suspension:'Putting this off accelerates tire wear and degrades handling.',
        steering:  'Putting this off makes the vehicle progressively harder to control.',
        tires:     'Putting this off increases the risk of a blowout or hydroplaning.',
        drivetrain:'Putting this off can leave you without power on the road.'
      };
      return sev[category] || 'Addressing this soon prevents a larger repair later.';
    }
    return 'No immediate action needed — we\'ll keep monitoring at your next visit.';
  }

  // -------------------------------------------------------------------------
  // MISC HELPERS
  // -------------------------------------------------------------------------

  /** @private */
  _reconcileRepairs(parsedRepairs, digitalItems) {
    if (!Array.isArray(digitalItems) || digitalItems.length === 0) {
      return parsedRepairs;
    }
    // Add any digital "fail" items the LLM missed.
    const known = new Set(
      parsedRepairs.map(r => normalizeKey(`${r.category}:${r.component}:${r.side}`))
    );
    const extras = [];
    for (const item of digitalItems) {
      if (item.status !== 'fail' && item.status !== 'attention') continue;
      const key = normalizeKey(`misc:${item.component}:n/a`);
      if (known.has(key)) continue;
      extras.push({
        repairId: `digi_${crypto.randomBytes(6).toString('hex')}`,
        category: 'misc',
        component: item.component,
        side: 'n/a',
        severity: item.status === 'fail'
          ? REPAIR_SEVERITY.RECOMMENDED
          : REPAIR_SEVERITY.ADVISORY,
        mechanicalReasoning: item.note || 'Flagged by digital inspection.',
        safetyImplication: 'See technician note.',
        symptoms: [],
        requiredPartHints: [],
        estLaborHours: 0.5,
        confidence: 0.6,
        parserFallbackUsed: false
      });
    }
    return [...parsedRepairs, ...extras];
  }

  /** @private */
  _policyEscalationCriteria({ ctx, customerProfile, pricedItems }) {
    const criteria = [];
    const total = pricedItems.reduce(
      (s, i) => Money.add(s, i.retailPriceUsd), 0
    );
    if (total >= 3000) {
      criteria.push('Estimate ≥ $3,000 — service manager must approve before quoting.');
    }
    if (customerProfile.tier === 'FLEET') {
      criteria.push('Fleet customer — copy fleet manager on approval link.');
    }
    if (customerProfile.sentiment === 'negative') {
      criteria.push('Recent negative sentiment — manager should make the call.');
    }
    if (ctx.fallbacksTriggered.includes(FALLBACK_REASONS.EMERGENCY_PRICING_INVOKED)) {
      criteria.push('Emergency pricing used — verify with vendor before customer commits.');
    }
    const hasCritical = pricedItems.some(
      i => i.repair.severity === REPAIR_SEVERITY.CRITICAL_SAFETY
    );
    if (hasCritical) {
      criteria.push('Critical safety items present — do NOT release vehicle without written decline.');
    }
    return criteria;
  }

  /** @private */
  _formatCustomerSnapshot(profile) {
    const tier        = profile.tier || 'STANDARD';
    const loyalty     = profile.loyaltyYears
      ? `${profile.loyaltyYears}y loyal`
      : 'new relationship';
    const ltv         = Money.format(profile.lifetimeValueUsd || 0);
    const sentiment   = profile.sentiment && profile.sentiment !== 'unknown'
      ? profile.sentiment
      : 'no signal';
    const lastVisit   = profile.lastVisitAt
      ? `last visit ${profile.lastVisitAt.slice(0, 10)}`
      : 'no prior visit on file';
    return `${tier} tier · ${loyalty} · LTV ${ltv} · sentiment ${sentiment} · ${lastVisit}`;
  }

  /** @private */
  _estimateTaxRate(validatedInput) {
    // Simulated lookup — production would query a tax-jurisdiction service.
    const shopId = validatedInput?.normalized?.shopId || '';
    const tail = shopId.slice(-1);
    const map = { '0': 0.0625, '1': 0.0725, '2': 0.06,
                  '3': 0.075,  '4': 0.0825, '5': 0.0875,
                  '6': 0.07,   '7': 0.0775, '8': 0.06,
                  '9': 0.0825 };
    return map[tail] ?? 0.0725;
  }

  /** @private */
  _signApprovalToken(jobId, customerId) {
    // Stateless HMAC token — verified by the approval endpoint.
    const secret = process.env.APPROVAL_TOKEN_SECRET || 'dev-only-not-production';
    const payload = `${jobId}:${customerId}:${Date.now()}`;
    const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex').slice(0, 24);
    return Buffer.from(`${payload}:${sig}`).toString('base64url');
  }

  /** @private */
  _generateJobId() {
    return newJobId();
  }

  /** @private */
  _emitStageTransition(ctx, stageName) {
    this.emit('job:stage', {
      jobId: ctx.jobId,
      correlationId: ctx.correlationId,
      stage: stageName,
      at: new Date().toISOString()
    });
  }

  /** @private */
  _snapshotContext(ctx) {
    return {
      jobId: ctx.jobId,
      correlationId: ctx.correlationId,
      stage: ctx.stage,
      startedAt: ctx.startedAtIso,
      fallbacksTriggered: ctx.fallbacksTriggered.slice(),
      warnings: ctx.warnings.slice(),
      degradedMode: ctx.degradedMode,
      humanReviewRequired: ctx.humanReviewRequired,
      hasValidatedInput: !!ctx.validatedInput,
      hasPricedRepairOrder: !!ctx.pricedRepairOrder,
      hasCustomerNotification: !!ctx.customerNotification,
      hasAdvisorBrief: !!ctx.advisorBrief,
      repairCount: ctx.pricedRepairOrder?.length || 0
    };
  }

  /** @private */
  _snapshotFinalPayload(payload) {
    return {
      jobId: payload.jobId,
      subtotalUsd: payload.subtotalUsd,
      grandTotalUsd: payload.grandTotalUsd,
      repairCount: payload.repairOrder.length,
      degradedMode: payload.degradedMode,
      fallbacksTriggered: payload.fallbacksTriggered.slice(),
      urgentCount: payload.customerNotification.urgent.length,
      recommendedCount: payload.customerNotification.recommended.length,
      advisoryCount: payload.customerNotification.advisory.length
    };
  }

  /** @private */
  _serializeError(err) {
    if (!err) return { message: 'unknown error' };
    return {
      name: err.name || 'Error',
      message: err.message || String(err),
      code: err.code || null,
      transient: !!err.transient,
      stack: process.env.NODE_ENV === 'production' ? null : err.stack
    };
  }
}

// ---------------------------------------------------------------------------
// Module-level helpers
// ---------------------------------------------------------------------------
function normalizeKey(s) {
  return String(s).toLowerCase().replace(/\s+/g, ' ').trim();
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------
module.exports = {
  ShopFlowOrchestrator,
  PIPELINE_STAGES,
  REPAIR_SEVERITY,
  FALLBACK_REASONS,
  DEFAULT_CONFIG
};
