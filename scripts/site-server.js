'use strict';

/* eslint-disable no-console */

/**
 * scripts/site-server.js — a small zero-dependency static server for the
 * recruiter-facing site.
 *
 * Serves the project root so the landing page and the interactive demo share
 * one origin (the demo is embedded in an <iframe>, so same-origin matters):
 *
 *   /                 -> index.html   (recruiter landing experience)
 *   /prototype.html   -> the interactive demo (the real engine, in-browser)
 *   /README.md        -> rendered as plain text
 *   /<other files>    -> served if they exist under the project root
 *
 * Files are read fresh per request, so edits show up on reload with no restart.
 * Path traversal outside the project root is rejected.
 *
 *   node scripts/site-server.js          # http://localhost:5000
 *   PORT=8080 node scripts/site-server.js
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT) || 5000;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.md': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

const server = http.createServer((req, res) => {
  // Strip query string, decode, and normalize.
  let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';

  const filePath = path.join(ROOT, urlPath);

  // Reject anything that escapes the project root.
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('403 Forbidden');
    return;
  }

  fs.readFile(filePath, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h1>404</h1><p>Not found. Try <a href="/">the landing page</a>.</p>');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(buf);
  });
});

server.listen(PORT, () => {
  console.log('');
  console.log('  ShopFlow Orchestrator — recruiter site');
  console.log(`  ▸ Landing page   http://localhost:${PORT}/`);
  console.log(`  ▸ Live demo      http://localhost:${PORT}/prototype.html`);
  console.log('');
  console.log('  Press Ctrl+C to stop.');
});
