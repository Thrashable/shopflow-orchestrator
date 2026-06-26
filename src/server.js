'use strict';

/**
 * server.js — a zero-dependency HTTP front end for the orchestrator.
 *
 * Uses Node's built-in http module (no Express/Fastify) so the project installs
 * and runs with nothing but Node. In production you'd likely swap this for
 * Fastify, but the orchestrator itself is transport-agnostic — the server just
 * adapts HTTP requests onto orchestrator.processInspection().
 *
 * Routes:
 *   GET  /healthz                 liveness probe
 *   GET  /metrics                 metrics snapshot (counters + histograms)
 *   GET  /v1/review-queue         items flagged for human review
 *   GET  /v1/jobs/:id             live status of an in-flight job
 *   POST /v1/inspections          run an inspection through the pipeline
 *
 * Run:  node src/server.js   (PORT env, default 3000)
 */

const http = require('http');
const { ShopFlowOrchestrator } = require('./orchestrator');
const { Logger } = require('./utils/logger');
const { MetricsCollector } = require('./utils/metrics');
const { HumanReviewQueue } = require('./resilience/humanReviewQueue');
const { SmsDispatcher } = require('./notifications/smsDispatcher');
const { WebNotificationDispatcher } = require('./notifications/webNotificationDispatcher');
const { LLMClient } = require('./llm/llmClient');
const { loadConfig } = require('./config');

const PORT = Number(process.env.PORT) || 3000;
const MAX_BODY_BYTES = 256 * 1024; // 256KB cap on inbound payloads

function createServer() {
  const logger = new Logger({ service: 'http' });
  const metrics = new MetricsCollector({ enabled: true });
  const humanReviewQueue = new HumanReviewQueue({ logger });
  const smsDispatcher = new SmsDispatcher({ logger });
  const webDispatcher = new WebNotificationDispatcher({ logger });

  const orchestrator = new ShopFlowOrchestrator({
    logger,
    metrics,
    humanReviewQueue,
    ...loadConfig()
  });

  logger.info('server.llm_backend', { backend: new LLMClient({ logger }).describe() });

  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    try {
      await route(req, res, { orchestrator, metrics, humanReviewQueue, smsDispatcher, webDispatcher, logger });
    } catch (err) {
      logger.error('http.unhandled', { error: err.message });
      sendJson(res, 500, { error: 'internal_error', message: err.message });
    } finally {
      logger.debug('http.request', {
        method: req.method, url: req.url, ms: Date.now() - started
      });
    }
  });

  return { server, orchestrator, logger };
}

async function route(req, res, deps) {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const path = url.pathname;

  if (req.method === 'GET' && path === '/healthz') {
    return sendJson(res, 200, { status: 'ok', uptimeSec: Math.round(process.uptime()) });
  }

  if (req.method === 'GET' && path === '/metrics') {
    return sendJson(res, 200, deps.metrics.snapshot());
  }

  if (req.method === 'GET' && path === '/v1/review-queue') {
    return sendJson(res, 200, { items: deps.humanReviewQueue.getAll() });
  }

  const jobMatch = path.match(/^\/v1\/jobs\/([^/]+)$/);
  if (req.method === 'GET' && jobMatch) {
    const status = deps.orchestrator.getJobStatus(jobMatch[1]);
    if (!status) return sendJson(res, 404, { error: 'not_found', message: 'job not in-flight (completed jobs are not retained in memory)' });
    return sendJson(res, 200, status);
  }

  if (req.method === 'POST' && path === '/v1/inspections') {
    return handleInspection(req, res, deps);
  }

  return sendJson(res, 404, { error: 'not_found', path });
}

async function handleInspection(req, res, deps) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { error: 'bad_request', message: err.message });
  }

  try {
    const result = await deps.orchestrator.processInspection(payload);

    // Dispatch the customer notifications (simulated). In production these are
    // real Twilio/web-push calls; failures here are logged but don't fail the
    // request, since the estimate is already finalized.
    try {
      const n = result.customerNotification;
      await deps.smsDispatcher.send({ to: payload.customerPhone || '+10000000000', body: n.smsBody });
      await deps.webDispatcher.push({ customerId: n.customerId, html: n.webMessageHtml, approvalUrl: n.approvalUrl });
    } catch (dispatchErr) {
      deps.logger.warn('dispatch.failed', { error: dispatchErr.message });
    }

    return sendJson(res, 200, result);
  } catch (err) {
    // The orchestrator only throws on invalid input or terminal failure.
    if (err.code === 'EINVALID' || err.name === 'ValidationError') {
      return sendJson(res, 400, { error: 'validation_error', message: err.message, details: err.errors || [] });
    }
    deps.logger.error('inspection.terminal_failure', { error: err.message });
    return sendJson(res, 502, { error: 'pipeline_failure', message: err.message });
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (_e) {
        reject(new Error('invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload)
  });
  res.end(payload);
}

// Start only when run directly (not when imported by a test).
if (require.main === module) {
  const { server, logger } = createServer();
  server.listen(PORT, () => {
    logger.info('server.listening', { port: PORT, url: `http://localhost:${PORT}` });
    // eslint-disable-next-line no-console
    console.log(`\n  ShopFlow-Orchestrator API listening on http://localhost:${PORT}`);
    console.log('  Try:  curl -s -X POST http://localhost:' + PORT + '/v1/inspections \\');
    console.log("          -H 'content-type: application/json' \\");
    console.log('          -d @scripts/sample-request.json | less\n');
  });

  const shutdown = async (signal) => {
    logger.info('server.shutdown', { signal });
    server.close();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

module.exports = { createServer };
