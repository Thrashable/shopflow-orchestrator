'use strict';

// Deterministic, offline, silent test environment.
process.env.LOG_SILENT = '1';
process.env.ANTHROPIC_API_KEY = '';

const { test } = require('node:test');
const assert = require('node:assert');

const { ShopFlowOrchestrator, FALLBACK_REASONS } = require('../src/orchestrator');
const { Logger } = require('../src/utils/logger');
const { MetricsCollector } = require('../src/utils/metrics');
const { HumanReviewQueue } = require('../src/resilience/humanReviewQueue');
const { VendorAPI } = require('../src/underwriting/vendorAPI');
const { TechnicianNoteParser } = require('../src/ingestion/technicianNoteParser');
const { CustomerTranslator } = require('../src/translation/customerTranslator');
const { AdvisorCheatSheetGenerator } = require('../src/translation/advisorCheatSheet');

const OFFLINE = { available: () => false };
const NOTE = 'front lower CA bushings completely torn, play in ball joint, safety hazard; rack & pinion weeping fluid';

function payload(overrides = {}) {
  return {
    inspectionId: 'insp_test_1',
    shopId: 'shop_test_7',
    technicianId: 'tech_test',
    customerId: 'cust_regular_betty',
    vin: '2HKRW2H53HH123456',
    odometerMiles: 92450,
    technicianNotes: NOTE,
    receivedAt: '2026-06-24T12:00:00.000Z',
    ...overrides
  };
}

function buildOrchestrator() {
  const logger = new Logger({ service: 'test', silent: true });
  const metrics = new MetricsCollector({ enabled: true });
  const queue = new HumanReviewQueue({ logger, persist: false });
  const vendorAPI = new VendorAPI({ logger });
  const llmParser = new TechnicianNoteParser({ logger, llm: OFFLINE });
  const customerTranslator = new CustomerTranslator({ logger, llm: OFFLINE });
  const advisorCheatSheetGen = new AdvisorCheatSheetGenerator({ logger, llm: OFFLINE });

  const orchestrator = new ShopFlowOrchestrator({
    logger, metrics, humanReviewQueue: queue,
    vendorAPI, llmParser, customerTranslator, advisorCheatSheetGen,
    retryBaseDelayMs: 5, retryMaxDelayMs: 20
  });

  return { orchestrator, metrics, queue, services: { vendorAPI, customerTranslator } };
}

test('happy path: produces a complete, non-degraded payload', async () => {
  const { orchestrator } = buildOrchestrator();
  const result = await orchestrator.processInspection(payload());

  assert.strictEqual(result.degradedMode, false);
  assert.strictEqual(result.humanReviewRequired, false);
  assert.deepStrictEqual(result.fallbacksTriggered, []);
  assert.strictEqual(result.repairOrder.length, 3);

  // Customer payload
  assert.ok(result.customerNotification.urgent.length >= 1, 'has safety items');
  assert.ok(result.customerNotification.smsBody.includes('approve.shopflow.app'));
  assert.ok(result.customerNotification.webMessageHtml.includes('<article'));

  // Advisor payload
  assert.strictEqual(result.advisorBrief.talkingPoints.length, 3);
  assert.ok(result.advisorBrief.objectionResponses.length >= 1);
  assert.ok(result.advisorBrief.escalationCriteria.some((e) => /safety/i.test(e)));

  // Pricing
  assert.ok(result.subtotalUsd > 0);
  assert.ok(result.grandTotalUsd >= result.subtotalUsd, 'tax added');
});

test('invalid payload rejects (no silent degrade on bad input)', async () => {
  const { orchestrator } = buildOrchestrator();
  await assert.rejects(
    () => orchestrator.processInspection(payload({ vin: undefined })),
    /Invalid inspection payload/
  );
});

test('vendor hard-down degrades gracefully but still ships a payload', async () => {
  const { orchestrator, queue, services } = buildOrchestrator();
  services.vendorAPI.injectFailures(99, { code: 'ETIMEDOUT' });

  const result = await orchestrator.processInspection(payload());

  assert.strictEqual(result.degradedMode, true);
  assert.strictEqual(result.humanReviewRequired, true);
  assert.ok(result.fallbacksTriggered.includes(FALLBACK_REASONS.EMERGENCY_PRICING_INVOKED));
  assert.strictEqual(result.repairOrder.length, 3, 'all repairs still priced');
  assert.ok(result.grandTotalUsd > 0, 'emergency pricing produced a number');
  assert.ok(queue.size() > 0, 'job routed to human review');

  // Every priced item that used emergency pricing is flagged on the line.
  const emergencyLines = result.repairOrder.filter((i) =>
    i.appliedFallbacks.includes(FALLBACK_REASONS.EMERGENCY_PRICING_INVOKED));
  assert.ok(emergencyLines.length > 0);
});

test('a single transient vendor blip is recovered by the retry loop', async () => {
  const { orchestrator, services } = buildOrchestrator();
  services.vendorAPI.injectFailures(1, { code: 'ECONNRESET' });

  const result = await orchestrator.processInspection(payload());

  assert.strictEqual(result.degradedMode, false, 'retry recovered — not degraded');
  assert.deepStrictEqual(result.fallbacksTriggered, [], 'no fallback needed');
  assert.strictEqual(result.repairOrder.length, 3);
});

test('translator outage falls back to template copy without losing the line', async () => {
  const { orchestrator, services } = buildOrchestrator();
  services.customerTranslator.injectFailures(99, { code: 'ECONNRESET' });

  const result = await orchestrator.processInspection(payload());

  assert.strictEqual(result.degradedMode, true);
  assert.ok(result.fallbacksTriggered.includes(FALLBACK_REASONS.LLM_TRANSLATOR_FAILURE));

  // Customer still gets readable copy for every safety item.
  for (const item of result.customerNotification.urgent) {
    assert.ok(item.plainTitle && item.plainTitle.length > 0);
    assert.ok(item.plainExplanation && item.plainExplanation.length > 0);
    assert.strictEqual(item.translationFallbackUsed, true);
  }
});

test('getJobStatus returns null for unknown / completed jobs', async () => {
  const { orchestrator } = buildOrchestrator();
  await orchestrator.processInspection(payload());
  assert.strictEqual(orchestrator.getJobStatus('job_nonexistent'), null);
});
