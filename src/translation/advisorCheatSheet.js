'use strict';

/**
 * advisorCheatSheet.js — internal front-desk briefing generator.
 *
 * Produces the talking points and objection-handling the service advisor uses
 * on the phone, tuned to the vehicle's mileage + service history and the
 * customer's loyalty/sentiment/tier. This is the asset that turns a nervous
 * "let me think about it" into an informed approval.
 *
 * Output: { talkingPoints[], objectionResponses[], nextBestAction,
 *           escalationCriteria[] }. The orchestrator appends hard policy
 * escalations and the customer snapshot afterward.
 *
 * LLM backend when available; deterministic generator otherwise. Extends
 * Failable for the resilience demo.
 */

const { Failable } = require('../utils/failable');
const { LLMClient } = require('../llm/llmClient');
const Money = require('../utils/money');
const { REPAIR_SEVERITY, CUSTOMER_TIER, SENTIMENT } = require('../utils/constants');

const LLM_SYSTEM_PROMPT = `You are a top-performing automotive service manager coaching a front-desk advisor before they call a customer about needed repairs.

Produce a JSON object:
{
  "talkingPoints": [ { "repairId": string, "hook": string, "technicalBacking": string, "costJustification": string } ],
  "objectionResponses": [ { "objection": string, "response": string, "supportingEvidence": string } ],
  "nextBestAction": string,
  "escalationCriteria": [ string ]
}

Be specific to the vehicle mileage, service history, and customer profile provided. Honest and consultative — never high-pressure. Lead with safety. Return ONLY the JSON.`;

class AdvisorCheatSheetGenerator extends Failable {
  constructor(opts = {}) {
    super(opts);
    this.llm = opts.llm || new LLMClient({ logger: opts.logger });
  }

  /**
   * @param {Object} params
   * @param {Object} params.vehicle
   * @param {Object} params.customerProfile
   * @param {number} params.odometerMiles
   * @param {Array<Object>} params.pricedItems
   * @param {boolean} [params.degradedMode]
   * @param {Array<string>} [params.fallbacksTriggered]
   * @returns {Promise<Object>}
   */
  async generate(params) {
    await this.simulateLatency();
    this.maybeFail('advisorCheatSheet.generate');

    if (this.llm.available()) {
      return this._llmGenerate(params);
    }
    return this._simulate(params);
  }

  /** @private */
  async _llmGenerate({ vehicle, customerProfile, odometerMiles, pricedItems }) {
    const itemsText = pricedItems.map((i) => (
      `- ${i.repair.component} [${i.repair.severity}] ${Money.format(i.retailPriceUsd)} ` +
      `(parts ${Money.format(i.partsCostUsd)}, ${i.laborHours}h labor)`
    )).join('\n');
    const histText = (vehicle.serviceHistory || [])
      .map((h) => `${h.date} @ ${h.mileage} mi: ${h.service}`).join('; ') || 'none on file';

    const { data } = await this.llm.completeJson({
      system: LLM_SYSTEM_PROMPT,
      user: [
        `Vehicle: ${vehicleLabel(vehicle)} @ ${fmtMiles(odometerMiles)} miles`,
        `Service history: ${histText}`,
        `Customer: tier ${customerProfile.tier}, ${customerProfile.loyaltyYears}y loyal, ` +
          `LTV ${Money.format(customerProfile.lifetimeValueUsd)}, sentiment ${customerProfile.sentiment}`,
        `Repairs:\n${itemsText}`
      ].join('\n'),
      maxTokens: 1600,
      thinking: true,
      label: 'advisor'
    });

    return {
      talkingPoints: Array.isArray(data.talkingPoints) ? data.talkingPoints : [],
      objectionResponses: Array.isArray(data.objectionResponses) ? data.objectionResponses : [],
      nextBestAction: String(data.nextBestAction || ''),
      escalationCriteria: Array.isArray(data.escalationCriteria) ? data.escalationCriteria : []
    };
  }

  /** @private — deterministic, context-aware advisor brief. */
  _simulate({ vehicle, customerProfile, odometerMiles, pricedItems }) {
    const miles = Number(odometerMiles) || 0;
    const v = vehicleLabel(vehicle);

    const talkingPoints = pricedItems.map((item) => {
      const r = item.repair;
      const hook = this._hook(r, v, miles);
      const mileageContext = mileageFraming(r, miles);
      return {
        repairId: r.repairId,
        hook,
        technicalBacking:
          `${capitalize(r.mechanicalReasoning)} ${mileageContext}`.replace(/\s+/g, ' ').trim(),
        costJustification:
          `${Money.format(item.retailPriceUsd)} all-in: parts ${Money.format(item.partsCostUsd)}, ` +
          `${item.laborHours.toFixed(1)}h labor at ${Money.format(item.laborRateUsd)}/hr. ` +
          `${valueFraming(r)}`
      };
    });

    const total = pricedItems.reduce((s, i) => Money.add(s, i.retailPriceUsd), 0);
    const criticalItems = pricedItems.filter(
      (i) => i.repair.severity === REPAIR_SEVERITY.CRITICAL_SAFETY
    );

    const objectionResponses = this._objections({
      customerProfile, pricedItems, criticalItems, total
    });

    const nextBestAction = this._nextBestAction({ customerProfile, total, criticalItems });

    const escalationCriteria = [];
    if (customerProfile.sentiment === SENTIMENT.NEGATIVE) {
      escalationCriteria.push('Customer has prior negative sentiment — lead with the itemized breakdown and offer the manager.');
    }
    if (criticalItems.length > 0) {
      escalationCriteria.push('Critical-safety item present — get an explicit approve/decline on record.');
    }

    return { talkingPoints, objectionResponses, nextBestAction, escalationCriteria };
  }

