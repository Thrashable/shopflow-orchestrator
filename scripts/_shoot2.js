'use strict';

/* eslint-disable no-console */

/**
 * scripts/_shoot2.js — capture preview.html via puppeteer.connect to an
 * already-running Chrome (launched separately with --remote-debugging-port).
 * Avoids puppeteer.launch, which hits a single-instance profile lock on this
 * machine. Internal build helper for the walkthrough video.
 */

const path = require('path');
const fs = require('fs');
const puppeteer = require('puppeteer-core');

const browserURL = process.env.BROWSER_URL || 'http://127.0.0.1:9444';
const fileUrl = 'file:///' + path.join(__dirname, '..', 'preview.html').replace(/\\/g, '/');
const buildDir = path.join(__dirname, '..', 'build');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  fs.mkdirSync(buildDir, { recursive: true });
  const browser = await puppeteer.connect({ browserURL, defaultViewport: null });
  const page = await browser.newPage();
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await page.setViewport({ width: 412, height: 900, deviceScaleFactor: 2 });
  await page.goto(fileUrl, { waitUntil: 'load', timeout: 20000 });
  await wait(600);

  const h = await page.evaluate(() => Math.ceil(Math.max(
    document.body.scrollHeight, document.documentElement.scrollHeight)));
  console.log('measured css height =', h);

  await page.setViewport({ width: 412, height: h, deviceScaleFactor: 2 });
  await wait(400);
  await page.screenshot({ path: path.join(buildDir, 'page.png') });
  console.log('wrote page.png');

  await page.close();
  await browser.disconnect();
  console.log('done');
})().catch((e) => { console.error(e.message); process.exit(1); });
