'use strict';

/* eslint-disable no-console */

/**
 * scripts/demo.js — end-to-end demonstration of the ShopFlow-Orchestrator.
 *
 * Runs three scenarios against the SAME real-world technician note:
 *   A. Healthy   — everything works; shows full customer + advisor output.
 *   B. Resilient — a transient vendor blip that the retry loop recovers from.
 *   C. Degraded  — vendor hard-down + translator offline; proves the system
 *                  still ships a complete payload via cache + emergency pricing
 *                  + template fallbacks, and routes the job to human review.
 *
 * Run:  node scripts/demo.js
 *       node scripts/demo.js --json   (dump the full Scenario A payload as JSON)
 */

const { ShopFlowOrchestrator } = require('../src/orchestrator');
const { Logger } = require('../src/utils/logger');
const { MetricsCollector } = require('../src/utils/metrics');
const { HumanReviewQueue } = require('../src/resilience/humanReviewQueue');
const { VendorAPI } = require('../src/underwriting/vendorAPI');
const { TechnicianNoteParser } = require('../src/ingestion/technicianNoteParser');
const { CustomerTranslator } = require('../src/translation/customerTranslator');
const { AdvisorCheatSheetGenerator } = require('../src/translation/advisorCheatSheet');
const { LLMClient } = require('../src/llm/llmClient');
const { htmlToText } = require('../src/notifications/notificationFormatter');
const Money = require('../src/utils/money');

const C = {
  reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m',
  red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m',
  blue: '\x1b[34m', magenta: '\x1b[35m', cyan: '\x1b[36m', gray: '\x1b[90m'
};

// --- The real-world example from the brief -------------------------------
const PRIMARY_NOTE =
  'front lower CA bushings completely torn, play in ball joint, safety hazard; ' +
  'rack & pinion weeping fluid';

function basePayload(overrides = {}) {
  return {
    inspectionId: 'insp_demo_0001',
    shopId: 'shop_sfac_017',
    technicianId: 'tech_marcus',
    customerId: 'cust_regular_betty',
    vin: '2HKRW2H53HH123456', // 2017 Honda CR-V (seeded)
    odometerMiles: 92_450,
    technicianNotes: PRIMARY_NOTE,
    receivedAt: new Date().toISOString(),
    ...overrides
  };
}

function banner(title, color = C.cyan) {
  const line = '═'.repeat(Math.max(8, title.length + 4));
  console.log(`\n${color}╔${line}╗${C.reset}`);
  console.log(`${color}║  ${C.bold}${title}${C.reset}${color}  ║${C.reset}`);
  console.log(`${color}╚${line}╝${C.reset}`);
}

function section(title, color = C.magenta) {
  console.log(`\n${color}${C.bold}▸ ${title}${C.reset}`);
}

function kv(key, value, color = C.gray) {
  console.log(`  ${color}${key.padEnd(22)}${C.reset}${value}`);
}

function severityColor(sev) {
  if (sev === 'critical_safety') return C.red;
  if (sev === 'recommended') return C.yellow;
  return C.green;
}

function printRepairTable(payload) {
  section('Priced Repair Order');
  const rows = payload.repairOrder.map((item) => {
    const r = item.repair;
    const sc = severityColor(r.severity);
    return (
      `  ${sc}${pad(r.severity, 16)}${C.reset}` +
      `${pad(r.component, 34)}` +
      `${C.dim}parts${C.reset} ${pad(Money.format(item.partsCostUsd), 10)}` +
      `${C.dim}labor${C.reset} ${pad(`${item.laborHours}h`, 7)}` +
      `${C.bold}${Money.format(item.retailPriceUsd)}${C.reset}` +
      `${item.appliedFallbacks.length ? ` ${C.red}[${item.appliedFallbacks.join(',')}]${C.reset}` : ''}`
    );
  });
  rows.forEach((r) => console.log(r));
  console.log(
    `  ${C.dim}${'─'.repeat(78)}${C.reset}\n` +
    `  ${pad('', 16)}${pad('', 34)}${C.dim}subtotal${C.reset} ${Money.format(payload.subtotalUsd)}` +
    `  ${C.dim}+tax${C.reset} ${Money.format(payload.taxEstimateUsd)}` +
    `  ${C.bold}${C.green}TOTAL ${Money.format(payload.grandTotalUsd)}${C.reset}`
  );
}

function printCustomer(payload) {
  const n = payload.customerNotification;
  section('Customer SMS  (what the customer receives on their phone)', C.blue);
  console.log(boxed(n.smsBody, C.blue));

  section('Customer Web Notification  (rendered estimate, plain-text preview)', C.blue);
  console.log(boxed(htmlToText(n.webMessageHtml), C.blue));
}

