'use strict';

/**
 * smsDispatcher.js — simulated SMS sender with a Twilio-shaped interface.
 *
 * In production, swap _deliver() for a real Twilio client.messages.create call;
 * the rest of the system is unchanged. Here it "sends" by logging and returning
 * a Twilio-like result object (sid, status, segments), and records every send
 * so the demo and tests can assert on what would have gone out.
 */

const { shortId } = require('../utils/ids');
const { smsSegments } = require('./notificationFormatter');

class SmsDispatcher {
  /**
   * @param {Object} [opts]
   * @param {import('../utils/logger').Logger} [opts.logger]
   * @param {string} [opts.fromNumber]
   */
  constructor(opts = {}) {
    this.logger = opts.logger || null;
    this.fromNumber = opts.fromNumber || '+15555550100';
    this.sent = [];
  }

  /**
   * @param {Object} params
   * @param {string} params.to       destination phone (E.164)
   * @param {string} params.body
   * @returns {Promise<{sid:string, status:string, segments:number, encoding:string}>}
   */
  async send({ to, body }) {
    const seg = smsSegments(body);
    const result = {
      sid: shortId('SM', 16),
      to: to || '+10000000000',
      from: this.fromNumber,
      status: 'queued',
      segments: seg.segments,
      encoding: seg.encoding,
      bodyLength: seg.length,
      sentAt: new Date().toISOString()
    };

    await this._deliver(result, body);

    this.sent.push(result);
    if (this.logger) {
      this.logger.info('sms.queued', {
        sid: result.sid, to: result.to, segments: result.segments, encoding: result.encoding
      });
    }
    return result;
  }

  /**
   * Pretend-deliver. Replace with a real provider call in production.
   * @private
   */
  async _deliver(_result, _body) {
    // No-op simulation. A real implementation would await the provider here.
    return undefined;
  }
}

module.exports = { SmsDispatcher };
