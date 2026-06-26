'use strict';

/**
 * customerTranslator.js — turns a mechanical repair into customer-friendly copy.
 *
 * Output per repair: { plainTitle, plainExplanation, safetyExplanation } in a
 * calm, transparent, jargon-free voice — the "stress free" promise made literal.
 * It explains WHAT, WHY it matters, and the SAFETY stake, referencing the
 * customer's actual vehicle.
 *
 * LLM backend when a key is present; otherwise a deterministic empathetic
 * template engine. Extends Failable so the resilience demo can knock the
 * translator offline and prove the orchestrator's template fallback still ships
 * a complete, humane message.
 */

const { Failable } = require('../utils/failable');
const { LLMClient } = require('../llm/llmClient');
const { REPAIR_SEVERITY, REPAIR_CATEGORY } = require('../utils/constants');

/** Per-category plain-language knowledge for the simulation path. */
const CATEGORY_COPY = {
  [REPAIR_CATEGORY.SUSPENSION]: {
    friendly: 'suspension',
    plainName: (c) => c.replace(/\bcontrol arm\b/i, 'control arm (the part that holds your wheel in place)'),
    why: 'It keeps your wheels properly connected and your ride stable and predictable.',
    feel: 'You might notice clunking over bumps, uneven tire wear, or the car wandering a little.'
  },
  [REPAIR_CATEGORY.STEERING]: {
    friendly: 'steering',
    plainName: (c) => c.replace(/rack and pinion/i, 'steering rack (the heart of your steering)'),
    why: 'It is what lets you steer smoothly and confidently.',
    feel: 'You might feel looseness in the wheel, hear a whine when turning, or see a fluid spot on the driveway.'
  },
  [REPAIR_CATEGORY.BRAKES]: {
    friendly: 'braking system',
    plainName: (c) => c,
    why: 'It is what stops your car — the most important safety system you have.',
    feel: 'You might hear squealing or grinding, feel a vibration, or notice it takes longer to stop.'
  },
  [REPAIR_CATEGORY.DRIVETRAIN]: {
    friendly: 'drivetrain',
    plainName: (c) => c,
    why: 'It delivers power from the engine to the wheels.',
    feel: 'You might hear clicking when turning or feel a vibration as you accelerate.'
  },
  [REPAIR_CATEGORY.ENGINE]: {
    friendly: 'engine',
    plainName: (c) => c,
    why: 'It keeps your engine running cool and reliable.',
    feel: 'You might see the temperature climb, smell coolant, or notice a leak.'
  },
  [REPAIR_CATEGORY.ELECTRICAL]: {
    friendly: 'electrical system',
    plainName: (c) => c,
    why: 'It keeps your car starting reliably and your battery charged.',
    feel: 'You might notice slow starts, dimming lights, or a warning on the dash.'
  },
  [REPAIR_CATEGORY.HVAC]: {
    friendly: 'climate system',
    plainName: (c) => c,
    why: 'It keeps you comfortable and — just as importantly — defogs your windshield for clear visibility.',
    feel: 'You might notice weak airflow or air that will not cool or heat.'
  },
  [REPAIR_CATEGORY.TIRES]: {
    friendly: 'tires',
    plainName: (c) => c,
    why: 'Your tires are the only thing connecting your car to the road.',
    feel: 'You might feel reduced grip in the rain or see uneven tread wear.'
  },
  [REPAIR_CATEGORY.FLUIDS]: {
    friendly: 'fluids',
    plainName: (c) => c,
    why: 'Clean fluids protect the expensive systems they cool and lubricate.',
    feel: 'This is preventive — usually nothing you would feel yet, which is exactly why catching it now is smart.'
  },
  [REPAIR_CATEGORY.BODY]: {
    friendly: 'body',
    plainName: (c) => c,
    why: 'Beyond appearance, it protects against corrosion and keeps panels safe.',
    feel: 'You might notice it visually or hear wind noise.'
  },
  [REPAIR_CATEGORY.MISC]: {
    friendly: 'vehicle',
    plainName: (c) => c,
    why: 'Our technician flagged it as worth your attention.',
    feel: 'Our advisor can walk you through exactly what they saw.'
  }
};

