'use strict';
/* ══════════════════════════════════════════════════════════════
   KOKO — leaderboard

   Still no npm dependencies. Supabase exposes every table over
   PostgREST, which is plain HTTPS, and Node has had fetch built in
   since 18 — so the "database driver" is two fetch calls.

   The service key never leaves this process. Every read and write
   goes through the endpoints below, so the browser never holds a
   credential that could rewrite the table.
   ══════════════════════════════════════════════════════════════ */

const crypto = require('crypto');

const TABLE = 'leaderboard';
const TOP_N = 50;
const MAX_BODY = 4096;             // a score report is a few hundred bytes
const AUTH_MAX_AGE_S = 24 * 3600;  // an initData older than this is stale

/* what a client is allowed to claim about itself */
const CAPS = { learned: 200000, streak: 10000, total: 200000 };
const NAME_MAX = 24, EMOJI_MAX = 8, PHOTO_MAX = 300;

/* Only Telegram's own hosts may appear in an <img src> on the board. A photo
   URL is a client claim like the name is, but unlike the name it is fetched by
   every other viewer's browser: an arbitrary host would turn one leaderboard
   row into a beacon that collects the IP of everyone who opens the screen.
   Anything not on this list becomes '', and that row shows initials. */
const PHOTO_HOST = /^(?:[a-z0-9-]+\.)*(?:t\.me|telegram\.org|telegram\.me|cdn-telegram\.org)$/i;

/* ---------- config ---------- */
const BOT_TOKEN = process.env.BOT_TOKEN || '';
const SB_URL = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SB_KEY = process.env.SUPABASE_KEY || '';
const DRIVER = process.env.LEADERBOARD_DRIVER ||
  (SB_URL && SB_KEY ? 'supabase' : 'off');

const enabled = () => DRIVER !== 'off';
const canWrite = () => enabled() && !!BOT_TOKEN;

/* ══════════ initData verification ══════════
   The whole security of this feature. Telegram signs the launch payload with
   a key derived from the bot token; anything that fails here is anonymous
   traffic and gets to read, never to write. */
function verifyInitData(initData, token) {
  if (!token || typeof initData !== 'string' || !initData || initData.length > 4096) return null;

  let params;
  try { params = new URLSearchParams(initData); } catch (e) { return null; }

  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return null;
  params.delete('hash');
  /* Only `hash` comes out. `signature` — Telegram's Ed25519 field for
     third-party validation — is already in the payload when the hash is
     computed, so it belongs in the check string. Removing it made every
     client that sends one fail to verify, which is all of them since
     Bot API 7.10. Confirmed against a live payload, not against our own
     signer: a test that signs with the same rule it verifies proves only
     that the rule is self-consistent. */

  // every remaining pair, sorted by key, joined with newlines
  const pairs = [];
  for (const [k, v] of params) pairs.push(k + '=' + v);
  pairs.sort();
  const dataCheckString = pairs.join('\n');

  // note the order: "WebAppData" is the KEY, the bot token is the MESSAGE
  const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  const computed = crypto.createHmac('sha256', secret).update(dataCheckString).digest('hex');

  const a = Buffer.from(computed, 'hex');
  const b = Buffer.from(hash.toLowerCase(), 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  // a valid signature is forever, so bound the replay window
  const authDate = Number(params.get('auth_date'));
  if (!Number.isFinite(authDate)) return null;
  const age = Math.floor(Date.now() / 1000) - authDate;
  if (age > AUTH_MAX_AGE_S || age < -300) return null;

  let user;
  try { user = JSON.parse(params.get('user') || 'null'); } catch (e) { return null; }
  if (!user || typeof user.id !== 'number' || !Number.isFinite(user.id)) return null;

  return { id: user.id, firstName: String(user.first_name || '') };
}

/* ══════════ storage ══════════ */
const clampInt = (v, hi) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(0, n)) : 0;
};
const clampStr = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

/* Parsed rather than pattern-matched: a regex over the whole URL is how you end
   up accepting https://t.me.evil.example/x. URL() gives the real hostname. */
function clampPhoto(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s || s.length > PHOTO_MAX) return '';
  let u;
  try { u = new URL(s); } catch (e) { return ''; }
  if (u.protocol !== 'https:') return '';       // no http, no data:, no javascript:
  if (!PHOTO_HOST.test(u.hostname)) return '';
  return u.href;
}

/* in-memory: for local runs and for the test suite. Never for production —
   a redeploy wipes it, which is why it is not the default. */
const mem = new Map();
const memStore = {
  async upsert(row) { mem.set(row.tg_id, row); },
  async top(limit) {
    return Array.from(mem.values())
      .sort((a, b) => b.learned - a.learned || b.total - a.total)
      .slice(0, limit);
  },
  async rankOf(learned) {
    let n = 0;
    for (const r of mem.values()) if (r.learned > learned) n++;
    return n + 1;
  },
};

async function sb(path, init) {
  // headers are merged LAST. Spreading init over an object that already held
  // them silently replaced the credentials with the per-call Prefer header,
  // and every request went out unauthenticated.
  const opts = Object.assign({}, init);
  opts.headers = Object.assign({
    'apikey': SB_KEY,
    'Authorization': 'Bearer ' + SB_KEY,
    'Content-Type': 'application/json',
  }, (init && init.headers) || {});

  const res = await fetch(SB_URL + '/rest/v1/' + path, opts);
  if (!res.ok) throw new Error('supabase ' + res.status + ' ' + (await res.text()).slice(0, 200));
  return res;
}

