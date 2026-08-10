#!/usr/bin/env node
'use strict';
/* ══════════════════════════════════════════════════════════════
   KOKO — static host

   Deliberately dependency-free. Every npm package is another thing
   that can be compromised upstream, and serving four files needs
   none of them.

   The files are read once at boot into an explicit route table, so
   there is no filesystem access on the request path at all. Path
   traversal is not defended against here; it is structurally absent.
   ══════════════════════════════════════════════════════════════ */

const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const board = require('./leaderboard');

const PORT = Number(process.env.PORT) || 8000;
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = __dirname;

/* ---------- limits ----------
   These stop one noisy client, not a distributed flood. A real DDoS is
   absorbed at the edge (see README: put Cloudflare in front). */
const RL_WINDOW_MS = 10_000;   // sliding window
const RL_MAX = Number(process.env.RATE_LIMIT_MAX) || 120;   // per IP, per window
                               // raise it behind a CDN, where many users share an exit IP
const RL_MAX_TRACKED = 20_000; // bounded so the limiter cannot itself be a leak
const GLOBAL_MAX = 3_000;      // ~300 rps across everyone: a backstop, not a shield
const MAX_URL = 512;

/* How many proxies sit in front of us. Trusting X-Forwarded-For when nothing
   set it lets any client invent an IP per request and walk straight through the
   rate limit — so this is opt-in, and defaults to trusting nothing. Railway
   always sets RAILWAY_ENVIRONMENT, which is how the deployed instance knows. */
const TRUST_HOPS = Number(
  process.env.TRUST_PROXY_HOPS != null ? process.env.TRUST_PROXY_HOPS
    : (process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID ? 1 : 0)
) || 0;

/* ---------- the only files that exist ---------- */
const ASSETS = [
  { url: '/',           file: 'index.html', type: 'text/html; charset=utf-8' },
  { url: '/index.html', file: 'index.html', type: 'text/html; charset=utf-8' },
  { url: '/styles.css', file: 'styles.css', type: 'text/css; charset=utf-8' },
  { url: '/app.js',     file: 'app.js',     type: 'text/javascript; charset=utf-8' },
  { url: '/i18n.js',    file: 'i18n.js',    type: 'text/javascript; charset=utf-8' },
];

const ROUTES = new Map();

function loadAssets() {
  for (const a of ASSETS) {
    const raw = fs.readFileSync(path.join(ROOT, a.file));
    // compressed once at boot: the set is fixed and tiny, so there is no
    // reason to spend CPU per request
    ROUTES.set(a.url, {
      type: a.type,
      raw,
      gzip: zlib.gzipSync(raw, { level: 9 }),
      br: zlib.brotliCompressSync(raw, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
      }),
      etag: '"' + require('crypto').createHash('sha256')
        .update(raw).digest('hex').slice(0, 24) + '"',
      html: a.type.startsWith('text/html'),
    });
    if (a.file === 'index.html') buildCSP(inlineHashes(raw));
  }
  ROUTES.set('/robots.txt', {
    type: 'text/plain; charset=utf-8',
    raw: Buffer.from('User-agent: *\nDisallow: /\n'),
    etag: '"robots"', html: false, plain: true,
  });
}

/* ---------- security headers ----------
   X-Frame-Options is deliberately absent: it has no working allow-list value,
   and Telegram Web runs the Mini App inside an iframe on web.telegram.org.
   frame-ancestors below does the same job with the precision this needs. */
/* index.html carries two inline blocks that have to run before any external
   file has arrived: the theme bootstrap, which decides the colour of the first
   paint, and the splash's own stylesheet. A default CSP refuses both.

   The fix is emphatically not 'unsafe-inline' — that permits every inline
   block on the page, including one an injection managed to write, which is the
   whole attack this policy exists to stop. Pinning the sha256 of the exact
   bytes permits these two and nothing else; a single edited character stops
   matching and is refused like anything else.

   The digests are taken from the file at boot rather than written down here.
   A hash pasted into a config goes stale the moment the markup is touched, and
   it fails silently — the page still serves, the splash simply never runs. */