function printAdvisor(payload) {
  const a = payload.advisorBrief;
  section('Advisor Cheat Sheet  (internal — front desk only)', C.magenta);
  kv('Customer snapshot', a.customerSnapshot, C.cyan);
  kv('Next best action', `${C.bold}${a.nextBestAction}${C.reset}`);

  console.log(`\n  ${C.bold}Talking points:${C.reset}`);
  a.talkingPoints.forEach((tp, i) => {
    console.log(`   ${C.cyan}${i + 1}.${C.reset} ${tp.hook}`);
    console.log(`      ${C.dim}why:${C.reset}  ${tp.technicalBacking}`);
    console.log(`      ${C.dim}cost:${C.reset} ${tp.costJustification}`);
  });

  console.log(`\n  ${C.bold}Objection handling:${C.reset}`);
  a.objectionResponses.forEach((o) => {
    console.log(`   ${C.yellow}Q:${C.reset} ${o.objection}`);
    console.log(`   ${C.green}A:${C.reset} ${o.response}`);
    console.log(`      ${C.dim}evidence:${C.reset} ${o.supportingEvidence}`);
  });

  console.log(`\n  ${C.bold}${C.red}Escalation criteria (policy):${C.reset}`);
  a.escalationCriteria.forEach((e) => console.log(`   ${C.red}!${C.reset} ${e}`));
}

function printResilience(payload, metrics, label) {
  section(`Resilience report — ${label}`, C.yellow);
  kv('Degraded mode', payload.degradedMode ? `${C.red}YES${C.reset}` : `${C.green}no${C.reset}`);
  kv('Human review', payload.humanReviewRequired ? `${C.red}required${C.reset}` : `${C.green}not needed${C.reset}`);
  kv('Fallbacks triggered', payload.fallbacksTriggered.length
    ? `${C.red}${payload.fallbacksTriggered.join(', ')}${C.reset}`
    : `${C.green}none${C.reset}`);
  const snap = metrics.snapshot().counters;
  const interesting = Object.entries(snap)
    .filter(([k]) => /failure|fallback|circuit|success/.test(k) && /vendor|Translator|parse|partsUnderwriter|translate/.test(k));
  if (interesting.length) {
    console.log(`  ${C.dim}metric evidence:${C.reset}`);
    interesting.forEach(([k, v]) => console.log(`    ${C.gray}${pad(k, 46)}${C.reset}${v}`));
  }
}

function boxed(text, color = C.gray) {
  const lines = String(text).split('\n');
  const width = Math.min(76, Math.max(...lines.map((l) => l.length)));
  const top = `${color}┌${'─'.repeat(width + 2)}┐${C.reset}`;
  const bot = `${color}└${'─'.repeat(width + 2)}┘${C.reset}`;
  const body = lines.map((l) => {
    const chunks = wrap(l, width);
    return chunks.map((ch) => `${color}│${C.reset} ${ch.padEnd(width)} ${color}│${C.reset}`).join('\n');
  }).join('\n');
  return `${top}\n${body}\n${bot}`;
}

function wrap(line, width) {
  if (line.length <= width) return [line];
  const words = line.split(' ');
  const out = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > width) {
      if (cur) out.push(cur);
      cur = w;
    } else {
      cur = (cur + ' ' + w).trim();
    }
  }
  if (cur) out.push(cur);
  return out.length ? out : [''];
}

function pad(s, n) {
  s = String(s);
  return s.length >= n ? `${s.slice(0, n - 1)} ` : s.padEnd(n);
}

/** Build an orchestrator with externally-held services we can fault-inject. */
function buildHarness() {
  const logger = new Logger({ service: 'demo', level: 'warn' }); // quiet internals
  const metrics = new MetricsCollector({ enabled: true });
  const humanReviewQueue = new HumanReviewQueue({ logger, persist: false });
  const sharedLlm = new LLMClient({ logger });

  const vendorAPI = new VendorAPI({ logger });
  const llmParser = new TechnicianNoteParser({ logger, llm: sharedLlm });
  const customerTranslator = new CustomerTranslator({ logger, llm: sharedLlm });
  const advisorCheatSheetGen = new AdvisorCheatSheetGenerator({ logger, llm: sharedLlm });

  const orchestrator = new ShopFlowOrchestrator({
    logger, metrics, humanReviewQueue,
    vendorAPI, llmParser, customerTranslator, advisorCheatSheetGen,
    // faster retries so the demo doesn't dawdle
    retryBaseDelayMs: 40, retryMaxDelayMs: 200
  });

  return { orchestrator, metrics, humanReviewQueue, services: { vendorAPI, llmParser, customerTranslator, advisorCheatSheetGen }, llm: sharedLlm };
}

