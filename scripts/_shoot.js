'use strict';

/* eslint-disable no-console */

/**
 * scripts/_shoot.js — capture a full-page, light-mode phone screenshot of
 * preview.html with puppeteer-core driving the locally-installed Chrome.
 * Internal build helper for the walkthrough video (not part of the runtime).
 *
 * Robustness: forces prefers-color-scheme light for legibility, measures the
 * true document height and sizes the viewport to it (puppeteer's fullPage can
 * truncate tall pages), and uses a unique user-data-dir to avoid profile locks.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const puppeteer = require('puppeteer-core');

const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const fileUrl = 'file:///' + path.join(__dirname, '..', 'preview.html').replace(/\\/g, '/');
const buildDir = path.join(__dirname, '..', 'build');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  fs.mkdirSync(buildDir, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    userDataDir: path.join(os.tmpdir(), `sf_shot_${process.pid}`),
    args: ['--no-sandbox', '--hide-scrollbars', '--force-color-profile=srgb']
  });
  const page = await browser.newPage();
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await page.setViewport({ width: 412, height: 900, deviceScaleFactor: 2 });
  await page.goto(fileUrl, { waitUntil: 'networkidle0', timeout: 20000 });
  await wait(500);

  const height = await page.evaluate(() => Math.ceil(Math.max(
    document.body.scrollHeight,
    document.documentElement.scrollHeight,
    document.body.offsetHeight
  )));
  console.log('measured css height =', height);

  // Size the viewport to the full page so a viewport screenshot is complete.
  await page.setViewport({ width: 412, height, deviceScaleFactor: 2 });
  await wait(350);

  await page.screenshot({ path: path.join(buildDir, 'page.png') });
  console.log('wrote page.png');

  await browser.close();
  console.log('done');
})().catch((e) => { console.error(e); process.exit(1); });
