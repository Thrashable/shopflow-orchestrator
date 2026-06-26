'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { ErrorClassifier } = require('../src/resilience/errorClassifier');

const ec = new ErrorClassifier();

test('network codes are transient (retryable)', () => {
  assert.strictEqual(ec.classify({ code: 'ETIMEDOUT' }), 'transient');
  assert.strictEqual(ec.classify({ code: 'ECONNRESET' }), 'transient');
  assert.strictEqual(ec.classify({ code: 'ECONNREFUSED' }), 'transient');
  assert.strictEqual(ec.isRetryable({ code: 'EAI_AGAIN' }), true);
});

test('5xx / 429 statuses are transient', () => {
  assert.strictEqual(ec.classify({ status: 503 }), 'transient');
  assert.strictEqual(ec.classify({ status: 429 }), 'transient');
  assert.strictEqual(ec.classify({ statusCode: 500 }), 'transient');
});

test('4xx client errors are permanent (do not retry)', () => {
  assert.strictEqual(ec.classify({ status: 400 }), 'permanent');
  assert.strictEqual(ec.classify({ status: 404 }), 'permanent');
  assert.strictEqual(ec.classify({ status: 422 }), 'permanent');
  assert.strictEqual(ec.isRetryable({ status: 400 }), false);
});

test('explicit markers win', () => {
  assert.strictEqual(ec.classify({ businessError: true, code: 'ETIMEDOUT' }), 'business');
  assert.strictEqual(ec.classify({ transient: true }), 'transient');
  assert.strictEqual(ec.classify({ permanent: true }), 'permanent');
});

test('validation and type errors are permanent', () => {
  assert.strictEqual(ec.classify(new TypeError('bad')), 'permanent');
  assert.strictEqual(ec.classify({ name: 'ValidationError' }), 'permanent');
  assert.strictEqual(ec.classify({ code: 'EINVALID' }), 'permanent');
});

test('unknown errors default to a single transient retry', () => {
  assert.strictEqual(ec.classify(new Error('mystery')), 'transient');
  assert.strictEqual(ec.classify(null), 'transient');
});
