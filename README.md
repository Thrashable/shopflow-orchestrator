# ShopFlow-Orchestrator

**Turn a technician's 10-second shorthand note into a priced repair order, an empathetic customer message, and a front-desk sales cheat sheet — in ~80 milliseconds, even when half the system is on fire.**

> A portfolio project built around the operational reality of **Stress Free Auto Care**: the bottleneck between a technician finishing an inspection and a customer approving the work. This system removes the manual translation, parts-sourcing, pricing, and customer-anxiety steps that sit in that gap.

```
"front lower CA bushings completely torn, play in ball joint,         ← what the tech types
 safety hazard; rack & pinion weeping fluid"
                              │
                              ▼
   ┌────────────────────────────────────────────────────────────┐
   │   ShopFlow-Orchestrator pipeline (this project)             │
   └────────────────────────────────────────────────────────────┘
                              │
        ┌─────────────────────┼─────────────────────┐
        ▼                     ▼                     ▼
  Priced repair order   Customer SMS / web    Advisor cheat sheet
  (parts + labor +      (calm, plain-English, (talking points +
   margin + tax)         safety-first)         objection handling)
```

---

## Why this exists (the business case)

When a technician writes `"R&P weeping, play in BJ, safety hazard"`, a service advisor today has to:

1. **Translate** the shorthand into real repairs,
2. **Source** each part and look up vendor cost,
3. **Price** it with the shop's margin rules,
4. **Re-explain** it to a nervous customer in language that doesn't sound like a shakedown,
5. **Chase** the approval.

That manual relay is where bay utilization leaks away. This system automates steps 1–4 and produces the assets for step 5 — while **never** blocking on a failed dependency.

---

## Quick start (zero dependencies, zero config)

Requires only **Node.js ≥ 18** (built and verified on Node 24). No `npm install` needed to run.

```bash
# Run the full end-to-end demo (3 scenarios: healthy, transient blip, hard outage)
node scripts/demo.js

# Dump the complete Scenario A payload as JSON
node scripts/demo.js --json

# Run the test suite (Node's built-in test runner — no Jest, no install)
npm test            # => node --test

# Start the HTTP API
npm start           # => http://localhost:3000
```

Then exercise the API:

```bash
curl -s -X POST http://localhost:3000/v1/inspections \
  -H 'content-type: application/json' \
  -d @scripts/sample-request.json
```

---

## What the demo actually produces

Running `node scripts/demo.js` against the canonical note yields three correctly-classified repairs:

```
▸ Priced Repair Order
  critical_safety  front lower control arm bushing   parts $46.20   labor 2h    $367.63
  critical_safety  ball joint                        parts $63.80   labor 1.5h  $314.52
  recommended      rack and pinion                   parts $353.10  labor 3.5h  $1,005.25
  ──────────────────────────────────────────────────────────────────────────────────
                                              subtotal $1,687.40  +tax $130.77  TOTAL $1,818.17
```

**Customer SMS** (warm, safety-first, fits SMS segment limits, approval link always survives):

```
ShopFlow: Important update on your 2017 Honda CR-V: 2 items we'd like to address today.

Safety items:
- Front Lower Control Arm Bushing — front: $367.63
- Ball Joint: $314.52

Today's safety total: $682.15

Recommended:
- Rack And Pinion: $1,005.25

Review & approve: https://approve.shopflow.app/r/am9iX...
Reply STOP to opt out.
```

**Advisor cheat sheet** (internal — tuned to the car's 92,450 miles, the customer's 8-year loyalty, and sentiment):

```
Next best action: Lead with the safety item and get an explicit yes/no on it first;
                  bundle the rest as a planned follow-up.

Talking point 1: "I want to start with the most important thing we found on your 2017
                  Honda CR-V at 92,450 miles — the front lower control arm bushing.
                  It's a safety item, so I'd feel bad not telling you directly."
   cost: $367.63 all-in: parts $46.20, 2.0h labor at $148.00/hr.

Objection: "That's more than I expected / I can't afford all of it right now."
   → "Totally understand. Let's split it into what keeps you safe today versus what we
      can schedule... we have 6-month financing if it helps."
   evidence: Safety-first total is $682.15 of the $1,687.40 estimate. 8-year customer,
             lifetime value $14,200.00 — protect the relationship.

! Critical safety items present — do NOT release vehicle without written decline.
```

