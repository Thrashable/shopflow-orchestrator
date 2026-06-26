# Architecture

This document walks the system top-down: the pipeline contract, each stage, and the design decisions behind them.

## Design principles

1. **The orchestrator owns control flow; subsystems own logic.** Every subsystem is a small class with a narrow interface. The orchestrator wires them together and owns *when* things run and *what happens on failure* — but never *how* a margin is computed or a note is parsed. This keeps failure policy in exactly one auditable place.
2. **One-way data flow.** Each stage produces an immutable-ish result stored on a per-job `ctx`. Later stages read earlier results; nothing flows backward.
3. **Dependency injection everywhere.** Every subsystem can be passed into the orchestrator constructor. Defaults are constructed if absent. This is what makes the system testable and fault-injectable without monkey-patching.
4. **The transport is not the system.** `processInspection(payload) → FinalPayload` is the whole API. `server.js` is a thin HTTP adapter; `demo.js` is a thin CLI adapter. Either could be replaced without touching the core.

## The job lifecycle

```
processInspection(payload)
  │
  ├─ create ctx { jobId, correlationId, fallbacksTriggered:[], degradedMode:false, ... }
  ├─ install pipeline watchdog timer
  │
  ├─ Stage 1  INGESTION             → ctx.validatedInput   { normalized, vehicle, customerProfile, repairs }
  ├─ Stage 2  UNDERWRITING          → ctx.pricedRepairOrder [ PricedRepairItem ]
  ├─ Stage 3  CUSTOMER_TRANSLATION  → ctx.customerNotification
  ├─ Stage 4  ADVISOR_CHEAT_SHEET   → ctx.advisorBrief
  ├─ Stage 5  FINALIZE              → FinalPayload (totals, tax, snapshots)
  │
  └─ finally: clear watchdog, drop ctx from the in-flight map
```

Each stage runs through `_runStage()`, which adds a per-stage timeout, structured error context, and metrics. A stage throwing propagates to the top-level `catch`, which records a terminal failure, enqueues it for human review, and rethrows. **Only two things throw out of `processInspection`: invalid input and a genuinely unrecoverable internal error.** Everything else degrades.

## Stage 1 — Ingestion (`src/ingestion/`)

- **`IngestionEngine.validateAndNormalize()`** runs the hand-rolled validator in `schemas.js` and returns a normalized payload (trimmed, uppercased VIN, guaranteed arrays, `receivedAt` stamped). A validation failure throws a `ValidationError` (`code: EINVALID`, `permanent: true`) — deliberately *not* wrapped in a fallback, because bad input should fail loud.
- **Vehicle + customer enrichment** run through the resilience loop (VIN decode and CRM lookup can fail; both have minimal fallbacks).
- **`TechnicianNoteParser.parse()`** is the primary brain. It expands shorthand (`CA → control arm`, `R&P → rack and pinion`), splits the note into clauses, matches each clause against a component lexicon, and scores severity from cue phrases (`"safety hazard"`, `"play"`, `"weeping"`). Orphan cue clauses (a bare `"safety hazard"`) escalate the adjacent repair. With an API key it instead prompts Claude for the same structured output.
- **`RuleBasedParser`** is the conservative fallback — *deliberately sharing no code* with the primary parser, so a bug there can't also break the fallback. It biases toward `recommended` severity and never hides a safety keyword.
- **`_reconcileRepairs()`** folds in any `digitalItems` (structured inspection findings) the parser didn't already cover.

## Stage 2 — Underwriting (`src/underwriting/`)

For each repair:

1. **`PartsUnderwriter.sourceForRepair()`** calls **`VendorAPI.quote()`** for vendor cost lines (happy path only — it lets vendor errors propagate so the orchestrator owns the fallback).
2. On vendor failure, the orchestrator's fallback tries the **`InventoryCache`** (a recent snapshot covering fast-movers), then the **`EmergencyPricingMatrix`** (hard-coded, conservative, marked up 85%).
3. **`MarginCalculator`** resolves the labor rate (`TierConfig` base + vehicle-class + customer-tier adjustments) and the blended margin (see [DATA_MODELS.md](DATA_MODELS.md)).
4. Retail = `(parts + labor) × (1 + margin)`, computed with decimal-safe `Money` math.

High-value estimates that used *any* fallback are flagged for human review here.

## Stage 3 — Customer translation (`src/translation/customerTranslator.js`)

Each repair becomes `{ plainTitle, plainExplanation, safetyExplanation }` in a calm, jargon-free voice. Items are bucketed into **urgent / recommended / advisory**, and the stage renders both an SMS body (with a prioritized truncation strategy that always preserves the approval link) and an HTML web notification. A translator outage falls back to the orchestrator's per-category template copy — the customer still gets a humane, readable message.

## Stage 4 — Advisor cheat sheet (`src/translation/advisorCheatSheet.js`)

Generates internal talking points, objection handling, a next-best-action, and escalation criteria — tuned to mileage, service history, loyalty, and sentiment. **Hard policy escalations** (critical-safety present, estimate ≥ $3,000, fleet customer, emergency pricing used) are appended by the orchestrator *after* generation, because those are policy, not generation — they must never depend on an LLM remembering them.

## Stage 5 — Finalize

Sums the order, estimates tax (jurisdiction simulated), assembles the `FinalPayload`, and enqueues for human review if the job is degraded or high-value-with-fallback.

## Cross-cutting concerns

- **`CircuitBreaker`** (one per fragile dependency) prevents hammering a known-bad service.
- **`ErrorClassifier`** decides retry-vs-fallback.
- **`Logger`** is a structured logger with bound context (`jobId`, `correlationId`) and pretty/JSON modes.
- **`MetricsCollector`** accumulates counters and histograms, exposed at `/metrics`.
- **`HumanReviewQueue`** persists flagged jobs to JSONL and mirrors them in memory.

## Why these boundaries

The seams are drawn where **failure** and **change** happen. The vendor API, the LLM, the VIN decoder, and the CRM are the things that go down in production and the things you swap for real integrations — so each is isolated behind a one-method interface with a fault-injection seam (`Failable`). The pricing rules and copy voice are the things that change with business policy — so they live in data tables (`tierConfig.js`, the lexicons) rather than scattered through control flow.
