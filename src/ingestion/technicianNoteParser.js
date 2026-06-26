'use strict';

/**
 * technicianNoteParser.js — the system's primary "brain".
 *
 * Turns dense mechanical shorthand into structured ParsedRepair objects:
 *
 *   "front lower CA bushings completely torn, play in ball joint, safety
 *    hazard; rack & pinion weeping fluid"
 *      ->  [ control arm bushing (suspension, recommended),
 *            ball joint (suspension, critical_safety),
 *            rack and pinion (steering, recommended) ]
 *
 * Two backends, same output contract:
 *   - LLM backend (when ANTHROPIC_API_KEY is set): prompts Claude for a strict
 *     JSON extraction. Used as the primary brain in production.
 *   - Simulated backend (default, zero-dependency): a deterministic domain NLP
 *     engine — shorthand expansion + a component lexicon + severity cue
 *     scoring. Good enough to drive the whole pipeline offline.
 *
 * If the chosen backend throws, the orchestrator's resilience loop falls back
 * to the conservative RuleBasedParser. This class extends Failable so the
 * resilience demo can simulate "LLM parsing layer threw".
 */

const { Failable } = require('../utils/failable');
const { LLMClient } = require('../llm/llmClient');
const { normalizeParsedRepair } = require('../models');
const { REPAIR_SEVERITY, REPAIR_CATEGORY, SHORTHAND } = require('../utils/constants');

const SEVERITY_RANK = {
  [REPAIR_SEVERITY.ADVISORY]: 1,
  [REPAIR_SEVERITY.RECOMMENDED]: 2,
  [REPAIR_SEVERITY.CRITICAL_SAFETY]: 3
};

/**
 * Component lexicon. Order matters — more specific patterns first (e.g.
 * "control arm bushing" before "control arm"). `safetyCritical` means "play"
 * or wear here implies a loss-of-control risk and floors the severity at
 * recommended (and at critical when a hard cue is present).
 */