const LLM_SYSTEM_PROMPT = `You are a warm, trustworthy service advisor at "Stress Free Auto Care". You translate one mechanical repair into reassuring, jargon-free language a worried customer can understand.

Voice: calm, honest, never alarmist, never pushy. Explain WHAT it is in plain words, WHY it matters, and the SAFETY stake if relevant. Reference the customer's specific vehicle. Two to three short sentences max per field.

Return ONLY a JSON object: { "plainTitle": string, "plainExplanation": string, "safetyExplanation": string }.`;

class CustomerTranslator extends Failable {
  constructor(opts = {}) {
    super(opts);
    this.llm = opts.llm || new LLMClient({ logger: opts.logger });
  }

  /**
   * @param {Object} params
   * @param {import('../models').ParsedRepair} params.repair
   * @param {number} params.priceUsd
   * @param {Object} params.vehicle
   * @param {Object} params.customerProfile
   * @returns {Promise<{plainTitle:string, plainExplanation:string, safetyExplanation:string}>}
   */
  async translateRepair({ repair, priceUsd, vehicle, customerProfile }) {
    await this.simulateLatency();
    this.maybeFail('customerTranslator.translateRepair');

    if (this.llm.available()) {
      return this._llmTranslate({ repair, priceUsd, vehicle, customerProfile });
    }
    return this._simulate({ repair, vehicle });
  }

  /** @private */
  async _llmTranslate({ repair, priceUsd, vehicle, customerProfile }) {
    const v = vehicleLabel(vehicle);
    const { data } = await this.llm.completeJson({
      system: LLM_SYSTEM_PROMPT,
      user: [
        `Vehicle: ${v}`,
        `Customer sentiment: ${customerProfile && customerProfile.sentiment}`,
        `Repair: ${repair.component} (${repair.category})`,
        `Severity: ${repair.severity}`,
        `Technician reasoning: ${repair.mechanicalReasoning}`,
        `Safety implication: ${repair.safetyImplication}`,
        `Symptoms: ${(repair.symptoms || []).join(', ') || 'none noted'}`,
        `Price: $${priceUsd}`
      ].join('\n'),
      maxTokens: 600,
      label: 'translate'
    });
    return {
      plainTitle: String(data.plainTitle || titleFor(repair, vehicle)),
      plainExplanation: String(data.plainExplanation || ''),
      safetyExplanation: String(data.safetyExplanation || '')
    };
  }

  /** @private — deterministic empathetic copy. */
  _simulate({ repair, vehicle }) {
    const copy = CATEGORY_COPY[repair.category] || CATEGORY_COPY[REPAIR_CATEGORY.MISC];
    const v = vehicleLabel(vehicle);
    const plainName = copy.plainName(repair.component);

    const plainTitle = titleFor(repair, vehicle);

    const opener = repair.severity === REPAIR_SEVERITY.CRITICAL_SAFETY
      ? `During your ${v}'s inspection, our technician found a safety issue with the ${plainName}.`
      : repair.severity === REPAIR_SEVERITY.RECOMMENDED
        ? `During your ${v}'s inspection, we found that the ${plainName} is wearing out and should be taken care of soon.`
        : `During your ${v}'s inspection, we noticed the ${plainName} is starting to wear — nothing urgent, just something to keep on your radar.`;

    const plainExplanation = `${opener} ${capitalize(copy.why)} ${copy.feel}`.replace(/\s+/g, ' ').trim();

    const safetyExplanation = safetyLine(repair);

    return { plainTitle, plainExplanation, safetyExplanation };
  }
}

function titleFor(repair, vehicle) {
  const sideLabel = repair.side && repair.side !== 'n/a' ? ` — ${repair.side}` : '';
  const base = repair.component.replace(/\b\w/g, (m) => m.toUpperCase());
  return `${base}${sideLabel}`;
}

function safetyLine(repair) {
  if (repair.severity === REPAIR_SEVERITY.CRITICAL_SAFETY) {
    return `This one affects your safety on the road, so we recommend taking care of it before your next drive. ${repair.safetyImplication}`;
  }
  if (repair.severity === REPAIR_SEVERITY.RECOMMENDED) {
    return `It is not an emergency today, but addressing it soon prevents a bigger, costlier problem later. ${repair.safetyImplication}`;
  }
  return 'No action needed right now — we will keep an eye on it together at your next visit.';
}

function vehicleLabel(vehicle) {
  if (vehicle && vehicle.year && vehicle.make) {
    return `${vehicle.year} ${vehicle.make} ${vehicle.model || ''}`.trim();
  }
  return 'vehicle';
}

function capitalize(s) {
  if (!s) return s;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

module.exports = { CustomerTranslator };
