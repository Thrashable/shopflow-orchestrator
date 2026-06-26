# Resilience: the autonomous self-correcting error loop

The brief's hardest requirement:

> Implement an autonomous self-correcting error loop. If the parts cost database or LLM parsing layer throws an error, the system must catch it, fall back to an absolute emergency pricing matrix, and flag it for human review without interrupting the application flow.

This is the design that satisfies it — and generalizes it to *every* fragile dependency, not just two.

## One chokepoint: `_executeWithResilience()`

Every call that can fail goes through a single method in `orchestrator.js`. There is no ad-hoc `try/catch` scattered around the pipeline; failure policy lives in exactly one place.

```
_executeWithResilience({ breaker, attempt, fallback, fallbackReason })
  │
  ├─ if breaker.isOpen():            ── short-circuit ──▶ fallback()   (don't load a known-bad dep)
  │
  ├─ for attemptN in 1..maxRetries:
  │     try:
  │         result = withTimeout(attempt())
  │         breaker.recordSuccess()
  │         return result                                 ◀── success path
  │     catch err:
  │         classification = errorClassifier.classify(err)
  │         breaker.recordFailure(err)
  │         if classification in {permanent, business}: break   (retrying won't help)
  │         if attemptN < maxRetries: sleep(backoffWithJitter(attemptN))
  │
  └─ registerFallback(reason); return fallback()          ◀── degraded path
```

Four mechanisms compose here:

1. **Circuit breaker** — after N consecutive failures the breaker opens and subsequent calls skip straight to the fallback for a cooldown window, then allow one half-open trial. This stops a dead vendor from eating 3 retries × every repair.
2. **Retry with exponential backoff + jitter** — transient blips (a reset socket, a 503) usually clear on the second try. Jitter prevents thundering-herd retries.
3. **Error classification** — `transient` is retried; `permanent` (4xx, validation) and `business` (part discontinued) skip straight to fallback, because retrying a 400 is pure latency.
4. **Deterministic fallback** — every guarded call supplies a fallback that needs no network and cannot fail in the normal case.

## The fallback chains

Each dependency has a *specific* fallback, not a generic one:

| Dependency | Primary | Fallback chain |
|---|---|---|
| **Vendor parts API** | `VendorAPI.quote()` | inventory-cache snapshot → **emergency pricing matrix** (+85%) |
| **Note parser (LLM)** | `TechnicianNoteParser` | conservative `RuleBasedParser` (safety-biased) |
| **Customer translator (LLM)** | `CustomerTranslator` | per-category empathetic template copy |
| **Advisor generator (LLM)** | `AdvisorCheatSheet` | deterministic talking-point generator |
| **VIN decode** | `VehicleService` | minimal `{ class: unknown }` record |
| **CRM profile** | `CustomerProfileService` | `STANDARD`-tier default profile |

The parts chain is two-deep on purpose: a vendor outage is common and usually short, so the cache covers it cheaply; the emergency matrix is the true last resort and is priced conservatively (better to quote high and adjust down at the counter).

## Degraded mode is a contract, not an accident

The moment *any* fallback fires, `_registerFallback()` flips two flags on the job:

```js
ctx.degradedMode = true;
ctx.humanReviewRequired = true;
ctx.fallbacksTriggered.push(reason);   // de-duplicated
```

The customer and advisor **still receive a complete payload** — the web notification even renders a quiet "a team member will follow up" banner — and the job lands in the `HumanReviewQueue` with a priority (`P1` terminal failure … `P4` minor). Degradation is observable, attributable, and asynchronous; it is never a dead end.

## Proof by fault injection

Every simulated dependency extends `Failable`, which adds `injectFailures(n)` — the next `n` calls throw a tagged transient error. This is the seam the demo and tests use to *prove* the loop works.

### Scenario B — a transient blip recovers (no degrade)

```
inject 1 vendor ECONNRESET
  → attempt 1 fails (classified transient) → backoff → attempt 2 succeeds
  → degradedMode = false, fallbacksTriggered = []
```

Evidence from `/metrics`: `partsUnderwriter.source.failure = 1`, `partsUnderwriter.source.success = 3`, `…fallback = 0`. The customer never knew.

### Scenario C — simultaneous hard outages (graceful degrade)

```
inject ∞ vendor ETIMEDOUT  +  ∞ translator ECONNRESET
  → repairs 1-2 exhaust 3 retries each (6 failures) → breaker OPENS
  → repairs 3-4 short-circuit immediately to fallback
  → brakes hit the inventory cache; suspension/steering hit the emergency matrix
  → translator exhausts retries → per-category template copy
  → degradedMode = true, 4 distinct fallback reasons, 2 review items queued
  → a COMPLETE $3,266.93 estimate still ships
```

Evidence: `circuit.vendorAPI.open = 1`, `partsUnderwriter.source.fallback = 2`, `…circuit_open = 2`, `customerTranslator.translate.fallback = 2`. The test `vendor hard-down degrades gracefully but still ships a payload` asserts exactly this.

## Tuning

All knobs live in `config/default.json` (overridable per `NODE_ENV` and via env vars):

| Knob | Default | Effect |
|---|---|---|
| `maxRetries` | 3 | Attempts before fallback |
| `retryBaseDelayMs` / `retryMaxDelayMs` | 250 / 4000 | Backoff envelope |
| `circuitBreakerThreshold` | 5 | Consecutive failures before opening |
| `circuitBreakerCooldownMs` | 60000 | Open → half-open delay |
| `perStageTimeoutMs` | 12000 | Per-attempt + per-stage timeout |
| `flagForReviewThresholdUsd` | 1500 | High-value review trigger |

## What I'd add for true production

- Persist the circuit-breaker state and review queue to a shared store (Redis/Postgres) so they survive restarts and work across instances.
- Replace the in-process retry with a durable queue for the truly-async legs (notification dispatch).
- Emit the metrics to Prometheus and alert on `degraded` rate and breaker-open events.
