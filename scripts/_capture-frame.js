'use strict';

/* eslint-disable no-console */

/**
 * scripts/_capture-frame.js — capture a full-page PNG of preview.html at phone
 * size, by driving an already-running headless Chrome over the DevTools
 * Protocol. Zero dependencies (Node 24 global fetch + WebSocket).
 *
 * Usage: node scripts/_capture-frame.js <cdpHttpBase> <outPng> [clickApprove]
 */

const fs = require('fs');
const path = require('path');

const CDP = process.argv[2] || 'http://127.0.0.1:9222';
const OUT = process.argv[3] || path.join(__dirname, '..', 'build', 'page.png');
const CLICK = process.argv[4] === 'click';

const fileUrl = 'file:///' + path.join(__dirname, '..', 'preview.html').replace(/\\/g, '/');

function rpc(ws, pending, method, params = {}) {
  return new Promise((resolve) => {
    const id = (rpc._id = (rpc._id || 0) + 1);
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const targets = await (await fetch(`${CDP}/json`)).json();
  const target = targets.find((t) => t.type === 'page') || targets[0];
  if (!target) throw new Error('no CDP page target');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); }
  });
  await new Promise((r) => ws.addEventListener('open', r));

  await rpc(ws, pending, 'Page.enable');
  await rpc(ws, pending, 'Emulation.setDeviceMetricsOverride',
    { width: 412, height: 900, deviceScaleFactor: 2, mobile: true });
  await rpc(ws, pending, 'Page.navigate', { url: fileUrl });
  await delay(1800); // allow layout + webfont fallback to settle

  if (CLICK) {
    await rpc(ws, pending, 'Runtime.evaluate',
      { expression: "document.getElementById('approve') && document.getElementById('approve').click()" });
    await delay(250);
  }

  const shot = await rpc(ws, pending, 'Page.captureScreenshot',
    { format: 'png', captureBeyondViewport: true, fromSurface: true });

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
  console.log(`captured ${OUT} (${(shot.data.length / 1365).toFixed(0)} KB)`);
  ws.close();
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