async function main() {
  const dumpJson = process.argv.includes('--json');

  console.log(`${C.bold}${C.cyan}`);
  console.log('  ShopFlow-Orchestrator  ·  Stress Free Auto Care');
  console.log(`  ${C.reset}${C.dim}Inspection → priced repair order → customer + advisor payloads${C.reset}`);

  const h = buildHarness();
  console.log(`\n  ${C.dim}LLM backend: ${h.llm.describe()}  (set ANTHROPIC_API_KEY to use a live model)${C.reset}`);
  console.log(`  ${C.dim}Technician note:${C.reset} "${PRIMARY_NOTE}"`);

  // ---- Scenario A: healthy -------------------------------------------------
  banner('SCENARIO A · Healthy run', C.green);
  const a = await h.orchestrator.processInspection(basePayload());
  kv('Vehicle', a.customerNotification.vehicleSummary, C.cyan);
  kv('Job', a.jobId, C.cyan);
  kv('Duration', `${a.durationMs} ms`, C.cyan);
  printRepairTable(a);
  printCustomer(a);
  printAdvisor(a);
  printResilience(a, h.metrics, 'healthy');

  if (dumpJson) {
    section('Full Scenario A payload (JSON)');
    console.log(JSON.stringify(a, null, 2));
  }

  // ---- Scenario B: transient vendor blip recovers via retry ----------------
  banner('SCENARIO B · Transient vendor blip (retry recovers)', C.yellow);
  console.log(`  ${C.dim}Injecting 1 transient vendor failure. The retry loop should recover —`);
  console.log(`  expect NOT degraded, NO fallback.${C.reset}`);
  h.metrics.reset();
  h.services.vendorAPI.injectFailures(1, { code: 'ECONNRESET', message: 'Vendor socket reset' });
  const b = await h.orchestrator.processInspection(basePayload());
  printResilience(b, h.metrics, 'transient blip');
  console.log(`  ${b.degradedMode ? C.red + '✗ unexpectedly degraded' : C.green + '✓ recovered cleanly via retry — customer never knew'}${C.reset}`);

  // ---- Scenario C: vendor hard-down + translator offline -------------------
  banner('SCENARIO C · Vendor down + translator offline (graceful degrade)', C.red);
  console.log(`  ${C.dim}Vendor API hard-down (exhausts retries) and the customer translator is`);
  console.log(`  offline. The job must STILL produce a complete payload + route to review.${C.reset}`);
  console.log(`  ${C.dim}Adding a brake item too, to show cache-hit (brakes) vs emergency (suspension).${C.reset}`);
  h.metrics.reset();
  h.services.vendorAPI.injectFailures(99, { code: 'ETIMEDOUT', message: 'Vendor API unreachable' });
  h.services.customerTranslator.injectFailures(99, { code: 'ECONNRESET', message: 'Translator unreachable' });

  const degradedNote = `${PRIMARY_NOTE}; rear brake pads metal to metal`;
  const c = await h.orchestrator.processInspection(basePayload({ technicianNotes: degradedNote }));
  printRepairTable(c);
  printResilience(c, h.metrics, 'vendor down + translator offline');
  section('Customer SMS still ships (degraded but complete)', C.blue);
  console.log(boxed(c.customerNotification.smsBody, C.blue));
  console.log(`  ${C.green}✓ complete payload produced despite two simultaneous outages${C.reset}`);

  // ---- Human review queue + metrics ---------------------------------------
  banner('Human Review Queue', C.cyan);
  const queue = h.humanReviewQueue.getAll();
  if (!queue.length) {
    console.log('  (empty)');
  } else {
    queue.forEach((q) => {
      console.log(`  ${C.yellow}${q.priority}${C.reset} ${C.bold}${q.reason}${C.reset} ` +
        `${C.dim}job=${q.jobId} review=${q.reviewId}${C.reset}` +
        `${q.fallbacks ? `\n      fallbacks: ${q.fallbacks.join(', ')}` : ''}`);
    });
  }

  console.log(`\n${C.dim}  Tip: 'node scripts/demo.js --json' dumps the full Scenario A payload.${C.reset}`);
  console.log(`${C.green}${C.bold}\n  ✓ Demo complete — pipeline survived every failure mode.${C.reset}\n`);
}

main().catch((err) => {
  console.error(`\n${C.red}Demo failed:${C.reset}`, err);
  process.exitCode = 1;
});