function inlineHashes(html) {
  const sha = s => "'sha256-" + require('crypto')
    .createHash('sha256').update(s, 'utf8').digest('base64') + "'";
  const src = html.toString('utf8');
  const out = { script: [], style: [] };
  let m;
  const scripts = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  while ((m = scripts.exec(src))) {
    if (/\bsrc\s*=/i.test(m[1])) continue;      // external file, already covered by 'self'
    out.script.push(sha(m[2]));
  }
  const styles = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  while ((m = styles.exec(src))) out.style.push(sha(m[1]));
  return out;
}

let CSP = '';

function buildCSP(h) {
  CSP = [
    "default-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
    "worker-src 'none'",
    "frame-ancestors https://web.telegram.org https://*.telegram.org https://telegram.org",
    ["script-src 'self' https://telegram.org"].concat(h.script).join(' '),
    ["style-src 'self' https://fonts.googleapis.com"].concat(h.style).join(' '),
    "font-src https://fonts.gstatic.com",
    // Telegram serves profile photos from several CDN hosts that change over time
    "img-src 'self' data: https:",
    "connect-src 'self'",
    "manifest-src 'self'",
  ].join('; ');
}

function secure(res, https) {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy',
    'accelerometer=(), autoplay=(), camera=(), display-capture=(), geolocation=(), ' +
    'gyroscope=(), magnetometer=(), microphone=(), midi=(), payment=(), usb=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  if (https) res.setHeader('Strict-Transport-Security', 'max-age=63072000');
}

/* ---------- rate limit ---------- */
const hits = new Map();

function clientIp(req) {
  if (TRUST_HOPS > 0) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.length && xff.length < 400) {
      const parts = xff.split(',').map(s => s.trim()).filter(Boolean);
      // The Nth entry counting from the RIGHT is the address the Nth trusted
      // proxy actually observed. Anything a client prepends lands further left
      // and is never read, so the header cannot be used to mint fresh buckets.
      const ip = parts[parts.length - TRUST_HOPS];
      if (ip) return ip;
    }
  }
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

let globalWin = { n: 0, reset: 0 };

function limited(ip) {
  const now = Date.now();

  // process-wide backstop: keeps the event loop alive if per-IP is somehow
  // sidestepped. Set far above anything this app needs.
  if (now >= globalWin.reset) globalWin = { n: 0, reset: now + RL_WINDOW_MS };
  if (++globalWin.n > GLOBAL_MAX) return true;

  let e = hits.get(ip);
  if (!e || now >= e.reset) {
    if (hits.size >= RL_MAX_TRACKED && !e) return false; // never grow unbounded
    e = { n: 0, reset: now + RL_WINDOW_MS };
    hits.set(ip, e);
  }
  e.n++;
  return e.n > RL_MAX;
}

const sweeper = setInterval(() => {
  const now = Date.now();
  for (const [ip, e] of hits) if (now >= e.reset) hits.delete(ip);
}, RL_WINDOW_MS);
sweeper.unref();

/* ---------- serve ---------- */
function pickEncoding(req) {
  const ae = String(req.headers['accept-encoding'] || '');
  if (/\bbr\b/.test(ae)) return 'br';
  if (/\bgzip\b/.test(ae)) return 'gzip';
  return null;
}

function send(req, res, status, body, type, extra) {
  res.writeHead(status, Object.assign({
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
  }, extra || {}));
  if (req.method === 'HEAD') res.end(); else res.end(body);
}