---

## The headline feature: the autonomous self-correcting resilience layer

Every fragile dependency (vendor parts API, the LLM, the VIN decoder, the CRM) is wrapped in **one** chokepoint — `_executeWithResilience()` — that does: **circuit-breaker check → retry with jittered backoff → error classification → deterministic fallback**. A dependency failure can *never* abort the pipeline; the worst case is a *degraded* result that still ships and gets flagged for a human.

The demo proves this with fault injection:

| Scenario | Injected fault | Outcome |
|---|---|---|
| **A — Healthy** | none | Clean run, full output, not degraded |
| **B — Transient blip** | 1 vendor `ECONNRESET` | **Retry recovers** — not degraded, customer never knows |
| **C — Hard outage** | Vendor down (∞) **+** translator offline | Circuit opens → **brakes served from cache, suspension from emergency matrix**; translator → **template fallback**. A complete **$3,266.93** payload still ships and routes to human review |

```
parts sourcing fallback chain:
  live vendor API  ──fail──▶  recent inventory-cache snapshot  ──miss──▶  emergency pricing matrix
       (retry x3)                  (covers fast-movers)            (hard-coded, conservative, +85%)
```

Read the deep-dive: **[docs/RESILIENCE.md](docs/RESILIENCE.md)**.

---

## Architecture

```
                          ┌──────────────────────┐
   InspectionPayload ────▶│  IngestionEngine     │  validate + normalize
                          └──────────┬───────────┘
                                     ▼
                          ┌──────────────────────┐
                          │ TechnicianNoteParser │  shorthand → structured repairs
                          │  (LLM ▸ simulation)  │  fallback: RuleBasedParser
                          └──────────┬───────────┘
                                     ▼
         ┌─────────────┐  ┌──────────────────────┐  ┌──────────────────┐
         │ VendorAPI   │◀─│  PartsUnderwriter    │─▶│ MarginCalculator │
         │ InventoryℂD │  │  + LaborTimeGuide    │  │  + TierConfig    │
         │ EmergencyℙM │  └──────────┬───────────┘  └──────────────────┘
         └─────────────┘             ▼
                          ┌──────────────────────┐
                          │  CustomerTranslator  │  empathetic SMS + web
                          │  AdvisorCheatSheet   │  internal talking points
                          │  (LLM ▸ simulation)  │
                          └──────────┬───────────┘
                                     ▼
                            FinalPayload  ──▶  SMS / Web dispatchers
                                     │
                    (any fallback)   └──▶  HumanReviewQueue (JSONL + in-memory)

  Cross-cutting:  CircuitBreaker · ErrorClassifier · Logger · MetricsCollector
```

Full module-by-module walkthrough: **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

---

## Pricing model (and why it's correct)

Labor is billed at the retail door rate; parts are marked up via cost-banded margins (smaller parts carry higher margin — the industry norm). To keep the orchestrator's single `retail = (parts + labor) × (1 + margin)` formula honest without *double-margining labor*, the `MarginCalculator` returns a **blended** margin:

```
retail        = parts × (1 + partsMargin) + labor      ← the economics we want
blendedMargin = parts × partsMargin / (parts + labor)  ← what we feed the formula
```

So each line carries one auditable margin number while the underlying math stays right. Fleet customers get a volume discount; emergency-priced parts get a margin trim so a degraded run never compounds the customer's bill. See **[docs/DATA_MODELS.md](docs/DATA_MODELS.md)**.

---

