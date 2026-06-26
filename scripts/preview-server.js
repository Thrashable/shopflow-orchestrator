'use strict';

/* eslint-disable no-console */

/**
 * scripts/preview-server.js — a 20-line static server for preview.html.
 *
 * Serves the generated preview at http://localhost:<PREVIEW_PORT|4173> so it
 * can be opened in a browser (or screenshotted by the preview tooling). Reads
 * the file fresh on every request, so re-running `npm run preview` is picked up
 * without a restart. Zero dependencies.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PREVIEW_PORT) || 4173;
const FILE = path.join(__dirname, '..', 'preview.html');

http.createServer((req, res) => {
  fs.readFile(FILE, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('preview.html not found — run: npm run preview');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(buf);
  });
}).listen(PORT, () => {
  console.log(`preview-server on http://localhost:${PORT}`);
});
