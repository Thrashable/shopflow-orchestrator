'use strict';

/**
 * webNotificationDispatcher.js — simulated web/push delivery of the rich
 * customer notification (the HTML estimate with the approve button).
 *
 * In production this fans out over WebSocket / web push / a customer portal
 * record. Here it records the delivery and returns a receipt.
 */

const { shortId } = require('../utils/ids');
const { htmlToText } = require('./notificationFormatter');

class WebNotificationDispatcher {
  /**
   * @param {Object} [opts]
   * @param {import('../utils/logger').Logger} [opts.logger]
   */
  constructor(opts = {}) {
    this.logger = opts.logger || null;
    this.delivered = [];
  }

  /**
   * @param {Object} params
   * @param {string} params.customerId
   * @param {string} params.html
   * @param {string} [params.approvalUrl]
   * @returns {Promise<{notificationId:string, channel:string, status:string}>}
   */
  async push({ customerId, html, approvalUrl }) {
    const receipt = {
      notificationId: shortId('web', 12),
      customerId: customerId || 'unknown',
      channel: 'web_push',
      status: 'delivered',
      approvalUrl: approvalUrl || null,
      textPreview: htmlToText(html).slice(0, 280),
      deliveredAt: new Date().toISOString()
    };

    this.delivered.push(receipt);
    if (this.logger) {
      this.logger.info('web_notification.delivered', {
        notificationId: receipt.notificationId,
        customerId: receipt.customerId
      });
    }
    return receipt;
  }
}

module.exports = { WebNotificationDispatcher };