const sbStore = {
  async upsert(row) {
    await sb(TABLE, {
      method: 'POST',
      headers: { 'Prefer': 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(row),
    });
  },
  async top(limit) {
    const res = await sb(TABLE +
      '?select=tg_id,name,emoji,photo,learned,streak,total&order=learned.desc,total.desc&limit=' + limit);
    return res.json();
  },
  async rankOf(learned) {
    const res = await sb(TABLE + '?select=tg_id&learned=gt.' + encodeURIComponent(learned) + '&limit=1',
      { headers: { 'Prefer': 'count=exact' } });
    const cr = res.headers.get('content-range') || '';
    const n = Number(cr.split('/')[1]);
    return Number.isFinite(n) ? n + 1 : null;
  },
};

const store = DRIVER === 'supabase' ? sbStore : memStore;

/* ══════════ write rate limit, per Telegram user ══════════
   The IP limiter already sits in front; this stops one authenticated account
   from hammering the table through a rotating set of addresses. */
const WRITE_WINDOW_MS = 60_000, WRITE_MAX = 12, WRITE_TRACKED = 50_000;
const writes = new Map();
function writeLimited(id) {
  const now = Date.now();
  let e = writes.get(id);
  if (!e || now >= e.reset) {
    if (writes.size >= WRITE_TRACKED && !e) return true;
    e = { n: 0, reset: now + WRITE_WINDOW_MS };
    writes.set(id, e);
  }
  return ++e.n > WRITE_MAX;
}
const writeSweeper = setInterval(() => {
  const now = Date.now();
  for (const [k, e] of writes) if (now >= e.reset) writes.delete(k);
}, WRITE_WINDOW_MS);
writeSweeper.unref();

/* ══════════ http ══════════ */
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    // the declared length is the cheap check; destroying the socket here would
    // leave the caller with a connection error instead of an answer, so the
    // body is simply dropped on the floor and 413 is sent normally
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > max) { req.resume(); reject(new Error('too-large')); return; }

    let n = 0, over = false; const parts = [];
    req.on('data', c => {
      n += c.length;
      if (n > max) { over = true; return; }     // keep draining, keep nothing
      parts.push(c);
    });
    req.on('end', () => over ? reject(new Error('too-large'))
                             : resolve(Buffer.concat(parts).toString('utf8')));
    req.on('error', reject);
  });
}

const json = (res, status, obj) => {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
};

/* Returns true when it has handled the request. */
async function handle(req, res, pathname, query) {
  if (pathname !== '/api/board' && pathname !== '/api/score') return false;

  if (!enabled()) { json(res, 503, { error: 'leaderboard-off' }); return true; }

  /* ---- read: open to anyone, no signature needed ---- */
  if (pathname === '/api/board' && (req.method === 'GET' || req.method === 'HEAD')) {
    try {
      const rows = (await store.top(TOP_N)).map((r, i) => ({
        rank: i + 1,
        name: clampStr(r.name, NAME_MAX),
        emoji: clampStr(r.emoji, EMOJI_MAX),
        // re-checked on the way out, not only on the way in: a row written
        // before this rule existed must not be trusted because it is old
        photo: clampPhoto(r.photo),
        learned: clampInt(r.learned, CAPS.learned),
        streak: clampInt(r.streak, CAPS.streak),
        total: clampInt(r.total, CAPS.total),
      }));
      json(res, 200, { rows });
    } catch (e) {
      json(res, 502, { error: 'upstream' });
    }
    return true;
  }

  /* ---- write: signature required ---- */
  if (pathname === '/api/score' && req.method === 'POST') {
    if (!canWrite()) { json(res, 503, { error: 'no-bot-token' }); return true; }

    let raw;
    try { raw = await readBody(req, MAX_BODY); }
    catch (e) {
      res.setHeader('Connection', 'close');
      json(res, 413, { error: 'too-large' });
      return true;
    }

    let body;
    try { body = JSON.parse(raw); } catch (e) { json(res, 400, { error: 'bad-json' }); return true; }
    if (!body || typeof body !== 'object') { json(res, 400, { error: 'bad-json' }); return true; }

    const who = verifyInitData(body.initData, BOT_TOKEN);
    if (!who) { json(res, 401, { error: 'bad-signature' }); return true; }

    if (writeLimited(who.id)) {
      json(res, 429, { error: 'slow-down' });
      return true;
    }

    // the client may name itself, but never identify as anyone else: tg_id
    // comes from the signature, never from the body
    const row = {
      tg_id: who.id,
      name: clampStr(body.name || who.firstName, NAME_MAX),
      emoji: clampStr(body.emoji, EMOJI_MAX),
      photo: clampPhoto(body.photo),
      learned: clampInt(body.learned, CAPS.learned),
      streak: clampInt(body.streak, CAPS.streak),
      total: clampInt(body.total, CAPS.total),
      updated_at: new Date().toISOString(),
    };
    if (row.learned > row.total) row.learned = row.total;   // cannot know more than you have

    try {
      await store.upsert(row);
      let rank = null;
      try { rank = await store.rankOf(row.learned); } catch (e) {/* rank is a nicety */}
      json(res, 200, { ok: true, rank });
    } catch (e) {
      json(res, 502, { error: 'upstream' });
    }
    return true;
  }

  json(res, 405, { error: 'method' });
  return true;
}

module.exports = { handle, enabled, canWrite, verifyInitData, DRIVER,
                   _memStore: memStore, _clampPhoto: clampPhoto };