const LEXICON = [
  {
    match: /control arm bushing/, base: 'control arm bushing', category: REPAIR_CATEGORY.SUSPENSION,
    partHints: ['control arm bushing', 'control arm'], baseLaborHours: 2.0, safetyCritical: true,
    safety: 'Worn control-arm bushings let the wheel shift under load, causing unstable handling and rapid, uneven tire wear.'
  },
  {
    match: /control arm/, base: 'control arm', category: REPAIR_CATEGORY.SUSPENSION,
    partHints: ['control arm assembly'], baseLaborHours: 2.5, safetyCritical: true,
    safety: 'A failing control arm compromises wheel alignment and can cause loss of steering control.'
  },
  {
    match: /ball joint/, base: 'ball joint', category: REPAIR_CATEGORY.SUSPENSION,
    partHints: ['ball joint'], baseLaborHours: 1.5, safetyCritical: true,
    safety: 'A ball joint with play can separate, dropping the suspension and causing immediate loss of vehicle control.'
  },
  {
    match: /rack (and|&) pinion|steering rack/, base: 'rack and pinion', category: REPAIR_CATEGORY.STEERING,
    partHints: ['rack and pinion assembly', 'steering rack'], baseLaborHours: 3.5, safetyCritical: true,
    safety: 'A leaking steering rack loses hydraulic assist and can fail, making the vehicle hard or impossible to steer.'
  },
  {
    match: /tie rod/, base: 'tie rod end', category: REPAIR_CATEGORY.STEERING,
    partHints: ['tie rod end'], baseLaborHours: 1.0, safetyCritical: true,
    safety: 'A worn tie rod end can disconnect the steering linkage, causing sudden loss of steering.'
  },
  {
    match: /wheel bearing|hub bearing|hub assembly/, base: 'wheel bearing', category: REPAIR_CATEGORY.SUSPENSION,
    partHints: ['wheel bearing', 'hub assembly'], baseLaborHours: 1.8, safetyCritical: true,
    safety: 'A failing wheel bearing can seize or allow the wheel to wobble, risking a wheel-off event.'
  },
  {
    match: /sway bar|stabilizer/, base: 'sway bar link', category: REPAIR_CATEGORY.SUSPENSION,
    partHints: ['sway bar link', 'stabilizer link'], baseLaborHours: 1.0, safetyCritical: false,
    safety: 'Worn sway-bar links reduce stability in corners and cause clunking over bumps.'
  },
  {
    match: /strut|shock/, base: 'strut/shock', category: REPAIR_CATEGORY.SUSPENSION,
    partHints: ['strut assembly', 'shock absorber'], baseLaborHours: 2.0, safetyCritical: false,
    safety: 'Worn struts increase stopping distance and reduce control on rough roads.'
  },
  {
    match: /brake pad|pads?\b/, base: 'brake pads', category: REPAIR_CATEGORY.BRAKES,
    partHints: ['brake pad set'], baseLaborHours: 1.2, safetyCritical: true,
    safety: 'Worn brake pads increase stopping distance and can damage the rotors if ignored.'
  },
  {
    match: /rotor/, base: 'brake rotor', category: REPAIR_CATEGORY.BRAKES,
    partHints: ['brake rotor'], baseLaborHours: 1.2, safetyCritical: true,
    safety: 'Warped or worn rotors cause vibration under braking and reduce braking effectiveness.'
  },
  {
    match: /caliper/, base: 'brake caliper', category: REPAIR_CATEGORY.BRAKES,
    partHints: ['brake caliper'], baseLaborHours: 1.5, safetyCritical: true,
    safety: 'A sticking or leaking caliper causes uneven braking and can pull the vehicle to one side.'
  },
  {
    match: /\bbrake/, base: 'brake service', category: REPAIR_CATEGORY.BRAKES,
    partHints: ['brake components'], baseLaborHours: 1.5, safetyCritical: true,
    safety: 'Brake wear directly affects how quickly the vehicle can stop in an emergency.'
  },
  {
    match: /water pump/, base: 'water pump', category: REPAIR_CATEGORY.ENGINE,
    partHints: ['water pump', 'coolant'], baseLaborHours: 2.5, safetyCritical: false,
    safety: 'A failing water pump leads to overheating and severe engine damage if not addressed.'
  },
  {
    match: /radiator/, base: 'radiator', category: REPAIR_CATEGORY.ENGINE,
    partHints: ['radiator', 'coolant'], baseLaborHours: 2.0, safetyCritical: false,
    safety: 'A leaking radiator causes overheating, which can warp the cylinder head and total the engine.'
  },
  {
    match: /alternator/, base: 'alternator', category: REPAIR_CATEGORY.ELECTRICAL,
    partHints: ['alternator'], baseLaborHours: 1.5, safetyCritical: false,
    safety: 'A failing alternator will eventually leave the vehicle unable to start or run.'
  },
  {
    match: /starter/, base: 'starter motor', category: REPAIR_CATEGORY.ELECTRICAL,
    partHints: ['starter motor'], baseLaborHours: 1.5, safetyCritical: false,
    safety: 'A failing starter will intermittently then permanently prevent the vehicle from starting.'
  },
  {
    match: /battery/, base: 'battery', category: REPAIR_CATEGORY.ELECTRICAL,
    partHints: ['battery'], baseLaborHours: 0.5, safetyCritical: false,
    safety: 'A weak battery can leave you stranded, especially in cold weather.'
  },
  {
    match: /cv axle|cv joint|cv boot|half.?shaft/, base: 'CV axle', category: REPAIR_CATEGORY.DRIVETRAIN,
    partHints: ['CV axle', 'CV boot'], baseLaborHours: 2.0, safetyCritical: false,
    safety: 'A torn CV boot leads to joint failure and loss of power to the wheel.'
  },
  {
    match: /transmission|trans\b/, base: 'transmission service', category: REPAIR_CATEGORY.DRIVETRAIN,
    partHints: ['transmission fluid', 'transmission'], baseLaborHours: 2.0, safetyCritical: false,
    safety: 'Neglected transmission issues escalate into a complete, costly transmission failure.'
  },
  {
    match: /timing belt|timing chain/, base: 'timing belt', category: REPAIR_CATEGORY.ENGINE,
    partHints: ['timing belt kit'], baseLaborHours: 4.0, safetyCritical: false,
    safety: 'A snapped timing belt can destroy an interference engine instantly.'
  },
  {
    match: /serpentine|drive belt/, base: 'serpentine belt', category: REPAIR_CATEGORY.ENGINE,
    partHints: ['serpentine belt'], baseLaborHours: 0.8, safetyCritical: false,
    safety: 'A failed serpentine belt kills the charging, cooling, and power-steering systems at once.'
  },
  {
    match: /spark plug|ignition coil/, base: 'spark plugs', category: REPAIR_CATEGORY.ENGINE,
    partHints: ['spark plugs', 'ignition coil'], baseLaborHours: 1.0, safetyCritical: false,
    safety: 'Worn plugs cause misfires, poor fuel economy, and can damage the catalytic converter.'
  },
  {
    match: /oil (leak|pan|gasket)|valve cover/, base: 'oil leak', category: REPAIR_CATEGORY.ENGINE,
    partHints: ['gasket', 'seal'], baseLaborHours: 1.5, safetyCritical: false,
    safety: 'An oil leak risks low oil level and engine damage, and can be a fire hazard near hot components.'
  },
  {
    match: /coolant|antifreeze/, base: 'coolant service', category: REPAIR_CATEGORY.FLUIDS,
    partHints: ['coolant'], baseLaborHours: 1.0, safetyCritical: false,
    safety: 'Low or old coolant leads to overheating and corrosion in the cooling system.'
  },
  {
    match: /\btire|tread/, base: 'tire', category: REPAIR_CATEGORY.TIRES,
    partHints: ['tire'], baseLaborHours: 0.5, safetyCritical: true,
    safety: 'Tire condition is the single biggest factor in stopping distance and wet-weather traction.'
  },
  {
    match: /\ba\/?c\b|air condition|compressor/, base: 'A/C compressor', category: REPAIR_CATEGORY.HVAC,
    partHints: ['A/C compressor'], baseLaborHours: 2.5, safetyCritical: false,
    safety: 'A/C also drives windshield defogging — important for visibility and safety.'
  }
];

