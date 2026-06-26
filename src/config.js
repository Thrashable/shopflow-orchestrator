'use strict';

/**
 * config.js — layered configuration loader.
 *
 * Precedence (lowest -> highest):
 *   1. config/default.json
 *   2. config/<NODE_ENV>.json        (e.g. production.json, staging.json)
 *   3. environment-variable overrides (a curated whitelist)
 *
 * Returns a plain object suitable to spread into the ShopFlowOrchestrator
 * constructor. Missing files are skipped silently — defaults always apply.
 */

const fs = require('fs');
const path = require('path');

const CONFIG_DIR = path.join(__dirname, '..', 'config');

function readJsonIfExists(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_e) {
    return {};
  }
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Object} merged config
 */
function loadConfig(env = process.env) {
  const base = readJsonIfExists(path.join(CONFIG_DIR, 'default.json'));
  const envName = (env.NODE_ENV || '').toLowerCase();
  const envFile = envName ? readJsonIfExists(path.join(CONFIG_DIR, `${envName}.json`)) : {};

  const merged = { ...base, ...envFile };

  // Curated environment-variable overrides.
  if (env.SHOP_TIER) merged.shopTier = env.SHOP_TIER;
  if (env.APPROVAL_LINK_BASE_URL) merged.approvalLinkBaseUrl = env.APPROVAL_LINK_BASE_URL;
  if (env.FLAG_FOR_REVIEW_THRESHOLD_USD) {
    const n = Number(env.FLAG_FOR_REVIEW_THRESHOLD_USD);
    if (Number.isFinite(n)) merged.flagForReviewThresholdUsd = n;
  }
  if (env.MAX_RETRIES) {
    const n = Number(env.MAX_RETRIES);
    if (Number.isFinite(n)) merged.maxRetries = n;
  }

  return merged;
}

module.exports = { loadConfig };
