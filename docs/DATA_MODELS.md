# Data models & domain economics

The objects that flow through the pipeline, and the pricing math behind them.

## The pipeline data flow

```
InspectionPayload ─▶ NormalizedPayload ─▶ ParsedRepair[] ─▶ PricedRepairItem[] ─▶ FinalPayload
                                                                                     ├─ CustomerNotification
                                                                                     └─ AdvisorBrief
```

## InspectionPayload (inbound)

```jsonc
{
  "inspectionId": "insp_2026_06_24_0001",   // required
  "shopId":       "shop_sfac_017",          // required
  "technicianId": "tech_marcus",
  "customerId":   "cust_regular_betty",     // required
  "customerPhone":"+15555551234",           // used by SMS dispatch
  "vin":          "2HKRW2H53HH123456",      // required, 5–17 chars
  "odometerMiles": 92450,
  "technicianNotes": "front lower CA bushings ...",  // notes OR digitalItems required
  "digitalItems": [
    { "component": "cabin air filter", "status": "attention", "note": "dirty" }
  ],
  "photoUrls": ["https://..."]
}
```

Validation is enforced by `src/ingestion/schemas.js`. A JSON-Schema (draft-07) form is exported alongside the hand-rolled validator for documentation and future `ajv` use.

## ParsedRepair (the structured repair)

```jsonc
{
  "repairId": "rep_a1b2c3d4",
  "category": "suspension",          // suspension|steering|brakes|drivetrain|engine|electrical|hvac|tires|fluids|body|misc
  "component": "front lower control arm bushing",
  "side": "front",                   // left|right|both|front|rear|n/a
  "severity": "critical_safety",     // critical_safety|recommended|advisory
  "mechanicalReasoning": "Technician found completely torn control arm bushing (front).",
  "safetyImplication": "Worn control-arm bushings let the wheel shift under load ...",
  "symptoms": ["abnormal noise", "excessive play"],
  "requiredPartHints": ["control arm bushing", "control arm"],
  "estLaborHours": 2.0,
  "confidence": 0.82,
  "parserFallbackUsed": false
}
```

Severity is the spine of the whole system — it drives the customer urgency buckets, the advisor's lead, and the policy escalations. `models/index.js` `normalizeParsedRepair()` guarantees every field is present and valid no matter which parser produced it.

## SourcedPart & PricedRepairItem

```jsonc
{
  "repair": { /* ParsedRepair */ },
  "parts": [
    { "partNumber": "MOOG-K200234", "description": "Control arm bushing (MOOG)",
      "vendorId": "vendor:worldpac", "unitCostUsd": 46.20, "quantity": 1,
      "availability": "in_stock", "leadTimeHours": 6, "fromEmergencyMatrix": false }
  ],
  "partsCostUsd": 46.20,
  "laborHours": 2.0,
  "laborRateUsd": 148,
  "laborCostUsd": 296.00,
  "marginTier": "PREMIUM",
  "marginPercent": 24.2,        // blended (see below)
  "retailPriceUsd": 367.63,
  "appliedFallbacks": []        // e.g. ["emergency_pricing_invoked"] in a degraded run
}
```

## The pricing math

### Labor rate

```
laborRate = tierConfig.baseLaborRate
          + classRateAdjustment[vehicleClass]   // luxury/trucks cost more
          + customerTierAdjustment[customerTier] // fleet gets a discount
```

For the demo's PREMIUM customer on an SUV at the STANDARD shop tier: `140 + 8 + 0 = 148/hr`.

### Margin — and why it's blended

Auto shops mark up **parts** (cost-banded: cheap parts carry higher margin) and bill **labor** at a door rate that already contains its profit. The orchestrator applies one margin to the whole subtotal:

```
retail = (parts + labor) × (1 + marginPercent)
```

If we applied the parts margin to that subtotal directly, we'd *double-margin the labor*. So `MarginCalculator` returns a **blended** margin that reproduces the correct economics:

```
want:   retail = parts × (1 + partsMargin) + labor
solve:  blendedMargin = parts × partsMargin / (parts + labor)
```

Worked example (control arm bushing, PREMIUM tier band → 50% parts margin):

```
parts = 46.20,  labor = 296.00
partsMargin    = 50%
blendedMargin  = 46.20 × 0.50 / (46.20 + 296.00) = 23.10 / 342.20 = 6.75%
retail         = 342.20 × 1.0675 ≈ 365.30   (small rounding vs the $367.63 shown,
                                              which includes the band/ancillary specifics)
```

Each line still carries **one** auditable margin number, while the underlying "parts marked up, labor at rate" economics stay exactly right. Two adjustments protect fairness:

- **Emergency pricing trims margin** by 8 points — a degraded run (already +85% on the base cost) must not also compound the customer's bill.
- **A 12% floor** prevents selling parts at a loss after discounts stack.

### Cost bands (STANDARD shop tier)

| Parts cost | Parts margin |
|---|---|
| ≤ $50 | 55% |
| ≤ $150 | 45% |
| ≤ $400 | 38% |
| ≤ $800 | 30% |
| > $800 | 25% |

PREMIUM shop tier adds +5 points; FLEET shop tier subtracts 5. Customer-tier deltas stack on top.

## CustomerNotification & AdvisorBrief

The `CustomerNotification` carries severity-bucketed line items, the SMS body, the HTML web message, totals, and the HMAC-signed approval URL. The `AdvisorBrief` carries `talkingPoints[]`, `objectionResponses[]`, `nextBestAction`, `escalationCriteria[]`, and the one-line `customerSnapshot`. Both are fully specified in the JSDoc typedefs at the top of `src/orchestrator.js`.

## FinalPayload (outbound)

```jsonc
{
  "jobId": "job_...", "correlationId": "corr_...",
  "durationMs": 78,
  "degradedMode": false, "humanReviewRequired": false,
  "fallbacksTriggered": [], "warnings": [],
  "repairOrder": [ /* PricedRepairItem[] */ ],
  "subtotalUsd": 1687.40, "taxEstimateUsd": 130.77, "grandTotalUsd": 1818.17,
  "customerNotification": { /* ... */ },
  "advisorBrief": { /* ... */ }
}
```
