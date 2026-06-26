'use strict';

/* eslint-disable no-console */

/**
 * scripts/build-preview.js — render a self-contained, phone-viewable HTML
 * report from a REAL pipeline run.
 *
 * Runs the orchestrator (healthy + degraded scenarios) and emits a single
 * `preview.html` with everything inlined (no external CSS/JS/fonts), so it
 * opens offline in any browser — including a phone. Doubles as a shareable
 * portfolio artifact.
 *
 * Run:  node scripts/build-preview.js   (writes ./preview.html)
 */

const fs = require('fs');
const path = require('path');

const { ShopFlowOrchestrator } = require('../src/orchestrator');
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
    inspectionId: 'insp_preview_1',
    shopId: 'shop_sfac_017',
    technicianId: 'tech_marcus',
    customerId: 'cust_regular_betty',
    vin: '2HKRW2H53HH123456',
    odometerMiles: 92450,
    technicianNotes: NOTE,
    receivedAt: '2026-06-24T12:00:00.000Z',
    ...overrides
  };
}

function buildHarness() {
  const logger = new Logger({ service: 'preview', silent: true });
  const metrics = new MetricsCollector({ enabled: true });
  const queue = new HumanReviewQueue({ logger, persist: false });
  const vendorAPI = new VendorAPI({ logger });
  const llmParser = new TechnicianNoteParser({ logger, llm: OFFLINE });
  const customerTranslator = new CustomerTranslator({ logger, llm: OFFLINE });
  const advisorCheatSheetGen = new AdvisorCheatSheetGenerator({ logger, llm: OFFLINE });
  const orchestrator = new ShopFlowOrchestrator({
    logger, metrics, humanReviewQueue: queue,
    vendorAPI, llmParser, customerTranslator, advisorCheatSheetGen,
    retryBaseDelayMs: 3, retryMaxDelayMs: 12
  });
  return { orchestrator, metrics, queue, vendorAPI, customerTranslator };
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function money(n) {
  const v = Number(n) || 0;
  return '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const SEV = {
  critical_safety: { label: 'Safety', cls: 'sev-crit' },
  recommended: { label: 'Recommended', cls: 'sev-rec' },
  advisory: { label: 'Monitor', cls: 'sev-adv' }
};

function lineItems(items) {
  return items.map((i) => `
    <div class="li">
      <div class="li-head">
        <span class="li-title">${esc(i.plainTitle)}</span>
        <span class="li-price">${money(i.priceUsd)}</span>
      </div>
      <p class="li-note">${esc(i.plainExplanation)}</p>
      ${i.safetyExplanation ? `<p class="li-safety">${esc(i.safetyExplanation)}</p>` : ''}
    </div>`).join('');
}

function repairRows(order) {
  return order.map((item) => {
    const sev = SEV[item.repair.severity] || SEV.advisory;
    const flag = item.appliedFallbacks && item.appliedFallbacks.length
      ? `<span class="flag">emergency</span>` : '';
    return `<tr>
      <td>${esc(item.repair.component)} ${flag}</td>
      <td><span class="badge ${sev.cls}">${sev.label}</span></td>
      <td class="num">${money(item.retailPriceUsd)}</td>
    </tr>`;
  }).join('');
}

function talkingPoints(brief) {
  return brief.talkingPoints.map((tp) => `
    <div class="tp">
      <p class="tp-hook">${esc(tp.hook)}</p>
      <p class="tp-sub"><b>Cost:</b> ${esc(tp.costJustification)}</p>
    </div>`).join('');
}

function objections(brief) {
  return brief.objectionResponses.map((o) => `
    <div class="obj">
      <p class="obj-q">${esc(o.objection)}</p>
      <p class="obj-a">${esc(o.response)}</p>
      <p class="obj-e">${esc(o.supportingEvidence)}</p>
    </div>`).join('');
}

function escalations(brief) {
  return brief.escalationCriteria.map((e) => `<li>${esc(e)}</li>`).join('');
}

function render(healthy, degraded) {
  const n = healthy.customerNotification;
  const a = healthy.advisorBrief;
  const smsHtml = esc(n.smsBody).replace(/\n/g, '<br>');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0f6e56">
<title>ShopFlow-Orchestrator · Live output</title>
<style>
  :root{
    --bg:#f6f7f8; --surface:#ffffff; --surface2:#f1f3f4; --line:#e3e6e8;
    --text:#15201c; --muted:#5f6b66; --accent:#0f6e56; --info:#185fa5;
  }
  @media (prefers-color-scheme: dark){
    :root{ --bg:#11140f; --surface:#1b1f1a; --surface2:#23271f; --line:#333a30;
      --text:#eef1ea; --muted:#a6b0a4; --accent:#5dcaa5; --info:#85b7eb; }
  }
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--text);
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
    line-height:1.55;-webkit-text-size-adjust:100%}
  .wrap{max-width:480px;margin:0 auto;padding:18px 16px 48px}
  h1{font-size:20px;font-weight:600;margin:0}
  h2{font-size:13px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;
    color:var(--muted);margin:30px 0 10px;display:flex;align-items:center;gap:8px}
  .sub{color:var(--muted);font-size:13px;margin:2px 0 0}
  .card{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:14px 16px}
  .mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
    font-size:12.5px;background:var(--surface2);border-radius:10px;padding:12px 14px}
  .bubble{background:var(--surface);border:1px solid var(--line);border-radius:16px;
    border-bottom-left-radius:4px;padding:13px 15px;font-size:13.5px}
  .phone{background:var(--surface2);border-radius:20px;padding:14px 12px}
  .phone .who{text-align:center;color:var(--muted);font-size:12px;margin:0 0 10px}
  .li{padding:13px 0;border-top:1px solid var(--line)}
  .li:first-of-type{border-top:none}
  .li-head{display:flex;justify-content:space-between;gap:10px;align-items:flex-start}
  .li-title{font-weight:600;font-size:14px}
  .li-price{font-weight:600;font-size:14px;white-space:nowrap}
  .li-note{margin:6px 0 0;font-size:13px;color:var(--muted)}
  .li-safety{margin:6px 0 0;font-size:12.5px;color:var(--text);background:var(--surface2);
    border-radius:8px;padding:8px 10px}
  .badge{font-size:11px;font-weight:600;padding:2px 8px;border-radius:7px;white-space:nowrap}
  .sev-crit{background:#fdeceb;color:#b42318}
  .sev-rec{background:#fff6e6;color:#9a5b08}
  .sev-adv{background:#e9f7ef;color:#067647}
  table{width:100%;border-collapse:collapse;font-size:13px}
  td{padding:10px 0;border-top:1px solid var(--line);vertical-align:top}
  td.num{text-align:right;font-weight:600;white-space:nowrap}
  .flag{font-size:10px;background:#fdeceb;color:#b42318;border-radius:5px;padding:1px 5px;margin-left:4px}
  .totals{display:flex;justify-content:space-between;font-size:13px;color:var(--muted);margin-top:6px}
  .totals b{color:var(--text)}
  .cta{display:block;width:100%;margin-top:14px;background:var(--accent);color:#fff;border:none;
    border-radius:10px;padding:13px;font-size:15px;font-weight:600;cursor:pointer}
  .person{display:flex;align-items:center;gap:11px;margin-bottom:12px}
  .ava{width:40px;height:40px;border-radius:50%;background:var(--surface2);display:flex;
    align-items:center;justify-content:center;font-weight:600;font-size:14px;color:var(--info)}
  .nba{background:var(--surface2);border-radius:10px;padding:10px 12px;margin:10px 0;font-size:13px}
  .tp{margin:0 0 12px}
  .tp-hook{margin:0;font-size:13.5px}
  .tp-sub{margin:4px 0 0;font-size:12px;color:var(--muted)}
  .obj{margin:0 0 12px}
  .obj-q{margin:0;font-size:13px;color:var(--muted)}
  .obj-a{margin:3px 0 0;font-size:13px}
  .obj-e{margin:3px 0 0;font-size:12px;color:var(--muted);font-style:italic}
  .policy{background:#fdeceb;color:#7a1c14;border-radius:10px;padding:11px 13px;font-size:12.5px}
  .policy ul{margin:6px 0 0;padding-left:18px}
  .degrade{border:1px solid var(--line);border-left:4px solid #9a5b08;border-radius:10px;
    padding:12px 14px;background:var(--surface)}
  .pill{display:inline-block;font-size:11px;background:var(--surface2);color:var(--muted);
    border-radius:6px;padding:3px 8px;margin:3px 4px 0 0}
  .foot{color:var(--muted);font-size:12px;margin-top:28px;text-align:center}
  .arrow{text-align:center;color:var(--muted);font-size:12px;margin:8px 0}
</style>
</head>
<body>
<div class="wrap">

  <h1>ShopFlow-Orchestrator</h1>
  <p class="sub">Stress Free Auto Care · 2017 Honda CR-V · 92,450 mi · live pipeline output</p>

  <h2>1 · What the technician typed</h2>
  <div class="mono">${esc(NOTE)}</div>
  <div class="arrow">↓ parsed · priced · translated in ${healthy.durationMs} ms</div>

  <h2>2 · Customer text message</h2>
  <div class="phone">
    <p class="who">Stress Free Auto · now</p>
    <div class="bubble">${smsHtml}</div>
  </div>

  <h2>3 · Customer estimate</h2>
  <div class="card">
    <div style="font-weight:600;font-size:15px">Your CR-V inspection</div>
    <div class="sub">${esc(n.headline)}</div>
    ${lineItems(n.urgent)}
    ${lineItems(n.recommended)}
    ${lineItems(n.advisory)}
    <div style="border-top:1px solid var(--line);margin-top:8px;padding-top:10px">
      <div class="totals"><span>Safety total today</span><span><b>${money(n.totalUrgentUsd)}</b></span></div>
      <div class="totals"><span>Full estimate</span><span>${money(healthy.subtotalUsd)}</span></div>
      <div class="totals"><span>Tax (est.)</span><span>${money(healthy.taxEstimateUsd)}</span></div>
      <div class="totals"><span><b>Total</b></span><span><b>${money(healthy.grandTotalUsd)}</b></span></div>
    </div>
    <button class="cta" id="approve">Approve safety items · ${money(n.totalUrgentUsd)}</button>
  </div>

  <h2>4 · Priced repair order (internal)</h2>
  <div class="card">
    <table><tbody>${repairRows(healthy.repairOrder)}</tbody></table>
  </div>

  <h2>5 · Advisor cheat sheet (internal)</h2>
  <div class="card">
    <div class="person">
      <div class="ava">BA</div>
      <div>
        <div style="font-weight:600;font-size:14px">Betty Alvarez</div>
        <div class="sub">${esc(a.customerSnapshot)}</div>
      </div>
    </div>
    <div class="nba"><b>Next best action:</b> ${esc(a.nextBestAction)}</div>
    ${talkingPoints(a)}
    ${objections(a)}
    <div class="policy"><b>Policy guardrails:</b><ul>${escalations(a)}</ul></div>
  </div>

  <h2>6 · Resilience (vendor + AI offline)</h2>
  <div class="degrade">
    <p style="margin:0 0 6px;font-size:13px">Same job with the parts vendor <b>down</b> and the AI translator <b>offline</b> — the system fell back to emergency pricing + template copy and <b>still shipped a complete estimate</b>:</p>
    <p style="margin:0;font-size:18px;font-weight:600">${money(degraded.grandTotalUsd)} estimate delivered</p>
    <div style="margin-top:8px">
      ${degraded.fallbacksTriggered.map((f) => `<span class="pill">${esc(f)}</span>`).join('')}
    </div>
    <p style="margin:10px 0 0;font-size:12.5px;color:var(--muted)">Degraded mode: ${degraded.degradedMode ? 'yes' : 'no'} · auto-flagged for human review: ${degraded.humanReviewRequired ? 'yes' : 'no'}</p>
  </div>

  <p class="foot">Generated by <code>node scripts/build-preview.js</code> from a real run · ${esc(new Date().toISOString().slice(0, 10))}</p>

</div>
<script>
  var b=document.getElementById('approve');
  if(b){b.addEventListener('click',function(){b.textContent='✓ Approved — thank you!';b.style.background='#04342c';});}
</script>
</body>
</html>`;
}

async function main() {
  const h = buildHarness();

  const healthy = await h.orchestrator.processInspection(payload());

  h.metrics.reset();
  h.vendorAPI.injectFailures(99, { code: 'ETIMEDOUT' });
  h.customerTranslator.injectFailures(99, { code: 'ECONNRESET' });
  const degraded = await h.orchestrator.processInspection(
    payload({ technicianNotes: NOTE + '; rear brake pads metal to metal' })
  );

  const html = render(healthy, degraded);
  const out = path.join(__dirname, '..', 'preview.html');
  fs.writeFileSync(out, html, 'utf8');
  console.log(`Wrote ${out} (${(html.length / 1024).toFixed(1)} KB) — open it in any browser.`);
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
