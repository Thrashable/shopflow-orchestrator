'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { CircuitBreaker, STATE } = require('../src/resilience/circuitBreaker');

function makeBreaker(overrides = {}) {
  let clock = 1_000_000;
  const transitions = [];
  const cb = new CircuitBreaker({
    name: 'test',
    threshold: 3,
    cooldownMs: 5000,
    now: () => clock,
    onStateChange: (state) => transitions.push(state),
    ...overrides
  });
  return { cb, transitions, advance: (ms) => { clock += ms; }, setClock: (v) => { clock = v; } };
}

test('starts closed and allows calls', () => {
  const { cb } = makeBreaker();
  assert.strictEqual(cb.state, STATE.CLOSED);
  assert.strictEqual(cb.isOpen(), false);
});

test('opens after threshold consecutive failures', () => {
  const { cb, transitions } = makeBreaker();
  cb.recordFailure(new Error('x'));
  cb.recordFailure(new Error('x'));
  assert.strictEqual(cb.state, STATE.CLOSED, 'still closed below threshold');
  cb.recordFailure(new Error('x'));
  assert.strictEqual(cb.state, STATE.OPEN, 'opens at threshold');
  assert.strictEqual(cb.isOpen(), true);
  assert.deepStrictEqual(transitions, [STATE.OPEN]);
});

test('a success resets the consecutive failure count', () => {
  const { cb } = makeBreaker();
  cb.recordFailure(new Error('x'));
  cb.recordFailure(new Error('x'));
  cb.recordSuccess();
  cb.recordFailure(new Error('x'));
  cb.recordFailure(new Error('x'));
  assert.strictEqual(cb.state, STATE.CLOSED, 'count was reset by the success');
});

test('half-opens after cooldown, then closes on a successful trial', () => {
  const { cb, transitions, advance } = makeBreaker();
  cb.recordFailure(new Error('x'));
  cb.recordFailure(new Error('x'));
  cb.recordFailure(new Error('x'));
  assert.strictEqual(cb.isOpen(), true, 'open during cooldown');

  advance(5001);
  assert.strictEqual(cb.isOpen(), false, 'cooldown elapsed -> trial allowed');
  assert.strictEqual(cb.state, STATE.HALF_OPEN);

  cb.recordSuccess();
  assert.strictEqual(cb.state, STATE.CLOSED);
  assert.deepStrictEqual(transitions, [STATE.OPEN, STATE.HALF_OPEN, STATE.CLOSED]);
});

test('a failed half-open trial re-opens and restarts the cooldown', () => {
  const { cb, advance } = makeBreaker();
  cb.recordFailure(new Error('x'));
  cb.recordFailure(new Error('x'));
  cb.recordFailure(new Error('x'));
  advance(5001);
  cb.isOpen(); // -> HALF_OPEN
  cb.recordFailure(new Error('x'));
  assert.strictEqual(cb.state, STATE.OPEN);
  assert.strictEqual(cb.isOpen(), true, 'short-circuits again immediately after re-open');
});