  /** @private */
  _hook(repair, v, miles) {
    const milesPhrase = miles ? `at ${fmtMiles(miles)} miles` : 'at current mileage';
    if (repair.severity === REPAIR_SEVERITY.CRITICAL_SAFETY) {
      return `"I want to start with the most important thing we found on your ${v} ${milesPhrase} — ` +
        `the ${repair.component}. It's a safety item, so I'd feel bad not telling you directly."`;
    }
    if (repair.severity === REPAIR_SEVERITY.RECOMMENDED) {
      return `"Your ${v} is at ${fmtMiles(miles)} miles and the ${repair.component} is wearing out — ` +
        `catching it now is a lot cheaper than waiting for it to fail."`;
    }
    return `"One more thing to keep on your radar on the ${v} — the ${repair.component}. ` +
      `Not urgent, just want you informed."`;
  }

  /** @private */
  _objections({ customerProfile, pricedItems, criticalItems, total }) {
    const loyaltyEvidence = customerProfile.loyaltyYears
      ? `${customerProfile.loyaltyYears}-year customer, lifetime value ${Money.format(customerProfile.lifetimeValueUsd)} — protect the relationship.`
      : 'Newer customer — this call sets the tone for the relationship.';

    const safetyEvidence = criticalItems.length
      ? criticalItems.map((i) => `${i.repair.component}: ${i.repair.safetyImplication}`).join(' ')
      : 'No critical-safety items today — be honest that the rest can be scheduled.';

    return [
      {
        objection: '"That\'s more than I expected / I can\'t afford all of it right now."',
        response:
          'Totally understand. Let\'s split it into what keeps you safe today versus what we can schedule. ' +
          'We can do the safety items now and build a plan for the rest, and we have 6-month financing if it helps.',
        supportingEvidence:
          `Safety-first total is ${Money.format(criticalSum(pricedItems))} of the ${Money.format(total)} estimate. ${loyaltyEvidence}`
      },
      {
        objection: '"How do I know I really need this?"',
        response:
          'Great question — I\'d ask the same. Our technician documented it with photos, and I\'ll text them to you ' +
          'so you can see exactly what they saw. You\'re welcome to a second opinion with that documentation.',
        supportingEvidence: 'Inspection photos + technician notes are attached to the RO and shareable.'
      },
      {
        objection: '"My car drives fine, can it wait?"',
        response:
          'It often does drive fine right up until it doesn\'t — that\'s the tricky part with these. ' +
          'The technician caught it early, which is the best-case scenario for your wallet and your safety.',
        supportingEvidence: safetyEvidence
      }
    ];
  }

  /** @private */
  _nextBestAction({ customerProfile, total, criticalItems }) {
    if (criticalItems.length > 0) {
      return 'Lead with the safety item and get an explicit yes/no on it first; bundle the rest as a planned follow-up.';
    }
    if (customerProfile.tier === CUSTOMER_TIER.FLEET) {
      return 'Send the approval link to the fleet manager with the PO field; emphasize minimized downtime.';
    }
    if (total > 1500) {
      return 'Offer financing up front and present the estimate in priority tiers, not as one lump sum.';
    }
    return 'Quote in full and ask which items they\'d like to approve today.';
  }
}

function criticalSum(pricedItems) {
  return pricedItems
    .filter((i) => i.repair.severity === REPAIR_SEVERITY.CRITICAL_SAFETY)
    .reduce((s, i) => Money.add(s, i.retailPriceUsd), 0);
}

function mileageFraming(repair, miles) {
  if (!miles) return '';
  if (miles > 90_000) return `At ${fmtMiles(miles)} miles this is squarely in normal wear-and-tear territory.`;
  if (miles > 60_000) return `At ${fmtMiles(miles)} miles this is a common, expected service item.`;
  if (miles < 40_000) return `At only ${fmtMiles(miles)} miles this is earlier than typical — worth documenting in case it's a warranty/defect angle.`;
  return `At ${fmtMiles(miles)} miles this is reasonable timing for this component.`;
}

function valueFraming(repair) {
  if (repair.severity === REPAIR_SEVERITY.CRITICAL_SAFETY) {
    return 'Frame as protecting the family, not as an upsell.';
  }
  if (repair.severity === REPAIR_SEVERITY.RECOMMENDED) {
    return 'Frame as preventing a larger future repair.';
  }
  return 'Frame as informational; no pressure.';
}

function vehicleLabel(vehicle) {
  if (vehicle && vehicle.year && vehicle.make) {
    return `${vehicle.year} ${vehicle.make} ${vehicle.model || ''}`.trim();
  }
  return 'vehicle';
}

function fmtMiles(miles) {
  return Number(miles || 0).toLocaleString('en-US');
}

function capitalize(s) {
  if (!s) return s;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

module.exports = { AdvisorCheatSheetGenerator };
