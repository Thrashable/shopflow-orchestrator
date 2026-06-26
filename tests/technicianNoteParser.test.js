'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { TechnicianNoteParser, expandShorthand } = require('../src/ingestion/technicianNoteParser');
const { REPAIR_SEVERITY, REPAIR_CATEGORY } = require('../src/utils/constants');

// Force the deterministic simulation backend (never hit a live API in tests).
const offlineLlm = { available: () => false };
function parser() {
  return new TechnicianNoteParser({ llm: offlineLlm });
}

const NOTE = 'front lower CA bushings completely torn, play in ball joint, safety hazard; rack & pinion weeping fluid';
const VEHICLE = { year: 2017, make: 'Honda', model: 'CR-V', class: 'suv' };

test('expands mechanical shorthand', () => {
  const out = expandShorthand('front lower CA bushings, R&P weeping');
  assert.match(out, /control arm/);
  assert.match(out, /rack and pinion/);
});

test('extracts the three repairs from the canonical note', async () => {
  const repairs = await parser().parse({ notes: NOTE, vehicle: VEHICLE });
  assert.strictEqual(repairs.length, 3, 'control arm bushing, ball joint, rack & pinion');

  const components = repairs.map((r) => r.component);
  assert.ok(components.some((c) => /control arm bushing/.test(c)), 'control arm bushing present');
  assert.ok(components.some((c) => /ball joint/.test(c)), 'ball joint present');
  assert.ok(components.some((c) => /rack and pinion/.test(c)), 'rack and pinion present');
});

test('classifies the ball joint as critical safety', async () => {
  const repairs = await parser().parse({ notes: NOTE, vehicle: VEHICLE });
  const ballJoint = repairs.find((r) => /ball joint/.test(r.component));
  assert.strictEqual(ballJoint.severity, REPAIR_SEVERITY.CRITICAL_SAFETY);
  assert.strictEqual(ballJoint.category, REPAIR_CATEGORY.SUSPENSION);
});

test('routes rack and pinion to the steering category', async () => {
  const repairs = await parser().parse({ notes: NOTE, vehicle: VEHICLE });
  const rack = repairs.find((r) => /rack and pinion/.test(r.component));
  assert.strictEqual(rack.category, REPAIR_CATEGORY.STEERING);
  assert.ok(Array.isArray(rack.requiredPartHints) && rack.requiredPartHints.length > 0);
});

test('detects front position on the control arm bushing', async () => {
  const repairs = await parser().parse({ notes: NOTE, vehicle: VEHICLE });
  const ca = repairs.find((r) => /control arm bushing/.test(r.component));
  assert.match(ca.component, /front/);
  assert.strictEqual(ca.side, 'front');
});

test('every repair has a safety implication and reasoning', async () => {
  const repairs = await parser().parse({ notes: NOTE, vehicle: VEHICLE });
  for (const r of repairs) {
    assert.ok(r.mechanicalReasoning.length > 0);
    assert.ok(r.safetyImplication.length > 0);
    assert.strictEqual(r.parserFallbackUsed, false);
  }
});