## HTTP API

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/healthz` | Liveness probe |
| `GET` | `/metrics` | Counters + histograms (p50/p95) |
| `GET` | `/v1/review-queue` | Jobs flagged for a human |
| `GET` | `/v1/jobs/:id` | Live status of an in-flight job |
| `POST` | `/v1/inspections` | Run an inspection through the pipeline |

`POST /v1/inspections` returns the full `FinalPayload`; invalid input returns `400` with a list of validation errors (the one case the system fails fast on, by design).

---

## Upgrading to a live LLM

The system runs on a **deterministic domain simulation** by default so it works offline with zero setup. To use a real model:

```bash
npm install @anthropic-ai/sdk        # listed as an optional dependency
export ANTHROPIC_API_KEY=sk-ant-...  # defaults to model claude-opus-4-7
node scripts/demo.js                 # now: "LLM backend: live:anthropic(...)"
```

The `LLMClient` (`src/llm/llmClient.js`) lazy-loads the SDK, marks the stable domain system-prompt with `cache_control` for **prompt caching**, and parses structured JSON back. If the key or SDK is absent, `available()` returns `false` and the simulation seamlessly takes over — so the LLM is a genuine *enhancement*, never a hard dependency. When the live LLM errors mid-call, that error flows into the same resilience loop (retry → rule-based fallback).

---

## Project structure

```
shopflow-orchestrator/
├── src/
│   ├── orchestrator.js          ★ the pipeline controller (start here)
│   ├── server.js                  zero-dep HTTP API
│   ├── config.js                  layered config loader
│   ├── ingestion/                 validation + parsing (LLM + rule-based)
│   ├── underwriting/              vendor, labor, margin, tier config
│   ├── translation/               customer + advisor copy (LLM + simulation)
│   ├── resilience/                circuit breaker, classifier, emergency matrix, review queue
│   ├── data/                      VIN decode, CRM, inventory cache (fault-injectable)
│   ├── notifications/             SMS + web dispatchers (Twilio-shaped)
│   ├── llm/                       provider-agnostic LLM transport
│   ├── models/                    canonical data shapes / normalizers
│   └── utils/                     money, ids, logger, metrics, constants, failable
├── tests/                         node:test suites (30 tests, 0 deps)
├── config/                        default / production / staging JSON
├── scripts/                       demo.js + sample-request.json
└── docs/                          ARCHITECTURE · RESILIENCE · DATA_MODELS
```

---

## What this project demonstrates

- **Systems design** — a clean staged pipeline with one-way data flow, dependency injection throughout, and a transport-agnostic core.
- **Production resilience** — circuit breakers, retry/backoff with jitter, error taxonomy, layered fallbacks, graceful degradation, and human-in-the-loop escalation. Nothing here is a toy; it's the [Release It!](https://pragprog.com/titles/mnee2/release-it-second-edition/) stability-patterns playbook.
- **Domain modeling** — realistic automotive parts/labor/margin economics and a shorthand-aware NLP layer that actually parses real technician notes.
- **Pragmatic AI integration** — an LLM that *enhances* rather than *gates*, with prompt caching and a deterministic offline fallback.
- **Testability** — fault injection as a first-class seam, 30 fast deterministic tests, zero external dependencies.
- **Empathy as a feature** — the customer-facing copy is engineered to reduce anxiety, which is literally the company's brand promise.

---

## Testing

```bash
npm test          # 30 tests across money, circuit breaker, classifier, parser, orchestrator
```

Tests are deterministic and offline (they force the simulation backend), and they assert the resilience behavior directly — e.g. *"vendor hard-down still ships a complete payload and routes to human review."*

---

## Notes & assumptions

- The vendor catalog, VIN decoder, and CRM are **realistic simulations** with seeded data for stable demos — each is a single class behind an interface, so swapping in a real integration touches one file.
- Tax is an estimate; the POS system remains the source of truth at the counter.
- Approval links are stateless HMAC tokens; the verifying endpoint is out of scope for this controller-focused project.
- This repository intentionally has **no runtime dependencies** to maximize "clone and run" reviewability. `@anthropic-ai/sdk` is the only (optional) dependency.

---

*Built as a portfolio piece. Licensed MIT.*
