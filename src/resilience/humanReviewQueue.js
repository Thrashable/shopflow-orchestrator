'use strict';

/**
 * humanReviewQueue.js — durable parking lot for jobs that need a human.
 *
 * Anything the pipeline could not handle with full confidence (a fallback was
 * used, an estimate is high-value, emergency pricing was applied, or the whole
 * job failed) lands here. The customer/advisor still get their payloads — this
 * queue is the asynchronous safety net, never a blocker.
 *
 * Persistence: appends one JSON object per line to logs/human-review.jsonl
 * (JSONL is append-only and trivially greppable). It also keeps an in-memory
 * mirror so the HTTP /v1/review-queue endpoint and tests can read it back
 * without touching disk.
 */

const fs = require('fs');
const path = require('path');
const { shortId } = require('../utils/ids');

class HumanReviewQueue {
  /**
   * @param {Object} [opts]
   * @param {import('../utils/logger').Logger} [opts.logger]
   * @param {string} [opts.filePath] override the JSONL path (tests pass null to skip disk)
   * @param {boolean} [opts.persist=true]
   */
  constructor(opts = {}) {
    this.logger = opts.logger || null;
    this.persist = opts.persist !== false;
    this.filePath = opts.filePath !== undefined
      ? opts.filePath
      : path.join(process.cwd(), 'logs', 'human-review.jsonl');
    this.items = [];
  }

  /**
   * Enqueue a review item. Never throws — a failure to persist is logged and
   * swallowed, because the review queue must not be able to break the pipeline.
   * @param {Object} item
   * @returns {Promise<Object>} the stored record (with id + enqueuedAt)
   */
  async enqueue(item) {
    const record = {
      reviewId: shortId('rev', 10),
      enqueuedAt: new Date().toISOString(),
      status: 'pending',
      priority: this._derivePriority(item),
      ...item
    };

    this.items.push(record);

    if (this.logger) {
      this.logger.warn('human_review.enqueued', {
        reviewId: record.reviewId,
        reason: record.reason,
        priority: record.priority,
        jobId: record.jobId
      });
    }

    if (this.persist && this.filePath) {
      try {
        await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true });
        await fs.promises.appendFile(this.filePath, `${JSON.stringify(record)}\n`, 'utf8');
      } catch (err) {
        if (this.logger) {
          this.logger.error('human_review.persist_failed', {
            reviewId: record.reviewId,
            error: err.message
          });
        }
        // Intentionally swallowed: in-memory mirror still holds the record.
      }
    }

    return record;
  }

  /** @returns {Array<Object>} all enqueued review records (in-memory mirror). */
  getAll() {
    return this.items.slice();
  }

  /** @returns {Array<Object>} only records still pending. */
  getPending() {
    return this.items.filter((i) => i.status === 'pending');
  }

  /** @returns {number} */
  size() {
    return this.items.length;
  }

  /**
   * Mark a review item resolved (used by a human-review UI / admin tooling).
   * @param {string} reviewId
   * @param {string} [resolution]
   * @returns {boolean} whether the item was found
   */
  resolve(reviewId, resolution = 'resolved') {
    const item = this.items.find((i) => i.reviewId === reviewId);
    if (!item) return false;
    item.status = 'resolved';
    item.resolution = resolution;
    item.resolvedAt = new Date().toISOString();
    return true;
  }

  _derivePriority(item) {
    const reason = (item && item.reason) || '';
    if (reason === 'terminal_pipeline_failure') return 'P1';
    if (reason === 'high_value_with_fallback') return 'P2';
    if (/emergency/i.test(reason) || /degraded/i.test(reason)) return 'P3';
    return 'P4';
  }
}

module.exports = { HumanReviewQueue };