/** Severity cue lexicon: phrase -> severity it implies. */
const SEVERITY_CUES = [
  { match: /safety hazard|unsafe|dangerous|will fail|about to fail|metal to metal|separating|loss of control|won'?t stop|no brakes/, severity: REPAIR_SEVERITY.CRITICAL_SAFETY },
  { match: /\bbroken\b|cracked|seized|shredded|completely (gone|worn|torn)|severe/, severity: REPAIR_SEVERITY.CRITICAL_SAFETY },
  { match: /\bplay\b|excessive movement|loose/, severity: REPAIR_SEVERITY.RECOMMENDED },
  { match: /torn|worn|leaking|weeping|seeping|\bleak\b|grinding|warped|noisy|corroded|low\b|soft pedal|pulsation/, severity: REPAIR_SEVERITY.RECOMMENDED },
  { match: /monitor|slight|minor|beginning|starting to|recommend|suggest|keep an eye|trace|weather check|near (the )?limit/, severity: REPAIR_SEVERITY.ADVISORY }
];

const POSITION_TOKENS = ['left', 'right', 'front', 'rear', 'upper', 'lower', 'inner', 'outer'];

/** System prompt for the real-LLM backend (stable -> cacheable). */
const LLM_SYSTEM_PROMPT = `You are a master automotive technician and service writer. You convert a technician's shorthand inspection note into structured repair line items.

Return ONLY a JSON array. Each element MUST be an object with these fields:
- category: one of ["suspension","steering","brakes","drivetrain","engine","electrical","hvac","tires","fluids","body","misc"]
- component: a precise human-readable component name (expand shorthand: CA=control arm, R&P=rack and pinion, etc.)
- side: one of ["left","right","both","front","rear","n/a"]
- severity: one of ["critical_safety","recommended","advisory"] — critical_safety only for immediate loss-of-control/stop risks
- mechanicalReasoning: one sentence, technician-to-technician, on what is wrong
- safetyImplication: one sentence on what happens if it is ignored
- symptoms: array of short observable symptom strings (may be empty)
- requiredPartHints: array of short part descriptors used to source parts
- estLaborHours: a realistic number
- confidence: 0..1

Do not include any prose outside the JSON array.`;

class TechnicianNoteParser extends Failable {
  /**
   * @param {Object} [opts]
   * @param {import('../utils/logger').Logger} [opts.logger]
   * @param {LLMClient} [opts.llm]
   */
  constructor(opts = {}) {
    super(opts);
    this.llm = opts.llm || new LLMClient({ logger: opts.logger });
  }

  /**
   * @param {Object} params
   * @param {string} params.notes
   * @param {Array<Object>} [params.digitalItems]
   * @param {Object} params.vehicle
   * @returns {Promise<Array<import('../models').ParsedRepair>>}
   */
  async parse({ notes, digitalItems, vehicle }) {
    await this.simulateLatency();
    // Represents "the LLM parsing layer threw" for the resilience demo.
    this.maybeFail('technicianNoteParser.parse');

    if (this.llm.available()) {
      return this._llmParse({ notes, vehicle });
    }
    return this._simulatedParse(notes, vehicle);
  }

  /**
   * Real-LLM extraction path.
   * @private
   */
  async _llmParse({ notes, vehicle }) {
    const vehicleLine = vehicle && vehicle.year
      ? `${vehicle.year} ${vehicle.make} ${vehicle.model} (class: ${vehicle.class})`
      : 'unknown vehicle';
    const { data } = await this.llm.completeJson({
      system: LLM_SYSTEM_PROMPT,
      user: `Vehicle: ${vehicleLine}\n\nTechnician note:\n"""${notes}"""`,
      maxTokens: 2048,
      thinking: true,
      label: 'parse'
    });
    const arr = Array.isArray(data) ? data : (data.repairs || data.items || []);
    if (this.logger) this.logger.info('parser.llm.extracted', { count: arr.length });
    return arr.map((r) => normalizeParsedRepair({ ...r, parserFallbackUsed: false }));
  }

  /**
   * Deterministic domain-NLP extraction path (default, no dependencies).
   * @private
   */
  _simulatedParse(notes, vehicle) {
    const expanded = expandShorthand(String(notes || ''));
    const clauses = splitClauses(expanded);
    const repairs = [];
    let pendingEscalation = null; // severity from an orphan cue clause

    for (const clause of clauses) {
      const entry = matchComponent(clause);
      const { severity: cueSeverity, cue } = detectSeverity(clause);

      if (!entry) {
        // No component in this clause. If it carries a strong severity cue
        // (e.g. "safety hazard"), apply it to the previous repair, or stash it
        // for the next one.
        if (cueSeverity && rank(cueSeverity) >= rank(REPAIR_SEVERITY.RECOMMENDED)) {
          if (repairs.length > 0) {
            escalate(repairs[repairs.length - 1], cueSeverity, cue);
          } else {
            pendingEscalation = cueSeverity;
          }
        }
        continue;
      }

      const position = detectPosition(clause);
      const side = positionToSide(position);
      const component = position.length
        ? `${position.join(' ')} ${entry.base}`
        : entry.base;

      // Resolve severity: explicit cue, else a sensible default for the part.
      let severity = cueSeverity || defaultSeverityFor(entry);
      if (entry.safetyCritical && /\bplay\b|broken|cracked|separating/.test(clause)) {
        severity = REPAIR_SEVERITY.CRITICAL_SAFETY;
      }
      if (entry.safetyCritical) {
        severity = maxSeverity(severity, REPAIR_SEVERITY.RECOMMENDED);
      }
      if (pendingEscalation) {
        severity = maxSeverity(severity, pendingEscalation);
        pendingEscalation = null;
      }

      const condition = cue || extractCondition(clause) || 'worn';
      const repair = normalizeParsedRepair({
        category: entry.category,
        component,
        side,
        severity,
        mechanicalReasoning: `Technician found ${condition} ${entry.base}${side !== 'n/a' ? ` (${side})` : ''}.`,
        safetyImplication: entry.safety,
        symptoms: symptomsFor(entry, clause),
        requiredPartHints: entry.partHints.slice(),
        estLaborHours: entry.baseLaborHours,
        confidence: 0.82,
        parserFallbackUsed: false
      });
      repairs.push(repair);
    }

    if (this.logger) {
      this.logger.info('parser.simulated.extracted', {
        count: repairs.length,
        components: repairs.map((r) => r.component)
      });
    }
    return repairs;
  }
}

// --- helpers ---------------------------------------------------------------

function expandShorthand(text) {
  let out = ` ${text.toLowerCase()} `;
  // Replace longest keys first to avoid partial clobbering.
  const keys = Object.keys(SHORTHAND).sort((a, b) => b.length - a.length);
  for (const key of keys) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Word-ish boundary that tolerates the shorthand containing & and /.
    const re = new RegExp(`(^|[^a-z0-9])${escaped}(?=[^a-z0-9]|$)`, 'gi');
    out = out.replace(re, (m, p1) => `${p1}${SHORTHAND[key]}`);
  }
  return out.trim();
}