const server = http.createServer((req, res) => {
  const https = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  secure(res, https);

  if (!req.url || req.url.length > MAX_URL) {
    return send(req, res, 414, 'URI too long', 'text/plain; charset=utf-8');
  }

  const qs = req.url.indexOf('?');
  const rawPath = qs < 0 ? req.url : req.url.slice(0, qs);
  const query = qs < 0 ? '' : req.url.slice(qs + 1);

  let pathname;
  try { pathname = decodeURIComponent(rawPath); }
  catch (e) { return send(req, res, 400, 'Bad request', 'text/plain; charset=utf-8'); }

  // Railway polls this; it must answer before any limit or method check
  if (pathname === '/healthz') {
    res.setHeader('Cache-Control', 'no-store');
    return send(req, res, 200, 'ok', 'text/plain; charset=utf-8');
  }

  if (limited(clientIp(req))) {
    return send(req, res, 429, 'Slow down', 'text/plain; charset=utf-8',
      { 'Retry-After': String(Math.ceil(RL_WINDOW_MS / 1000)), 'Cache-Control': 'no-store' });
  }

  /* the leaderboard is the only thing here that accepts a POST, and it accepts
     one only when Telegram has signed the caller */
  if (pathname.startsWith('/api/')) {
    const fail = (code, err) => {
      try {
        res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end('{"error":"' + err + '"}');
      } catch (e) {/* already sent */}
    };
    // an unrecognised /api/ path must be answered, not left hanging: a socket
    // that never gets a response is a free connection leak for anyone who asks
    board.handle(req, res, pathname, query)
      .then(done => { if (!done) fail(404, 'not-found'); })
      .catch(() => fail(500, 'server'));
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    // nothing else here takes a body: no uploads, no forms, no other API
    return send(req, res, 405, 'Method not allowed', 'text/plain; charset=utf-8',
      { 'Allow': 'GET, HEAD', 'Cache-Control': 'no-store' });
  }

  // browsers ask for this even though the icon is a data URI in the markup
  if (pathname === '/favicon.ico') {
    res.writeHead(204, { 'Cache-Control': 'public, max-age=86400' });
    return res.end();
  }

  const hit = ROUTES.get(pathname);
  if (!hit) {
    res.setHeader('Cache-Control', 'no-store');
    return send(req, res, 404, 'Not found', 'text/plain; charset=utf-8');
  }

  if (req.headers['if-none-match'] === hit.etag) {
    res.writeHead(304, { 'ETag': hit.etag, 'Cache-Control': cacheFor(hit, query) });
    return res.end();
  }

  const enc = hit.plain ? null : pickEncoding(req);
  const body = enc === 'br' ? hit.br : enc === 'gzip' ? hit.gzip : hit.raw;
  const headers = {
    'ETag': hit.etag,
    'Cache-Control': cacheFor(hit, query),
    'Vary': 'Accept-Encoding',
  };
  if (enc) headers['Content-Encoding'] = enc;
  send(req, res, 200, body, hit.type, headers);
});

/* index.html must always revalidate or a deploy never reaches anyone. Assets
   are immutable only when the ?v= content hash is present; a bare /app.js is
   cached briefly instead, so it can never pin a stale build forever. */
function cacheFor(hit, query) {
  if (hit.html) return 'no-cache';
  if (hit.plain) return 'public, max-age=86400';
  return /(^|&)v=/.test(query)
    ? 'public, max-age=31536000, immutable'
    : 'public, max-age=300';
}

/* ---------- hardening the socket layer ---------- */
server.headersTimeout = 12_000;     // slowloris: headers must arrive quickly
// keepAliveTimeout must fire FIRST, so an idle socket closes cleanly rather than
// being torn down by the request timer while the browser is reusing it
server.keepAliveTimeout = 20_000;
server.requestTimeout = 30_000;
server.maxRequestsPerSocket = 400;
server.maxHeadersCount = 60;
server.maxConnections = 2_000;
server.on('clientError', (err, socket) => {
  /* Only a genuine parse error earns a reply. A reset or a timeout on an idle
     keep-alive socket has to be closed in silence: the browser may already be
     reusing that socket, and writing 400 into it turns its next navigation into
     a failed request out of nowhere. */
  const code = String((err && err.code) || '');
  const quiet = !socket.writable || socket.writableEnded ||
                code === 'ECONNRESET' || /TIMEOUT/i.test(code);
  if (quiet) { socket.destroy(); return; }
  socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
});

/* Railway sends SIGTERM on redeploy; finish in-flight requests first */
function shutdown(sig) {
  return () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 8000).unref();
  };
}
process.on('SIGTERM', shutdown('SIGTERM'));
process.on('SIGINT', shutdown('SIGINT'));

server.on('error', err => {
  // a stack trace here tells an operator nothing they need; the reason does
  console.error('KOKO cannot listen on ' + HOST + ':' + PORT + ' — ' + err.code);
  process.exit(1);
});

loadAssets();
server.listen(PORT, HOST, () => {
  console.log('KOKO on http://' + HOST + ':' + PORT +
    '  routes=' + ROUTES.size +
    '  leaderboard=' + board.DRIVER + (board.enabled() && !board.canWrite() ? ' (read-only: no BOT_TOKEN)' : '') +
    '  trustProxyHops=' + TRUST_HOPS +
    (TRUST_HOPS === 0 ? '  (X-Forwarded-For ignored)' : ''));
});