function splitClauses(text) {
  return text
    .split(/[;,\n]|\band\b|\balso\b|\bplus\b/i)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
}

function matchComponent(clause) {
  for (const entry of LEXICON) {
    if (entry.match.test(clause)) return entry;
  }
  return null;
}

function detectSeverity(clause) {
  for (const cue of SEVERITY_CUES) {
    const m = clause.match(cue.match);
    if (m) return { severity: cue.severity, cue: m[0] };
  }
  return { severity: null, cue: null };
}

function detectPosition(clause) {
  const found = [];
  for (const tok of POSITION_TOKENS) {
    if (new RegExp(`\\b${tok}\\b`).test(clause)) found.push(tok);
  }
  return found;
}

function positionToSide(position) {
  if (position.includes('left')) return 'left';
  if (position.includes('right')) return 'right';
  if (position.includes('front')) return 'front';
  if (position.includes('rear')) return 'rear';
  return 'n/a';
}

function defaultSeverityFor(entry) {
  return entry.safetyCritical ? REPAIR_SEVERITY.RECOMMENDED : REPAIR_SEVERITY.ADVISORY;
}

function extractCondition(clause) {
  const m = clause.match(/torn|worn|leaking|weeping|seeping|broken|cracked|grinding|warped|noisy|corroded|loose|low|play/);
  return m ? m[0] : null;
}

function symptomsFor(entry, clause) {
  const symptoms = [];
  if (/noisy|grinding|clunk|knock/.test(clause)) symptoms.push('abnormal noise');
  if (/vibrat|shak|pulsat/.test(clause)) symptoms.push('vibration');
  if (/leak|weep|seep/.test(clause)) symptoms.push('visible fluid leak');
  if (/play|loose|movement/.test(clause)) symptoms.push('excessive play');
  if (/pull/.test(clause)) symptoms.push('pulls to one side');
  return symptoms;
}

function rank(sev) {
  return SEVERITY_RANK[sev] || 0;
}

function maxSeverity(a, b) {
  return rank(a) >= rank(b) ? a : b;
}

function escalate(repair, severity, cue) {
  if (rank(severity) > rank(repair.severity)) {
    repair.severity = severity;
    if (cue) {
      repair.mechanicalReasoning += ` Technician flagged: "${cue}".`;
    }
  }
}

module.exports = { TechnicianNoteParser, LEXICON, expandShorthand, splitClauses };
