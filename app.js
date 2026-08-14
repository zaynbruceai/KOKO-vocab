/* ══════════════════════════════════════════════
   KOKO — Koreys so'z mnemonikasi (TOG usuli)
   Telegram Mini App · vanilla JS · localStorage
   ══════════════════════════════════════════════ */
(function () {
'use strict';

/* ───────────── Telegram ───────────── */
const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
// the SDK loads fine in a plain browser but reports junk (platform 'unknown',
// colorScheme always 'light') — only trust it when a real Telegram host is behind it
const inTelegram = !!(tg && tg.platform && tg.platform !== 'unknown');
const atLeast = v => { try { return tg ? tg.isVersionAtLeast(v) : false; } catch (e) { return false; } };

function haptic(kind, style) {
  if (!tg || !tg.HapticFeedback) return;
  try {
    if (kind === 'impact') tg.HapticFeedback.impactOccurred(style || 'light');
    else if (kind === 'notify') tg.HapticFeedback.notificationOccurred(style || 'success');
    else tg.HapticFeedback.selectionChanged();
  } catch (e) {/* older client */}
}

/* ---------- how much screen there actually is ----------
   Two things are wrong with asking CSS directly inside a mini app. 100dvh can
   describe a box taller than the part you can actually see, so the bottom of a
   full-height screen sits off the end of it. And the device's safe-area insets
   have usually already been spent by the host — Telegram lays its own header
   above the page — so honouring env() again reserves that space twice, which
   is the empty band at the top. Both are answered by asking the host instead,
   and both fall back to the CSS values when there is no host to ask. */
let baseVH = 0;         // the viewport with no on-screen keyboard in the way

function syncViewport() {
  const r = document.documentElement.style;
  const h = tg && tg.viewportStableHeight;
  r.setProperty('--vh', h ? h + 'px' : '100dvh');
  baseVH = h || window.innerHeight || 0;
  syncKeyboardInset();
  if (!inTelegram) return;
  // 8.0+ reports these. On older clients the objects are missing entirely and
  // the CSS env() values stand — those clients never draw over the page, so
  // what the browser reports is already the truth there.
  const safe = tg.safeAreaInset, content = tg.contentSafeAreaInset;
  if (!safe && !content) return;
  const top = ((safe && safe.top) || 0) + ((content && content.top) || 0);
  const bottom = ((safe && safe.bottom) || 0) + ((content && content.bottom) || 0);
  r.setProperty('--safe-top', top + 'px');
  r.setProperty('--safe-bottom', bottom + 'px');
}

/* ---------- room left once the phone's keyboard is up ----------
   A soft keyboard does not shrink the page, it covers it — and the height
   Telegram reports is deliberately the *stable* one, which is the height
   with no keyboard open. So a full-height screen keeps its full height and
   its bottom half goes behind the keys, taking the Check button with it.
   The visual viewport is the only thing that knows what is still visible.

   The threshold is there because the visual viewport also moves by a few
   pixels for address bars and rubber-banding, and none of that is a keyboard. */
function syncKeyboardInset() {
  const vv = window.visualViewport;
  if (!vv) return;
  const base = baseVH || window.innerHeight || vv.height;
  const covered = base - (vv.height + (vv.offsetTop || 0));
  document.documentElement.style.setProperty(
    '--kb-inset', covered > 90 ? Math.round(covered) + 'px' : '0px');
}
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', syncKeyboardInset);
  window.visualViewport.addEventListener('scroll', syncKeyboardInset);
}

/* ───────────── constants ───────────── */
const DAY = 86400000;
const SESSION_MAX = 20;      // «20 ta so'z» — Obraz topish usulidagi kabi
const NEW_PER_SESSION = 8;
const QUIZ_OPTS = 3;         // answers offered per question — one right, two wrong
const FAIL_WARN = 3;         // consecutive misses that earn a !
const FAIL_HARD = 4;         // ...and a !!, which moves it to the problem box
const KEY = 'koko.v1';
const ORDER = ['home', 'deck', 'add', 'board', 'settings'];

/* ───────────── i18n ───────────── */
const I = window.KOKO_I18N;
let lang = 'uz';
let userName = '';
let userPhoto = '';   // Telegram profile photo, when the launch context provides one
/* t('quizNeed', {n: 3}) — missing keys fall back to Uzbek, then to the key */
function t(key, vars) {
  let s = (I.T[lang] && I.T[lang][key]) != null ? I.T[lang][key] : (I.T.uz[key] != null ? I.T.uz[key] : key);
  if (vars) for (const k in vars) s = s.split('{' + k + '}').join(vars[k]);
  return s;
}

const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
let reduceMotion = motionQuery.matches;
motionQuery.addEventListener('change', e => { reduceMotion = e.matches; });

/* card feel */
const TILT_MAX = 9;        // degrees the card leans toward your finger
const PRESS_SCALE = 0.974;
const TAP_SLOP = 14;       // px of travel still counted as a tap

/* swipe to grade */
const SWIPE_ARM = 11;      // px sideways before a drag is read as a swipe
const SWIPE_ROT = 13;      // degrees the card turns at the point of no return
const SWIPE_FLICK = 0.55;  // px/ms that counts as a throw rather than a drag

/* ───────────── storage ───────────── */
const DEFAULTS = {
  cards: [], theme: null, lang: null,
  nextSeq: 1,            // lifetime word counter — never renumbers on delete
  rev: 0,                // bumped on every write; the cloud compares these
  syncedRev: 0,          // the revision the cloud last agreed with
  cloudChunks: 0,        // how many chunks the cloud currently holds
  del: [],               // tombstones, so a delete does not come back
  lastWipeAt: 0,         // the newest "delete everything" this device has acted on
  streak: 0, lastDay: '',
  pomCount: 0, focusMin: 25, restMin: 5,
  kbNative: false,       // step three: type on the phone's own keyboard instead
  sfx: true,             // answer sounds — on, because most people never open Settings
  name: '', emoji: ''
};
let db = Object.assign({}, DEFAULTS);

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) db = Object.assign({}, DEFAULTS, plain(JSON.parse(raw)));
  } catch (e) {/* corrupt or blocked */}
}

let warnedFull = false;
let saveTimer = 0, saveIdle = false, savePending = false;
const CAN_IDLE = typeof requestIdleCallback === 'function';

function clearSave() {
  if (!saveTimer) return;
  if (saveIdle) cancelIdleCallback(saveTimer); else clearTimeout(saveTimer);
  saveTimer = 0; saveIdle = false;
}

function writeNow() {
  clearSave(); savePending = false;
  db.rev = (db.rev || 0) + 1;
  scheduleSync();
  try { localStorage.setItem(KEY, JSON.stringify(db)); return true; }
  catch (e) {
    // a 5k-card deck can genuinely fill the quota; failing silently would
    // lose work without a word, so say it once and keep going
    if (!warnedFull) { warnedFull = true; try { toast(t('impFull')); } catch (_) {} }
    return false;
  }
}

/* Serialising a 3000-card deck is about a megabyte of work, and doing it inside
   applyGrade put that cost in the middle of the card transition -- three dropped
   frames and an 89ms stall on a throttled phone. The write is deferred past the
   animation and flushed the moment the app might go away, so nothing is at risk. */
function save() {
  savePending = true;
  if (saveTimer) return true;
  // "when the browser is idle" is exactly "not in the middle of the card
  // transition". The timeout is only a backstop for a page that never idles.
  if (CAN_IDLE) { saveIdle = true; saveTimer = requestIdleCallback(writeNow, { timeout: 800 }); }
  else { saveTimer = setTimeout(writeNow, 350); }
  return true;
}
function flushSave() { if (savePending) writeNow(); }
/* a deliberate action lands on disk before the user can look away */
function saveNow() { savePending = true; return writeNow(); }

document.addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); });
window.addEventListener('pagehide', flushSave);
window.addEventListener('blur', flushSave);
/* write, and put the old bytes back if the write is refused */
function commit(prevRaw) {
  clearSave(); savePending = false;
  try { localStorage.setItem(KEY, JSON.stringify(db)); return true; }
  catch (e) {
    try {
      if (prevRaw != null) {
        localStorage.setItem(KEY, prevRaw);
        db = Object.assign({}, DEFAULTS, plain(JSON.parse(prevRaw)));
      }
    } catch (_) {/* nothing left to do */}
    return false;
  }
}
const CARD_SHAPE = {
  korean: '', romanization: '', translation: '', harmonization: '', scene: '',
  stage: 0, reps: 0, lapses: 0, ease: 2.5, interval: 0,
  seq: 0, failStreak: 0, mark: 0, due: 0, createdAt: 0
};
const newId = id => String(id || Date.now()) + Math.random().toString(36).slice(2, 6);

function newCard(data, id) {
  const seq = db.nextSeq || 1;
  db.nextSeq = seq + 1;
  const now = Date.now();
  return Object.assign({}, CARD_SHAPE,
    { id: newId(id), seq: seq, due: now, createdAt: now }, data);
}

/* which of the three boxes a card currently sits in */
function boxOf(c) {
  if ((c.mark || 0) >= 2) return 'hard';
  return c.stage >= 2 ? 'done' : 'learn';
}

/* ───────────── SRS + scaffold decay ─────────────
   fail   → obrazga qaytadi, 10 daqiqadan keyin
   image  → obraz kerak bo'ldi, sekin o'sish
   direct → obrazsiz esladi, bosqich ko'tariladi
   ───────────────────────────────────────────── */
function applyGrade(c, g) {
  const now = Date.now();
  c.reps++;
  c.lastAt = now;

  if (g === 'fail') {
    c.lapses++;
    // three misses in a row earns a !, a fourth earns !! and the problem box
    c.failStreak = (c.failStreak || 0) + 1;
    if (c.failStreak >= FAIL_HARD) c.mark = 2;
    else if (c.failStreak >= FAIL_WARN) c.mark = 1;
    c.ease = Math.max(1.3, c.ease - 0.2);
    c.interval = 0;
    c.stage = 1;
    c.due = now + 10 * 60000;
  } else {
    // a clean unaided recall walks the mark back: !! -> ! -> none
    c.failStreak = 0;
    c.mark = Math.max(0, (c.mark || 0) - 1);
    c.stage = Math.min(3, Math.max(2, c.stage + 1));
    c.ease = Math.min(3.2, c.ease + 0.06);
    c.interval = c.interval === 0 ? 3 : Math.max(2, Math.round(c.interval * c.ease));
    c.due = now + c.interval * DAY;
  }
  save();
}

/* "I forgot", said from the deck rather than inside a session — so it is not
   scored as a failure. No lapse, no ease penalty, no mark: the word is not
   being got wrong under test, its owner is telling us the promotion was
   premature. It undoes that promotion and nothing else.

   reps is deliberately left alone. A card with reps 0 reads as new, and
   buildQueue rations new cards to NEW_PER_SESSION while due ones flow up to
   SESSION_MAX — so zeroing it would make relearning the word slower, which is
   the opposite of what pressing this asks for. */
function demote(c) {
  c.stage = 1;              // out of the Learned box, back to the image step
  c.interval = 0;
  c.due = Date.now();       // not +10min like a miss: this was asked for
}

function forget(c) {
  if (boxOf(c) !== 'done') return;
  demote(c);
  saveNow();
  renderDeck();
  haptic('notify', 'warning');
  toast(t('tForgot'));
}

/* The bulk one asks first, and the single one does not, on purpose. One word is
   a shrug — press it by accident and that word turns up in the next session,
   which is the whole cost. The whole box is not: a stray tap would undo months
   of scheduling at once, and a hand moving across a phone finds buttons nobody
   meant to press. The count goes in the question, because "99" is what makes
   somebody stop and read it. */
function forgetAll() {
  const all = db.cards.filter(c => boxOf(c) === 'done');
  if (!all.length) return;
  confirmAsk(t('confirmForgotAll', { n: all.length }), () => {
    all.forEach(demote);
    saveNow();
    renderDeck();
    haptic('notify', 'warning');
    toast(t('tForgotAll', { n: all.length }));
  });
}

const isNew = c => c.reps === 0;
const dueCards = () => db.cards.filter(c => !isNew(c) && c.due <= Date.now());
const newCards = () => db.cards.filter(isNew);

/* New words are seated first. They used to be appended after the whole due list
   and then cut off by a slice to SESSION_MAX — so the moment the backlog
   reached twenty, the queue was full before it ever reached them and no new
   word could be learned again until the backlog cleared. The better someone did
   with this app, the more impossible it became to use it for what it is for.

   mode 'new' steps out of the mixing entirely: the words just added, on their
   own, with the reviews waiting. It takes up to SESSION_MAX rather than
   NEW_PER_SESSION, because that smaller cap exists to stop new words crowding a
   review session — and there is no review session here to crowd. */
/* A set is one import: every card off a single list carries that import's batch
   id. Words typed in by hand carry none, and grouping those together as their
   own set is the right answer — the same person added them, a few at a time,
   for the same reason. */
const setOf = c => c.batch || null;
const byNewest = list => list.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

/* mode: nothing for the usual mixed session, 'new' for the newest set, or a
   batch id for one particular set.

   The newest set rather than merely the newest words: fifty arriving on top of
   twenty-five left over from last week used to run three sessions, the last of
   which was ten of each. Homework is not a pool, it is a stack of sets, and
   finishing one before starting the next is what somebody in a hurry means.

   A set takes its due cards along with its new ones, so a word failed ten
   minutes ago comes back inside the same set instead of waiting for a mixed
   session that was being avoided on purpose. */
function buildQueue(mode) {
  if (mode) {
    const fresh = byNewest(newCards());
    if (mode === 'new' && !fresh.length) return [];
    const set = mode === 'new' ? setOf(fresh[0]) : mode;
    const now = Date.now();
    return byNewest(db.cards.filter(c =>
      setOf(c) === set && (isNew(c) || c.due <= now))).slice(0, SESSION_MAX);
  }

  const fresh = newCards().slice(0, NEW_PER_SESSION);
  const due = dueCards()
    .sort((a, b) => ((b.mark || 0) - (a.mark || 0)) || (a.due - b.due))
    .slice(0, Math.max(0, SESSION_MAX - fresh.length));
  return due.concat(fresh);
}

/* ───────────── helpers ───────────── */
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, m =>
  ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' })[m]);

/* Only http(s) reaches an <img src>. Escaping already blocks attribute
   break-out; this blocks the scheme itself, which matters once leaderboard
   photo URLs start arriving from a server rather than from Telegram. */
const safeUrl = u => {
  const s = String(u || '').trim();
  if (/^https?:\/\//i.test(s)) return s;
  /* A same-origin path, for the leaderboard's own avatar proxy. The negative
     lookahead matters: "//evil.example/x" is a protocol-relative URL to another
     host entirely, and it would otherwise sail through as if it were a path. */
  if (/^\/(?!\/)/.test(s)) return s;
  return '';
};

/* JSON.parse turns a literal "__proto__" key into an *own* property, and
   Object.assign copies it with [[Set]] — which fires the prototype setter.
   Everything parsed from disk or from a user's file goes through this first. */
const BAD_KEYS = ['__proto__', 'constructor', 'prototype'];
function plain(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return {};
  const out = {};
  for (const k in o) {
    if (!Object.prototype.hasOwnProperty.call(o, k)) continue;
    if (BAD_KEYS.indexOf(k) >= 0) continue;
    out[k] = o[k];
  }
  return out;
}
const clampInt = (v, lo, hi, dflt) => {
  const n = Math.floor(Number(v));
  return isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};
const clampStr = (v, max) => String(v == null ? '' : v).slice(0, max);

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

function notify(msg) {
  if (tg && atLeast('6.2') && tg.showAlert) { try { tg.showAlert(msg); return; } catch (e) {} }
  try { window.alert(msg); } catch (e) { toast(msg); }
}

function confirmAsk(msg, cb) {
  if (tg && atLeast('6.2') && tg.showConfirm) tg.showConfirm(msg, ok => ok && cb());
  else if (window.confirm(msg)) cb();
}

/* animate a number rather than snapping it */
function countTo(el, to, dur) {
  const from = parseInt(el.textContent, 10) || 0;
  if (from === to || reduceMotion) { el.textContent = to; return; }
  const t0 = performance.now();
  const step = now => {
    const p = Math.min(1, (now - t0) / (dur || 620));
    el.textContent = Math.round(from + (to - from) * (1 - Math.pow(1 - p, 3)));
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/* A curated set rather than the system keyboard: a picker that always renders
   the same on every device, and a value we can bound. */
const EMOJIS = ['🙂','😎','🤩','😕','😭','🤔','😤','🥳',
                '🔥','🚀','💪','🎯','🧠','📚','⭐','🏆',
                '🌘','☕','🐯','🦊','🐧','🌸','🍀','⚡'];
const DEFAULT_EMOJI = EMOJIS[0];
const myEmoji = () => db.emoji || DEFAULT_EMOJI;

/* ---------- avatars ---------- */
function initialsOf(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  const a = Array.from(parts[0])[0] || '';
  const b = parts.length > 1 ? (Array.from(parts[1])[0] || '') : '';
  return (a + b).toLocaleUpperCase();
}
/* stable hash -> the same name always lands on the same tint */
function tintOf(key) {
  const s = String(key || '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h) % 5;
}
function avatarHTML(name, photo, extra) {
  const src = safeUrl(photo);
  return '<span class="av av-t' + tintOf(name) + (extra ? ' ' + extra : '') + '">' +
    (src ? '<img src="' + esc(src) + '" alt="" loading="lazy">' : '') +
    '<span class="av-ini">' + esc(initialsOf(name)) + '</span></span>';
}
function paintAvatar(el, name, photo) {
  const src = safeUrl(photo);
  el.className = 'av av-t' + tintOf(name) + (el.classList.contains('av-lg') ? ' av-lg' : '');
  el.innerHTML = (src ? '<img src="' + esc(src) + '" alt="" loading="lazy">' : '') +
    '<span class="av-ini">' + esc(initialsOf(name)) + '</span>';
}
/* error doesn't bubble, so catch it in the capture phase and drop the broken
   <img> — the initials underneath become visible again */
document.addEventListener('error', e => {
  const img = e.target;
  if (img && img.tagName === 'IMG' && img.parentElement &&
      img.parentElement.classList.contains('av')) img.remove();
}, true);

/* replay a CSS animation that may already be on the element */
/* Re-running a CSS animation traditionally means removing the class, reading a
   layout property to force a reflow, then adding it back. That read costs a full
   synchronous layout of the document -- 61ms of it per card change on a throttled
   phone, which was the stutter in the transition. Restarting the animation
   through the Web Animations API asks for the same thing without the layout. */
const CAN_GET_ANIM = typeof Element !== 'undefined' &&
                     typeof Element.prototype.getAnimations === 'function';

function reflow(el) { void el.offsetWidth; }

/* the same idea where a style change has to be applied before the next one:
   commit it on the next frame instead of forcing layout to flush it now */
function commitStyle(el, then) {
  if (CAN_GET_ANIM) { requestAnimationFrame(() => requestAnimationFrame(then)); return; }
  reflow(el); then();
}

function restart(el, cls) {
  el.classList.remove(cls);
  if (CAN_GET_ANIM) {
    el.classList.add(cls);
    el.getAnimations().forEach(an => { try { an.cancel(); an.play(); } catch (e) {} });
    return;
  }
  reflow(el);
  el.classList.add(cls);
}

/* ───────────── router ───────────── */
const SCREENS = ['home', 'deck', 'add', 'board', 'settings', 'import',
                 'review', 'quiz', 'type', 'done'];
let current = 'home';

function go(name) {
  // Import has no tab of its own — it lives under Add and keeps that tab lit
  const navName = name === 'import' ? 'add' : name;
  const from = ORDER.indexOf(current === 'import' ? 'add' : current), to = ORDER.indexOf(navName);
  document.body.dataset.dir = (from >= 0 && to >= 0 && from !== to)
    ? (to > from ? 'fwd' : 'back') : '';

  current = name;
  SCREENS.forEach(s => { $('screen-' + s).hidden = (s !== name); });

  const SESSIONS = ['review', 'quiz', 'type'];
  const inSession = SESSIONS.indexOf(name) >= 0 || name === 'done';
  $('nav').classList.toggle('hidden', inSession);
  document.body.classList.toggle('session', inSession);
  // reviewing is the one screen that owns the viewport outright: it must not
  // scroll, or the page slides about under a finger that is carrying a card.
  // The other two steps take the same treatment — their controls are pinned to
  // the bottom of the screen, and a page that scrolls under a keyboard moves
  // every key out from under the finger already on its way down.
  document.body.classList.toggle('reviewing', SESSIONS.indexOf(name) >= 0);
  document.querySelectorAll('.nav-i').forEach(b =>
    b.classList.toggle('is-on', b.dataset.goto === navName));
  movePill(navName);

  if (tg && tg.BackButton) {
    try {
      if (inSession || editingId || name === 'import') tg.BackButton.show();
      else tg.BackButton.hide();
    } catch (e) {}
  }

  flushSave();                       // the transition is over; land any deferred write
  if (name === 'home') renderHome();
  if (name === 'deck') renderDeck();
  if (name === 'add') {
    $('next-seq').textContent = '#' + (db.nextSeq || 1);
    // folded on every arrival, not just on reset: it is optional and it is tall.
    // The one exception is a word that already carries a mnemonic — openEdit has
    // filled the fields by now, so their contents decide.
    setTog(!!($('f-harm').value || $('f-scene').value), false);
  }
  if (name === 'import') impEnter();
  if (name === 'board') { renderBoard(); loadBoard(false); }
  if (name === 'settings') renderSettings();
  window.scrollTo(0, 0);
}

function movePill(name) {
  const pill = $('nav-pill');
  const it = document.querySelectorAll('.nav-i')[ORDER.indexOf(name)];
  if (!it) { pill.style.opacity = '0'; return; }
  pill.style.opacity = '1';
  pill.style.width = Math.max(0, it.offsetWidth - 10) + 'px';
  pill.style.setProperty('--pill-x', (it.offsetLeft + 5) + 'px');
}
window.addEventListener('resize', () => movePill(current));

/* ───────────── home ───────────── */
function renderHome() {
  const due = dueCards().length;
  const fresh = newCards().length;
  const total = db.cards.length;

  countTo($('st-due'), due);
  countTo($('st-new'), fresh);
  countTo($('st-total'), total);
  $('st-due').parentElement.classList.toggle('has', due > 0);
  // the new tile is a button; nothing to start when there is nothing new
  $('st-new').parentElement.classList.toggle('has', fresh > 0);
  $('st-new-go').disabled = fresh === 0;

  const c1 = db.cards.filter(c => c.stage === 1).length;
  const c2 = db.cards.filter(c => c.stage === 2).length;
  const c3 = db.cards.filter(c => c.stage === 3).length;
  const pct = total ? Math.round((c2 * 0.5 + c3) / total * 100) : 0;

  $('mastery-pct').textContent = pct + '%';
  $('bar').setAttribute('aria-valuenow', pct);
  /* Nothing to mark on an empty deck, and nothing to mark at 0% either: a notch
     pinned to the left edge is not a reading, it is a smudge. */
  $('bar-mark').hidden = !total || pct === 0;
  // let the bar paint at 0 first so the spring is visible
  requestAnimationFrame(() => {
    $('seg1').style.width = total ? (c1 / total * 100) + '%' : '0';
    $('seg2').style.width = total ? (c2 / total * 100) + '%' : '0';
    $('seg3').style.width = total ? (c3 / total * 100) + '%' : '0';
    $('bar-mark').style.left = pct + '%';
  });

  const run = liveStreak();
  countTo($('streak-n'), run);
  $('btn-streak').classList.toggle('lit', run > 0);
  // still standing, but today has not been spent on it yet
  $('btn-streak').classList.toggle('at-risk', run > 0 && !doneToday());

  /* A step carries its object, or — when it cannot be taken yet — the one
     short thing standing in the way, in the same slot. Never both, and never
     a sentence: the stat row above has already said how the deck stands.
     (The object itself is hidden by :disabled, in CSS.) */
  const step = (btn, meta, n, blocked) => {
    $(btn).disabled = !n;
    $(meta).textContent = n ? '' : t(blocked);
  };

  const n = Math.min(due + Math.min(fresh, NEW_PER_SESSION), SESSION_MAX);
  step('btn-start', 'cta-sub', n, total === 0 ? 'metaNoWords' : 'metaDone');

  /* Step two is not gated on anything being due — checking yourself on words
     you have already seen is the point of it. What it does need is enough of
     a deck to build wrong answers out of. */
  const qn = quizQueue().length;
  step('btn-quiz', 'quiz-sub', total >= QUIZ_OPTS ? qn : 0,
       total === 0 ? 'metaNoWords' : 'metaNeed3');

  /* Step three needs no distractors, only a word you have actually met —
     spelling one from nothing is impossible on a first meeting. */
  step('btn-type', 'type-sub', typeQueue().length,
       total === 0 ? 'metaNoWords' : 'metaAfter1');
}

/* ───────────── deck ───────────── */
let activeBox = 'learn';
const DECK_PAGE = 60;      // an imported deck can hold thousands; paint a page
let deckShown = DECK_PAGE;

function renderDeck() {
  const q = $('q').value.trim().toLowerCase();

  const counts = { learn: 0, done: 0, hard: 0 };
  db.cards.forEach(c => { counts[boxOf(c)]++; });
  $('box-n-learn').textContent = counts.learn;
  $('box-n-done').textContent = counts.done;
  $('box-n-hard').textContent = counts.hard;
  document.querySelectorAll('.box-tab').forEach(b => {
    const on = b.dataset.box === activeBox;
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-selected', String(on));
    b.classList.toggle('has', b.dataset.box === 'hard' && counts.hard > 0);
  });

  // hidden while searching: see the note on the button in index.html
  $('deck-forgot-all').hidden = !(activeBox === 'done' && counts.done > 0 && !q);

  const list = db.cards
    .filter(c => boxOf(c) === activeBox)
    .filter(c => !q ||
      c.korean.toLowerCase().includes(q) ||
      c.translation.toLowerCase().includes(q) ||
      (c.romanization || '').toLowerCase().includes(q) ||
      (c.harmonization || '').toLowerCase().includes(q))
    .sort((a, b) => b.createdAt - a.createdAt);

  $('deck-count').textContent = db.cards.length;
  const wrap = $('deck-list');
  const boxEmpty = { learn: 'boxEmptyLearn', done: 'boxEmptyDone', hard: 'boxEmptyHard' };
  const noneInBox = !list.length && !q;
  $('deck-empty').hidden = !noneInBox;
  $('deck-empty-sub').textContent = db.cards.length
    ? t(boxEmpty[activeBox]) : t('emptySub');
  $('deck-empty').querySelector('.empty-title').textContent =
    db.cards.length ? t('box' + activeBox.charAt(0).toUpperCase() + activeBox.slice(1)) : t('emptyTitle');
  $('deck-empty').querySelector('.btn').hidden = db.cards.length > 0;
  if (noneInBox) { wrap.innerHTML = ''; return; }

  if (db.cards.length && !list.length) {
    wrap.innerHTML = '<p class="empty-sub empty-note">' + esc(t('notFound')) + '</p>';
    return;
  }

  const page = list.slice(0, deckShown);
  wrap.innerHTML = page.map((c) => `
    <div class="row" data-id="${esc(c.id)}">
      <button type="button" class="row-main" data-act="edit">
        <div class="row-ko" lang="ko">${esc(c.korean)}</div>
        <div class="row-uz">${esc(c.translation)}${c.harmonization ? ' · ' + esc(c.harmonization) : ''}</div>
      </button>
      <div class="row-side">
        <span class="row-no tnum">#${esc(c.seq || '?')}</span>
        ${c.mark ? '<span class="row-mark" title="' + esc(t(c.mark >= 2 ? 'markHard' : 'markWarn')) + '">' + (c.mark >= 2 ? '!!' : '!') + '</span>' : ''}
        ${boxOf(c) === 'done'
          ? `<button type="button" class="chip chip-forgot" data-act="forgot"
                     aria-label="${esc(t('forgotAria', { w: c.korean }))}">${esc(t('forgot'))}</button>`
          /* Only the never-reviewed word wears a chip. The stage name used to
             print on every row in both other boxes, and it said nothing in
             either: in Problem words it is a constant, since mark >= 2 is only
             ever set alongside stage 1, so all thirteen rows read "with image";
             and in To learn the box title has already said the word is being
             learned, so the one fact left worth a badge is whether you have met
             it at all. A label on every row is not a label. */
          : c.stage === 0
            ? `<span class="chip chip-0">${esc(t('stage0'))}</span>`
            : ''}
        <button type="button" class="row-del" data-act="del" aria-label="${esc(t('delAria', { w: c.korean }))}">
          <svg viewBox="0 0 24 24" class="ico" aria-hidden="true"><path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 7l1 13h10l1-13"/></svg>
        </button>
      </div>
    </div>`).join('') + (list.length > page.length
      ? `<button type="button" class="btn btn-ghost btn-more" id="deck-more">` +
        esc(t('impMore')) + ' · ' +
        esc(t('impShowing', { a: page.length, b: list.length })) + `</button>`
      : '');
  stagger(wrap.querySelectorAll('.row'), 32, 320);
}

/* Animation delays are written through the CSSOM rather than a style="" in the
   markup: inline style attributes would force 'unsafe-inline' into the CSP. */
function stagger(nodes, step, cap) {
  for (let i = 0; i < nodes.length; i++) {
    nodes[i].style.animationDelay = Math.min(i * step, cap) + 'ms';
  }
}

$('q').addEventListener('input', () => { deckShown = DECK_PAGE; renderDeck(); });
$('boxes').addEventListener('click', e => {
  const b = e.target.closest('[data-box]');
  if (!b || b.dataset.box === activeBox) return;
  activeBox = b.dataset.box;
  deckShown = DECK_PAGE;
  haptic('select');
  renderDeck();
});

$('deck-forgot-all').addEventListener('click', () => { haptic('select'); forgetAll(); });

$('deck-list').addEventListener('click', e => {
  if (e.target.closest('#deck-more')) {
    deckShown += DECK_PAGE * 2; haptic('select'); renderDeck(); return;
  }
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const id = btn.closest('.row').dataset.id;
  const card = db.cards.find(c => c.id === id);
  if (!card) return;

  if (btn.dataset.act === 'edit') { haptic('select'); openEdit(card); return; }

  if (btn.dataset.act === 'forgot') { forget(card); return; }

  confirmAsk(t('confirmDel', { w: card.korean }), () => {
    const row = document.querySelector('.row[data-id="' + CSS.escape(id) + '"]');
    haptic('notify', 'warning');
    const drop = () => {
      db.cards = db.cards.filter(c => c.id !== id);
      tombstone(card.korean);
      saveNow(); renderDeck();
      toast(t('tDeleted'));
    };
    if (row && !reduceMotion) { row.classList.add('removing'); setTimeout(drop, 210); }
    else drop();
  });
});

/* ───────────── add / edit ───────────── */
let editingId = null;

function openEdit(card) {
  editingId = card.id;
  $('add-title').textContent = t('addEdit');
  $('btn-cancel').hidden = false;
  $('f-korean').value = card.korean;
  $('f-rom').value = card.romanization || '';
  $('f-uz').value = card.translation;
  $('f-harm').value = card.harmonization || '';
  $('f-scene').value = card.scene || '';
  clearErrors();
  go('add');
}

function resetForm() {
  editingId = null;
  $('add-title').textContent = t('addNew');
  $('btn-cancel').hidden = true;
  $('form-add').reset();
  setTog(false, false);                  // optional, so it starts folded away
  clearErrors();
}

/* ---------- the mnemonic block folds ----------
   Collapsed is a purely visual state: the inputs stay in the form and still
   save, so folding it can never lose what someone already typed. */
function setTog(open, animate) {
  const b = $('tog-block');
  if (!animate) b.classList.add('no-anim');
  b.classList.toggle('collapsed', !open);
  $('tog-head').setAttribute('aria-expanded', String(open));
  $('tog-body').inert = !open;           // keeps tab focus out of the fold
  if (!animate) { void b.offsetWidth; b.classList.remove('no-anim'); }
  markTog();
}
/* a folded block that still holds text shows a dot, so nothing hides silently */
function markTog() {
  $('tog-dot').classList.toggle('on',
    !!($('f-harm').value.trim() || $('f-scene').value.trim()));
}

function clearErrors() {
  ['korean', 'uz'].forEach(k => {
    $('e-' + k).hidden = true;
    $('f-' + k).closest('.field').classList.remove('invalid');
  });
}
function setError(k, msg) {
  const e = $('e-' + k);
  e.textContent = msg; e.hidden = false;
  const f = $('f-' + k).closest('.field');
  f.classList.remove('invalid'); void f.offsetWidth; f.classList.add('invalid');
}

$('form-add').addEventListener('submit', e => {
  e.preventDefault();
  clearErrors();

  const korean = $('f-korean').value.trim();
  const translation = $('f-uz').value.trim();
  let bad = null;

  if (!translation) { setError('uz', t('errUz')); bad = 'f-uz'; }
  if (!korean) { setError('korean', t('errKorean')); bad = 'f-korean'; }
  if (bad) { $(bad).focus(); haptic('notify', 'error'); return; }

  const data = {
    korean: korean,
    romanization: $('f-rom').value.trim(),
    translation: translation,
    harmonization: $('f-harm').value.trim(),
    scene: $('f-scene').value.trim()
  };

  if (editingId) {
    const c = db.cards.find(x => x.id === editingId);
    if (c) Object.assign(c, data);
    saveNow(); resetForm();
    haptic('notify', 'success');
    toast(t('tSaved'));
    go('deck');
  } else {
    db.cards.unshift(newCard(data));
    saveNow(); resetForm();
    haptic('notify', 'success');
    toast(t('tAdded'));
    $('f-korean').focus();
  }
});

$('btn-cancel').addEventListener('click', () => { resetForm(); go('deck'); });

$('tog-head').addEventListener('click', () => {
  const open = $('tog-block').classList.contains('collapsed');
  haptic('select');
  setTog(open, true);
});
$('f-harm').addEventListener('input', markTog);
$('f-scene').addEventListener('input', markTog);

/* ══════════════════════════════════════════════
   REVIEW SESSION
   ══════════════════════════════════════════════ */
let queue = [], idx = 0, flipped = false, busy = false, flipGuard = 0;
/* run  — how many right in a row, reset by a miss
   said — milestones already spoken, so none of them fires twice */
const newStats = () => ({ total: 0, direct: 0, startedAt: Date.now(),
                          run: 0, said: {}, lastCheerAt: 0 });
let stats = newStats();
/* the two steps share the done screen and the stats behind it, and they never
   run at once — this is which of them the numbers belong to */
let sessionMode = 'review';

/* ═══════════════ MID-SESSION CHEERS ═══════════════
   A session is a list of questions, and a list is a thing you get through.
   These are the few moments where the app looks up and says something — the
   difference between grinding and getting somewhere.

   Restraint is the whole design. Something that fires on every third answer
   stops being a reward and becomes furniture you learn to ignore, so a full
   twenty-card session earns at most four of these and usually two. They also
   only ever land on a right answer: "halfway there" immediately after a miss
   reads as the app not paying attention.
   ═════════════════════════════════════════════════ */
const RUN_AT = [5, 12, 20];        // runs worth remarking on
const HALF_MIN = 10;               // shorter than this and a middle means nothing
const CHEER_GAP = 3;               // answers that must pass between two of these

let cheerTimer = 0;

function cheer(msg) {
  const el = $('cheer');
  el.textContent = msg;
  el.hidden = false;
  // restart the animation even if one is still running
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
  haptic('impact', 'light');
  sfx('cheer');
  clearTimeout(cheerTimer);
  cheerTimer = setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => { el.hidden = true; }, reduceMotion ? 0 : 260);
  }, reduceMotion ? 1100 : 1500);
}

/* Called once per graded answer, from all three steps. `done` and `len` are
   whatever that step is already showing in its own counter, so the halfway
   mark means the same thing everywhere. */
function cheerCheck(right, done, len) {
  if (!right) { stats.run = 0; return; }
  stats.run++;

  /* Two of these on consecutive answers is worse than one: they stop reading
     as moments and start reading as chatter. The halfway mark is the one that
     yields, because its condition stays true — it simply lands a little later,
     and "halfway" is still honest a couple of answers past the middle. A run
     milestone suppressed here is lost, which is fine: the only thing that can
     suppress it is a cheer the user just saw. */
  const tooSoon = stats.lastCheerAt && done - stats.lastCheerAt < CHEER_GAP;

  if (RUN_AT.indexOf(stats.run) >= 0 && !stats.said['r' + stats.run] && !tooSoon) {
    stats.said['r' + stats.run] = 1;
    stats.lastCheerAt = done;
    cheer(t('cheerRun', { n: stats.run }));
    return;
  }
  /* Deferred while a run is one answer away, so the earned one gets the slot
     and this one takes the next. */
  const runNext = RUN_AT.indexOf(stats.run + 1) >= 0;
  if (!stats.said.half && !tooSoon && !runNext && len >= HALF_MIN && done * 2 >= len) {
    stats.said.half = 1;
    stats.lastCheerAt = done;
    cheer(t('cheerHalf'));
  }
}

/* a session that ends mid-cheer should not leave one hanging over the done
   screen, and a new session must not inherit the last one's */
function clearCheer() {
  clearTimeout(cheerTimer);
  const el = $('cheer');
  el.classList.remove('show');
  el.hidden = true;
}

const cardInner = $('card-inner');
const cardTilt = $('card-tilt');
const cardLift = $('card-lift');
const deckEl = $('deck');
const faceBack = $('face-back');

function startSession(mode) {
  if (breakBlocked()) return;
  queue = buildQueue(mode);
  if (!queue.length) { toast(t('tNothing')); return; }
  idx = 0;
  sessionMode = 'review';
  stats = newStats();
  clearCheer();
  go('review');
  showCard(true);
}

function showCard(first) {
  const c = queue[idx];
  if (!c) return finishSession();

  // reset the flip with no visible motion
  resetTilt(true);
  resetSwipe();               // inside resetTilt's transition-free window
  cardLift.classList.remove('flipping', 'out-up', 'out-down');
  faceBack.classList.remove('reveal');
  const prev = cardInner.style.transition;
  cardInner.style.transition = 'none';
  cardInner.classList.remove('flipped');
  cardInner.getAnimations && cardInner.getAnimations().forEach(an => {
    try { an.cancel(); } catch (e) {}          // drop the in-flight flip
  });
  if (!CAN_GET_ANIM) reflow(cardInner);
  cardInner.style.transition = prev || '';
  flipped = false;

  $('face-front').removeAttribute('inert');
  faceBack.setAttribute('inert', '');

  $('c-korean').textContent = c.korean;
  $('b-korean').textContent = c.korean;
  $('b-rom').textContent = c.romanization || '';
  $('b-rom').style.display = c.romanization ? '' : 'none';
  $('b-uz').textContent = c.translation;
  $('card-no').textContent = c.seq || '';
  $('card-no-b').textContent = c.seq || '';
  const mk = $('card-mark');
  mk.hidden = !c.mark;
  if (c.mark) {
    mk.textContent = c.mark >= 2 ? '!!' : '!';
    mk.classList.toggle('hard', c.mark >= 2);
    mk.setAttribute('aria-label', t(c.mark >= 2 ? 'markHard' : 'markWarn'));
    restart(mk, 'card-mark');
  }

  /* The image stays shut until it is asked for. Seeing the answer and the
     mnemonic together costs the retrieval; a card with no mnemonic at all
     hides the panel rather than offering a toggle that reveals nothing. */
  const hasMnem = !!(c.harmonization || c.scene);
  $('mnem').hidden = !hasMnem;
  // the word block is centred by a pair of auto margins; hiding the panel takes
  // one of them away, so the other end needs replacing or the text sinks
  faceBack.classList.toggle('no-mnem', !hasMnem);
  $('b-harm').textContent = c.harmonization || '';
  $('b-harm').style.display = c.harmonization ? '' : 'none';
  $('b-scene').textContent = c.scene || '';
  $('b-scene').style.display = c.scene ? '' : 'none';
  if (hasMnem) setMnem(false);


  // how much of the stack is still behind this card
  const left = queue.length - idx - 1;
  deckEl.classList.toggle('last-1', left === 1);
  deckEl.classList.toggle('last-0', left <= 0);

  $('rv-count').textContent = (idx + 1) + '/' + queue.length;
  $('rv-fill').style.width = (idx / queue.length * 100) + '%';
  $('rv-fill').parentElement.setAttribute('aria-valuenow', Math.round(idx / queue.length * 100));

  cardLift.classList.remove('in');
  if (!first && !CAN_GET_ANIM) reflow(cardLift);
  try {
    if (canSpeak() && (window.speechSynthesis.speaking || window.speechSynthesis.pending)) {
      window.speechSynthesis.cancel();
    }
  } catch (e) {}
  $('say-front').classList.remove('on');
  cardLift.classList.add('in');
}

function setMnem(open) {
  $('mnem').classList.toggle('collapsed', !open);
  $('mnem-toggle').setAttribute('aria-expanded', String(open));
  $('mnem-toggle-txt').textContent = open ? t('hideImg') : t('showImg');
}

/* ---------- speech ----------
   Web Speech is built into every modern browser: no API, no key, no per-word
   cost, and it plays instantly with no network. What it needs is a Korean
   voice installed on the device — common on phones sold in Korea, less so
   elsewhere — so a missing voice is reported rather than silently swallowed. */
const canSpeak = () => typeof window.speechSynthesis !== 'undefined' &&
                       typeof window.SpeechSynthesisUtterance !== 'undefined';
let koVoice = null, voicesRead = false, warnedNoVoice = false;

function findKoVoice() {
  if (!canSpeak()) return;
  let list = [];
  try { list = window.speechSynthesis.getVoices() || []; } catch (e) { return; }
  if (!list.length) return;                 // Chrome fills this in asynchronously
  voicesRead = true;
  koVoice = list.find(v => /^ko(-|_|$)/i.test(v.lang || '')) ||
            list.find(v => /korean|\ud55c\uad6d/i.test(v.name || '')) || null;
  // the card's speaker and the quiz's are the same button in two places
  document.querySelectorAll('.say').forEach(b => b.classList.toggle('mute', !koVoice));
}
if (canSpeak()) {
  findKoVoice();
  try { window.speechSynthesis.addEventListener('voiceschanged', findKoVoice); } catch (e) {}
}

let sayTimer;
function sayKorean(text, btn) {
  if (!text) return;
  // installing a voice cannot help when there is no engine at all, so no path here
  if (!canSpeak()) { notify(t('noVoice')); return; }

  try {
    // iOS wedges after a few utterances unless the queue is cleared, but on
    // Chrome a cancel() immediately before speak() can swallow the new one.
    // Clearing only when something is actually queued satisfies both.
    if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
      window.speechSynthesis.cancel();
    }
    const u = new SpeechSynthesisUtterance(String(text).slice(0, 120));
    u.lang = 'ko-KR';
    if (koVoice) u.voice = koVoice;
    u.rate = 0.9;                           // a learner needs it a shade slower

    let started = false;
    const done = () => {
      clearTimeout(sayTimer);
      if (btn) btn.classList.remove('on');
    };
    u.onstart = () => { started = true; if (btn) btn.classList.add('on'); };
    u.onend = done;
    u.onerror = done;

    window.speechSynthesis.speak(u);
    haptic('impact', 'light');

    // Nothing throws when a language is missing — it just never speaks. If the
    // engine has not started by now, say so once instead of leaving them tapping.
    clearTimeout(sayTimer);
    sayTimer = setTimeout(() => {
      if (!started) {
        done();
        if (!warnedNoVoice) {
          warnedNoVoice = true;
          notify(t('noVoice') + '\n\n' + voiceHelp());
        }
      }
    }, 900);
  } catch (e) {
    if (btn) btn.classList.remove('on');
    toast(t('noVoice'));
  }
}

/* Fire on pointerdown, not click. The button sits inside a `perspective` +
   `preserve-3d` stage, where a press and a release a pixel apart resolve their
   click to a common ancestor -- the card face -- and the button never hears it.
   Pressing also means the audio starts on touch rather than on release. */
let sayPressedAt = 0;
function saySeq() {
  const c = queue[idx];
  sayKorean(c ? c.korean : $('c-korean').textContent, $('say-front'));
}
$('say-front').addEventListener('pointerdown', e => {
  e.stopPropagation();
  sayPressedAt = Date.now();
  saySeq();
});
/* keyboard activation produces a click with no pointer before it */
$('say-front').addEventListener('click', e => {
  e.stopPropagation();
  if (Date.now() - sayPressedAt < 700) return;   // the press already spoke
  saySeq();
});

/* ---------- pointer-tracked tilt ----------
   The card leans *toward* the finger. rotateY must be negative on the right
   so the touched edge comes forward; the reverse reads as pushing it away.
   Rect is cached per gesture — reading it per move forces layout every frame. */
const ptr = { down: false, id: null, rect: null, x0: 0, y0: 0, moved: 0, t0: 0,
              raf: 0, ev: null, tx: 0, ty: 0, mx: 50, my: 50,
              /* the gesture started on the empty band around the card rather
                 than on the card itself: it may carry, but it must not lean
                 the card toward a finger that is not on it, and it may not
                 turn the card over */
              offCard: false };

function writeTilt() {
  ptr.raf = 0;
  if (swipe.on) return writeSwipe();
  if (reduceMotion) return;
  // a drag that began beside the card still carries it, but the card does not
  // lean toward a finger that never touched it
  if (ptr.offCard) return;
  const r = ptr.rect;
  if (!r || !r.width) return;
  const px = Math.min(1, Math.max(0, (ptr.ev.x - r.left) / r.width)) - 0.5;
  const py = Math.min(1, Math.max(0, (ptr.ev.y - r.top) / r.height)) - 0.5;
  ptr.ty = -px * 2 * TILT_MAX;
  ptr.tx = py * 2 * TILT_MAX;
  const s = cardTilt.style;
  s.setProperty('--tx', ptr.tx.toFixed(2) + 'deg');
  s.setProperty('--ty', ptr.ty.toFixed(2) + 'deg');
  // the back face is mirrored, so mirror the highlight with it
  s.setProperty('--mx', ((flipped ? -px : px) * 100 + 50).toFixed(1) + '%');
  s.setProperty('--my', (py * 100 + 50).toFixed(1) + '%');
}
/* coalesce to one style write per frame, newest event wins */
function trackTo(cx, cy) {
  ptr.ev = { x: cx, y: cy };
  if (!ptr.raf) ptr.raf = requestAnimationFrame(writeTilt);
}

function resetTilt(instant) {
  ptr.down = false; ptr.rect = null; ptr.offCard = false;
  if (ptr.raf) { cancelAnimationFrame(ptr.raf); ptr.raf = 0; }
  cardTilt.classList.remove('tracking');
  if (instant) {
    cardTilt.style.transition = 'none';
    requestAnimationFrame(() => { cardTilt.style.transition = ''; });
  }
  ptr.tx = ptr.ty = 0;
  const s = cardTilt.style;
  s.setProperty('--tx', '0deg');
  s.setProperty('--ty', '0deg');
  s.setProperty('--ps', '1');
  s.setProperty('--sheen-o', '0');
  cardTilt.style.willChange = '';
}

/* ---------- swipe to grade ----------
   Left is the red cross, right is the green tick: the same two answers the
   buttons give, reached without moving your thumb to them. It is armed only
   once the answer is showing — a verdict on a word you have not seen yet would
   be meaningless, and the front of the card belongs to tap-to-flip. */
const swipe = { on: false, dx: 0, dy: 0, w: 0, need: 0, armed: false,
                vx: 0, lx: 0, lt: 0 };
const tintEls = [$('swipe-tint'), $('swipe-veil')];   // behind the card, and in front
const gradeEl = $('grade');
const gBtn = {
  fail: document.querySelector('.g[data-g="fail"]'),
  direct: document.querySelector('.g[data-g="direct"]')
};

/* the button the card is being carried toward swells to meet it */
function leanGrade(right, p) {
  gBtn.fail.style.setProperty('--gp', right ? '0' : p);
  gBtn.direct.style.setProperty('--gp', right ? p : '0');
}

function beginSwipe() {
  swipe.on = true; swipe.armed = false;
  swipe.dx = swipe.dy = 0; swipe.vx = 0;
  swipe.lx = ptr.x0; swipe.lt = performance.now();
  swipe.w = (ptr.rect && ptr.rect.width) || cardInner.offsetWidth || 320;
  /* far enough that it cannot happen by accident, near enough to reach with a
     thumb that is already resting on the card */
  swipe.need = Math.max(58, Math.min(swipe.w * 0.3, 130));

  // the card is being carried now, not pressed: drop the lean and the shine
  const s = cardTilt.style;
  s.setProperty('--tx', '0deg');
  s.setProperty('--ty', '0deg');
  s.setProperty('--ps', '1');
  s.setProperty('--sheen-o', '0');
  cardTilt.style.willChange = 'transform';
  cardTilt.classList.add('tracking');
  cardTilt.classList.remove('flinging');
  gradeEl.classList.add('tracking');
  tintEls.forEach(el => el.classList.remove('fade'));   // colour tracks, not trails
  /* The two buttons are the read-out for a swipe: which verdict, and how close
     it is to landing. On the front they sit behind "tap to see the answer", so
     a swipe started there would drag blind. They come out for the gesture and
     go back if it is abandoned. */
}

function writeSwipe() {
  const dx = swipe.dx;
  const right = dx > 0;
  const p = Math.min(1, Math.abs(dx) / swipe.need);
  const e = p * p * (3 - 2 * p);      // ease the feedback in, not the movement
  const s = cardTilt.style;
  s.setProperty('--sx', dx.toFixed(1) + 'px');
  // a little of the vertical, so the card feels held rather than railed
  s.setProperty('--sy', (swipe.dy * 0.3).toFixed(1) + 'px');
  s.setProperty('--sr', (Math.max(-1, Math.min(1, dx / swipe.w * 1.7)) * SWIPE_ROT).toFixed(2) + 'deg');

  leanGrade(right, e.toFixed(3));
  paintTint(right, e * 0.92);

  // one tap of feedback at the line, so the commit point can be felt blind
  if ((p >= 1) !== swipe.armed) {
    swipe.armed = p >= 1;
    if (swipe.armed) haptic('impact', 'light');
  }
}

/* Past the line, or thrown hard enough in the direction it is already going.
   Velocity matters on its own: a short fast flick reads as decisive. */
function endSwipe(released) {
  const dx = swipe.dx, right = dx > 0;
  // a throw is only a throw if the finger actually left the glass
  const flick = released && Math.abs(swipe.vx) > SWIPE_FLICK && Math.abs(dx) > 26 &&
                (swipe.vx > 0) === right;
  /* Distance counts even when the pointer was cancelled rather than released —
     the host taking the touch back after the card is already past the line
     should not quietly undo a choice that was plainly made. */
  const commit = Math.abs(dx) >= swipe.need || flick;
  swipe.on = false;
  // both let go of the finger here: what follows is eased, not dragged
  gradeEl.classList.remove('tracking');
  if (commit) flingCard(right); else cancelSwipe();
  return commit;                        // the caller decides whether it was a tap
}

function cancelSwipe() {
  const s = cardTilt.style;
  s.setProperty('--sx', '0px');
  s.setProperty('--sy', '0px');
  s.setProperty('--sr', '0deg');      // the spring on .card-tilt carries it home
  leanGrade(true, '0');               // either way, both settle back to rest
  fadeTint();
  cardTilt.style.willChange = '';
}

function paintTint(right, o) {
  if (reduceMotion) return;
  tintEls.forEach(el => {
    el.style.setProperty('--sw-c', right ? 'var(--yes)' : 'var(--no)');
    el.style.setProperty('--sw-x', right ? '100%' : '0%');
    el.style.opacity = o.toFixed(3);
  });
}

function fadeTint() {
  tintEls.forEach(el => { el.classList.add('fade'); el.style.opacity = '0'; });
}

function flingCard(right) {
  const g = right ? 'direct' : 'fail';
  if (!reduceMotion) {
    const dist = (window.innerWidth || 400) * 0.9 + swipe.w * 0.6;
    cardTilt.classList.add('flinging');
    const s = cardTilt.style;
    s.setProperty('--sx', (right ? dist : -dist).toFixed(0) + 'px');
    s.setProperty('--sr', ((right ? 1 : -1) * (SWIPE_ROT + 5)) + 'deg');
    cardTilt.style.opacity = '0';
    // the room flashes the verdict, then lets go of it
    paintTint(right, 0.95);
    commitStyle(tintEls[0], fadeTint);
  }
  gradeCard(g, true);
}

/* wipe the carry with no motion of its own — the next card must not slide in
   from wherever the last one was thrown */
function resetSwipe() {
  swipe.on = false; swipe.armed = false; swipe.dx = swipe.dy = 0;
  cardTilt.classList.remove('flinging');
  gradeEl.classList.remove('tracking');
  leanGrade(true, '0');
  const s = cardTilt.style;
  s.setProperty('--sx', '0px');
  s.setProperty('--sy', '0px');
  s.setProperty('--sr', '0deg');
  cardTilt.style.opacity = '';
  fadeTint();                 // nothing is being carried, so nothing is lit
}

cardInner.addEventListener('pointerdown', e => {
  if (busy || e.target.closest('.mnem-toggle, .say')) return;
  ptr.down = true; ptr.id = e.pointerId;
  ptr.rect = cardInner.getBoundingClientRect();   // cached for the whole gesture
  ptr.x0 = e.clientX; ptr.y0 = e.clientY; ptr.moved = 0;
  ptr.t0 = performance.now();
  try { cardInner.setPointerCapture(e.pointerId); } catch (err) {}
  // the gesture is still followed with motion turned down — carrying a card is
  // the user's own movement — but nothing leans, presses or shines
  if (reduceMotion) return;
  cardTilt.style.willChange = 'transform';
  cardTilt.classList.add('tracking');
  cardTilt.style.setProperty('--ps', PRESS_SCALE);
  cardTilt.style.setProperty('--sheen-o', '1');
  trackTo(e.clientX, e.clientY);
});

cardInner.addEventListener('pointermove', e => {
  if (!ptr.down || e.pointerId !== ptr.id) return;
  const dx = e.clientX - ptr.x0, dy = e.clientY - ptr.y0;
  ptr.moved = Math.max(ptr.moved, Math.hypot(dx, dy));

  /* A drag becomes a swipe once it is clearly sideways. Committing to one or
     the other early means a lean never turns into an accidental verdict.

     Either face. Knowing a word without turning the card is the fastest a
     review gets, and requiring the flip first taxed exactly the answers
     somebody was surest of. */
  if (!swipe.on && !busy &&
      Math.abs(dx) > SWIPE_ARM && Math.abs(dx) > Math.abs(dy) * 1.15) beginSwipe();

  if (swipe.on) {
    const now = performance.now(), dt = now - swipe.lt;
    // smoothed, so one stuttering frame near release cannot fake a flick
    if (dt > 0) swipe.vx = swipe.vx * 0.55 + ((e.clientX - swipe.lx) / dt) * 0.45;
    swipe.lx = e.clientX; swipe.lt = now;
    swipe.dx = dx; swipe.dy = dy;
  }
  trackTo(e.clientX, e.clientY);
});

/* touch-action states our intent, but it is only consulted for the axis the
   nearest scroll container cannot handle, and hosts differ on where that walk
   stops. Refusing the default outright is the guarantee: the moment a drag is
   clearly sideways it is ours, and no scroller may take it back mid-swipe.
   Vertical is left alone, so a long mnemonic can still be read. */
cardInner.addEventListener('touchmove', e => {
  if (!ptr.down) return;
  const t = e.touches && e.touches[0];
  if (!t) return;
  const dx = t.clientX - ptr.x0, dy = t.clientY - ptr.y0;
  if (swipe.on || (Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(dy))) {
    e.preventDefault();
  }
}, { passive: false });

function releasePointer(e, flip) {
  if (!ptr.down || (e && e.pointerId !== ptr.id)) return;
  const swiping = swipe.on;
  const quick = performance.now() - ptr.t0 < 900;
  const tapped = ptr.moved < TAP_SLOP && quick;
  resetTilt(false);                    // clears 'tracking', so the spring is back

  /* A swipe arms at 11px and a tap is forgiven up to 14, so a thumb that slides
     a little arms a swipe nobody meant. That did not matter while swiping
     needed the back face; on the front it would swallow the tap that turns the
     card, which is the one thing the screen asks for. A swipe that decided
     nothing is still a tap. */
  if (swiping && endSwipe(flip)) return;
  if (flip && tapped && !reduceMotion) doFlip(!flipped);
}
cardInner.addEventListener('pointerup', e => releasePointer(e, true));
cardInner.addEventListener('pointercancel', e => releasePointer(e, false));

/* pointer events cover mouse+touch; this is the keyboard and no-pointer path */
cardInner.addEventListener('click', e => {
  if (e.target.closest('.mnem-toggle, .say')) return;
  if (Date.now() - sayPressedAt < 700) return;   // retargeted from the speaker
  if (!e.detail) { doFlip(!flipped); return; }   // detail 0 = synthetic (keyboard)
  // the pointer path flips on release; this is only the reduced-motion case,
  // and a drag that ended here was a swipe or a scratch, not a tap
  if (reduceMotion && ptr.moved <= TAP_SLOP) doFlip(!flipped);
});
cardInner.addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); doFlip(!flipped); }
});

/* ---------- carrying the card from beside it ----------
   The card is centred in the stage and the stage is most of the screen, so on
   a tall phone the bottom of the card is still a stretch from where a thumb
   rests — and the band between the card and the two buttons answered to
   nothing at all. It carries the card now: a sideways drag anywhere in the
   stage is the same gesture, armed at the same threshold, reaching the same
   verdict, without the hand having to travel up the phone to start it.

   It is reach, not a control. Nothing is drawn there, a tap does nothing, and
   the card is not leaned by it — a card cannot tilt toward a finger that is
   not touching it. Everything else is the swipe that already existed. */
const stageEl = $('card-stage');

stageEl.addEventListener('pointerdown', e => {
  if (busy || ptr.down) return;
  if (e.target.closest('#card-inner')) return;   // the card speaks for itself
  if (!queue[idx]) return;                       // nothing to carry
  ptr.down = true; ptr.id = e.pointerId; ptr.offCard = true;
  ptr.rect = cardInner.getBoundingClientRect();
  ptr.x0 = e.clientX; ptr.y0 = e.clientY; ptr.moved = 0;
  ptr.t0 = performance.now();
  try { stageEl.setPointerCapture(e.pointerId); } catch (err) {}
});

stageEl.addEventListener('pointermove', e => {
  if (!ptr.down || !ptr.offCard || e.pointerId !== ptr.id) return;
  const dx = e.clientX - ptr.x0, dy = e.clientY - ptr.y0;
  ptr.moved = Math.max(ptr.moved, Math.hypot(dx, dy));

  // the same test the card uses, so both entrances arm at the same moment
  if (!swipe.on && !busy &&
      Math.abs(dx) > SWIPE_ARM && Math.abs(dx) > Math.abs(dy) * 1.15) beginSwipe();

  if (swipe.on) {
    const now = performance.now(), dt = now - swipe.lt;
    if (dt > 0) swipe.vx = swipe.vx * 0.55 + ((e.clientX - swipe.lx) / dt) * 0.45;
    swipe.lx = e.clientX; swipe.lt = now;
    swipe.dx = dx; swipe.dy = dy;
  }
  trackTo(e.clientX, e.clientY);          // rAF-throttled, same as the card
});

function releaseStage(e) {
  if (!ptr.down || !ptr.offCard || (e && e.pointerId !== ptr.id)) return;
  const swiping = swipe.on;
  resetTilt(false);                        // clears ptr.down and ptr.offCard
  if (swiping) endSwipe(!!e && e.type === 'pointerup');
  // no tap-to-flip here: a tap on empty space is not a request for anything
}
stageEl.addEventListener('pointerup', releaseStage);
stageEl.addEventListener('pointercancel', releaseStage);

/* Same reasoning as the card's own touchmove: once a drag is clearly sideways
   it is ours, and no ancestor may take it back mid-carry. Vertical is left
   alone here too, so nothing that scrolls stops scrolling. */
stageEl.addEventListener('touchmove', e => {
  if (!ptr.down || !ptr.offCard) return;
  const t = e.touches && e.touches[0];
  if (!t) return;
  const dx = t.clientX - ptr.x0, dy = t.clientY - ptr.y0;
  if (Math.abs(dx) > SWIPE_ARM && Math.abs(dx) > Math.abs(dy)) e.preventDefault();
}, { passive: false });

/* ---------- the flip ---------- */
function doFlip(toBack) {
  if (busy) return;
  busy = true;
  flipped = toBack;

  cardInner.classList.toggle('flipped', toBack);
  cardLift.classList.remove('in');   // don't let the entrance fight the flip lift
  restart(cardLift, 'flipping');
  haptic('impact', 'light');

  /* Both beats below are tied to where --sp-flip actually crosses 90°, not to
     half the duration. The spring is front-loaded, so the back face comes into
     view about 43ms in — a fifth of the way through, not half. These were set
     against the old, slower curve; they move with it. */
  if (toBack) {
    faceBack.classList.remove('reveal');
    setTimeout(() => { if (flipped) restart(faceBack, 'reveal'); }, reduceMotion ? 0 : 115);
  } else {
    faceBack.classList.remove('reveal');
  }

  // hand hit-testing over once the new face is the one being shown
  clearTimeout(flipGuard);
  flipGuard = setTimeout(() => {
    $('face-front').toggleAttribute('inert', flipped);
    faceBack.toggleAttribute('inert', !flipped);
    busy = false;                 // interruptible: a second tap reverses mid-settle
  }, reduceMotion ? 0 : 100);
}

/* ---------- grading ---------- */
function gradeCard(g, swiped) {
  if (busy) return;
  if (breakBlocked()) return;
  const c = queue[idx];
  if (!c) return;

  applyGrade(c, g);
  touchStreak();
  stats.total++;
  if (g === 'direct') stats.direct++;
  haptic('impact', g === 'fail' ? 'rigid' : 'medium');
  /* three grades here, two sounds: "via the image" is still a recall, so it
     gets the same yes as an unaided one. The tone is not a score. */
  sfx(g === 'fail' ? 'wrong' : 'right');

  const btn = document.querySelector('.g[data-g="' + g + '"]');
  if (btn && !reduceMotion) restart(btn, 'chosen');

  // eslay olmagan so'z shu mashq ichida yana qaytadi
  if (g === 'fail' && queue.length < SESSION_MAX + 6) queue.push(c);

  /* after the re-queue, so the length this measures against is the length the
     counter is about to show — a missed card makes the session longer */
  cheerCheck(g !== 'fail', idx + 1, queue.length);

  busy = true;
  cardLift.classList.remove('in', 'flipping');
  /* a swiped card is already on its way out sideways; the scripted exit would
     fight it, and resetting the tilt would cut the throw off mid-air */
  if (!swiped) {
    resetTilt(true);
    cardLift.classList.add(g === 'fail' ? 'out-down' : 'out-up');
  }
  deckEl.classList.add('promote');   // the stack steps forward as the card leaves

  const advance = () => {
    idx++;
    // snap the ghosts back while they're hidden under the incoming card
    deckEl.classList.add('no-anim');
    deckEl.classList.remove('promote');
    if (CAN_GET_ANIM) {
      deckEl.getAnimations({ subtree: true }).forEach(an => { try { an.cancel(); } catch (e) {} });
    } else { reflow(deckEl); }
    deckEl.classList.remove('no-anim');
    busy = false;
    showCard(false);
  };
  if (reduceMotion) advance(); else setTimeout(advance, 210);
}

function fireBurst(id) {
  const b = $(id || 'burst');
  b.innerHTML = '';
  if (reduceMotion) return;
  const tones = ['var(--accent)', 'var(--accent-soft)', 'var(--text)'];
  for (let i = 0; i < 14; i++) {
    const s = document.createElement('i');
    const a = (i / 14) * Math.PI * 2 + 0.35;
    const d = 74 + (i % 4) * 24;
    s.style.setProperty('--bx', (Math.cos(a) * d).toFixed(1) + 'px');
    s.style.setProperty('--by', (Math.sin(a) * d).toFixed(1) + 'px');
    s.style.setProperty('--br', (i % 2 ? 200 : -200) + 'deg');
    s.style.background = tones[i % 3];
    s.style.animationDelay = (i * 13) + 'ms';
    b.appendChild(s);
  }
}

function finishSession() {
  clearTimeout(qz.timer); clearTimeout(tp.timer);
  clearCheer();          // nothing left hanging over the done screen
  const mins = Math.max(1, Math.round((Date.now() - stats.startedAt) / 60000));
  const well = stats.direct >= stats.total * 0.6;
  const praise = { review: ['doneOk', 'doneGood'], quiz: ['quizOk', 'quizGood'],
                   type: ['typeOk', 'typeGood'] }[sessionMode];
  $('done-sub').textContent = t(praise[well ? 1 : 0]);
  // the middle figure counts unaided recalls after step one and right answers
  // after the other two — not the same thing, so not the same word
  $('d-direct-lbl').textContent = t(sessionMode === 'review' ? 'dDirect' : 'dCorrect');
  haptic('notify', 'success');
  sfx('finish');
  go('done');
  $('d-total').textContent = '0';
  $('d-direct').textContent = '0';
  $('d-time').textContent = mins + 'm';
  fireBurst('burst');
  setTimeout(() => {
    countTo($('d-total'), stats.total);
    countTo($('d-direct'), stats.direct);
  }, 340);
}

function quitSession() {
  clearTimeout(qz.timer); clearTimeout(tp.timer);
  if (stats.total > 0) finishSession();
  else go('home');
}

/* ───────────── review events ───────────── */
/* wrapped, not passed: handed to addEventListener directly, the click Event
   would arrive as startSession's mode argument */
$('btn-start').addEventListener('click', () => startSession());

$('st-new-go').addEventListener('click', () => { haptic('select'); startSession('new'); });

$('imp-learn').addEventListener('click', () => {
  if (!impBatch) return;
  haptic('select');
  startSession(impBatch);
});
$('btn-quit').addEventListener('click', quitSession);
$('btn-done').addEventListener('click', () => go('home'));

$('mnem-toggle').addEventListener('click', e => {
  e.stopPropagation();
  haptic('select');
  setMnem($('mnem').classList.contains('collapsed'));
});
$('mnem-toggle').addEventListener('pointerdown', e => e.stopPropagation());

$('grade').addEventListener('click', e => {
  const b = e.target.closest('[data-g]');
  if (b) gradeCard(b.dataset.g);
});

/* keyboard: space to flip, 1/2/3 to grade */
document.addEventListener('keydown', e => {
  if (current !== 'review') return;
  if (e.target.matches('input,textarea')) return;
  if (!flipped && (e.code === 'Space' || e.key === 'Enter')) { e.preventDefault(); doFlip(true); return; }
  if (flipped) {
    // the arrows read as the same two directions the card is swiped in
    if (e.key === '1' || e.key === 'ArrowLeft') gradeCard('fail');
    if (e.key === '2' || e.key === 'ArrowRight') gradeCard('direct');
  }
});

/* ───────────── nav ───────────── */
document.addEventListener('click', e => {
  const b = e.target.closest('[data-goto]');
  if (!b) return;
  if (b.dataset.goto === 'add' && editingId) resetForm();
  haptic('select');
  go(b.dataset.goto);
});

/* ══════════════════════════════════════════════
   QUIZ — step two
   Step one asks you to grade yourself, and a learner who has just read the
   answer is a generous judge. This asks a question with a wrong answer in it,
   so the app does the judging. Same SRS, same session furniture: a right
   answer is graded exactly like an unaided recall, a wrong one exactly like
   a miss, and a missed word comes back before the session ends.
   ══════════════════════════════════════════════ */
let qz = { queue: [], idx: 0, flip: 0, now: null, locked: false, timer: 0 };

const qNorm = s => String(s == null ? '' : s).trim().toLowerCase();

function shuffled(arr) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = out[i]; out[i] = out[j]; out[j] = tmp;
  }
  return out;
}

/* What steps two and three are willing to ask about. Unlike the review they
   are not gated on anything being due — testing yourself on a word you met
   yesterday is the whole point — so once the due ones are served they carry
   on through the rest of the deck in a different order every time. */
function metQueue(tail) {
  const now = Date.now();
  const seen = db.cards.filter(c => !isNew(c));
  const due = seen.filter(c => c.due <= now)
    .sort((a, b) => ((b.mark || 0) - (a.mark || 0)) || (a.due - b.due));
  return due.concat(shuffled(seen.filter(c => c.due > now)), tail || []);
}

/* Words never seen at all come last: they belong to step one, and answering
   one here would be a guess — but three options make even a guess survivable,
   so the quiz will serve them rather than send the learner away empty. */
function quizQueue() { return metQueue(shuffled(newCards())).slice(0, SESSION_MAX); }

/* dir 0 — the Korean word is shown and the meaning is the answer
   dir 1 — the meaning is shown and the Korean word is the answer
   The wrong answers are other words from the same deck, which is what makes
   the question worth asking: they are all plausible, and telling them apart
   is the thing being learned. Returns null when the deck cannot furnish even
   one wrong answer for this word. */
function buildQuestion(card, dir) {
  const key = dir ? 'korean' : 'translation';
  const shown = dir ? 'translation' : 'korean';
  const right = String(card[key] || '').trim();
  if (!right) return null;
  const asked = qNorm(card[shown]);

  // a Set, not an object used as a map: a word translated "constructor" would
  // hit Object.prototype and be silently dropped from every question's options
  const taken = new Set([qNorm(right)]);
  const pool = [];
  for (let i = 0; i < db.cards.length; i++) {
    const c = db.cards[i];
    if (c.id === card.id) continue;
    /* Another card answering this very question cannot be one of the wrong
       answers. Two cards both meaning "flower" would otherwise put two
       defensible Korean words on screen and mark one of them wrong. */
    if (qNorm(c[shown]) === asked) continue;
    const v = String(c[key] || '').trim();
    if (!v) continue;
    const k = qNorm(v);
    // a deck with two words for "water" must not offer "water" twice, and must
    // never offer the right answer as one of the wrong ones
    if (taken.has(k)) continue;
    taken.add(k);
    pool.push(v);
  }
  if (!pool.length) return null;

  const opts = shuffled(pool).slice(0, QUIZ_OPTS - 1)
    .map(text => ({ text: text, right: false }));
  opts.push({ text: right, right: true });
  return { card: card, dir: dir, opts: shuffled(opts) };
}

function startQuiz() {
  if (breakBlocked()) return;
  const q = quizQueue();
  if (!q.length) { toast(t('tNothing')); return; }
  if (db.cards.length < QUIZ_OPTS) { toast(t('quizNeed', { n: QUIZ_OPTS })); return; }
  clearTimeout(qz.timer);
  qz.queue = q; qz.idx = 0; qz.now = null; qz.locked = false;
  // which direction question one runs in; they alternate from there
  qz.flip = Math.random() < 0.5 ? 1 : 0;
  sessionMode = 'quiz';
  stats = newStats();
  clearCheer();
  go('quiz');
  showQuestion();
}

function showQuestion() {
  clearTimeout(qz.timer);
  const card = qz.queue[qz.idx];
  if (!card) return finishSession();

  /* Strict alternation rather than a coin toss per question. A fair coin
     produces runs of four and five, and a run of five identical questions
     reads as the mixing being broken rather than as randomness. */
  const want = (qz.idx + qz.flip) % 2;
  const q = buildQuestion(card, want) || buildQuestion(card, want ? 0 : 1);
  if (!q) { qz.idx++; return showQuestion(); }   // nothing askable about this one
  qz.now = q;
  qz.locked = false;

  const c = q.card;
  const askKo = q.dir === 0;

  $('qz-prompt').textContent = t(askKo ? 'quizAskMean' : 'quizAskWord');
  const w = $('qz-word');
  const asked = String((askKo ? c.korean : c.translation) || '');
  w.textContent = asked;
  w.classList.toggle('ko', askKo);
  /* “school” and “a state secondary school” cannot share a type size. Hangul
     carries far more meaning per character, so its threshold is lower. */
  w.classList.toggle('long', Array.from(asked).length > (askKo ? 7 : 15));
  if (askKo) w.setAttribute('lang', 'ko'); else w.removeAttribute('lang');

  const rom = $('qz-rom');
  rom.textContent = askKo ? (c.romanization || '') : '';
  rom.hidden = !rom.textContent;

  // hearing the word when the word itself is the answer would give it away
  const say = $('qz-say');
  say.hidden = !askKo;
  say.classList.remove('on');
  try {
    if (canSpeak() && (window.speechSynthesis.speaking || window.speechSynthesis.pending)) {
      window.speechSynthesis.cancel();
    }
  } catch (e) {}

  const opts = $('qz-opts');
  opts.classList.toggle('ko', !askKo);
  opts.innerHTML = q.opts.map((o, i) =>
    '<button type="button" class="qz-opt" data-i="' + i + '">' +
      '<span class="qz-key tnum">' + (i + 1) + '</span>' +
      '<span class="qz-lbl"' + (askKo ? '' : ' lang="ko"') + '>' + esc(o.text) + '</span>' +
      '<svg viewBox="0 0 24 24" class="ico qz-mark qz-tick" aria-hidden="true">' +
        '<path d="m5 13 4 4L19 7"/></svg>' +
      '<svg viewBox="0 0 24 24" class="ico qz-mark qz-cross" aria-hidden="true">' +
        '<path d="M8 8l8 8M16 8l-8 8"/></svg>' +
    '</button>').join('');

  $('qz-count').textContent = (qz.idx + 1) + '/' + qz.queue.length;
  const pct = qz.idx / qz.queue.length * 100;
  $('qz-fill').style.width = pct + '%';
  $('qz-fill').parentElement.setAttribute('aria-valuenow', Math.round(pct));

  restart($('qz-ask'), 'qz-in');
}

function answerQuiz(i) {
  const q = qz.now;
  if (qz.locked || !q || !q.opts[i]) return;
  qz.locked = true;

  const right = !!q.opts[i].right;
  const c = q.card;

  document.querySelectorAll('#qz-opts .qz-opt').forEach((b, n) => {
    b.disabled = true;
    if (n === i) b.classList.add(right ? 'right' : 'wrong');
    // a miss is shown what it should have been, not just that it was wrong
    else if (!right && q.opts[n].right) b.classList.add('right');
    else b.classList.add('spent');
  });

  haptic('notify', right ? 'success' : 'error');
  sfx(right ? 'right' : 'wrong');
  applyGrade(c, right ? 'direct' : 'fail');
  touchStreak();
  stats.total++;
  if (right) stats.direct++;

  /* The miss is still where the learning is, and it is still given time to be
     read — but what there is to read is the option now outlined in green, not a
     line of text repeating the prompt back. */

  // a word that was missed comes back before the session is over
  if (!right && qz.queue.length < SESSION_MAX + 6) qz.queue.push(c);
  cheerCheck(right, qz.idx + 1, qz.queue.length);

  qz.timer = setTimeout(() => { qz.idx++; showQuestion(); },
    reduceMotion ? 350 : (right ? 760 : 1900));
}

/* ───────────── quiz events ───────────── */
$('btn-quiz').addEventListener('click', startQuiz);
$('qz-quit').addEventListener('click', quitSession);
$('qz-timer').addEventListener('click', () => openSheet('pom-sheet'));

$('qz-opts').addEventListener('click', e => {
  const b = e.target.closest('.qz-opt');
  if (b) answerQuiz(Number(b.dataset.i));
});

$('qz-say').addEventListener('click', e => {
  e.stopPropagation();
  const q = qz.now;
  sayKorean(q ? q.card.korean : '', $('qz-say'));
});

/* 1 / 2 / 3 pick an answer, the same numbers printed on the buttons */
document.addEventListener('keydown', e => {
  if (current !== 'quiz') return;
  if (e.target.matches('input,textarea')) return;
  const n = Number(e.key);
  if (n >= 1 && n <= QUIZ_OPTS) { e.preventDefault(); answerQuiz(n - 1); }
});

/* ══════════════════════════════════════════════
   HANGUL — composing jamo into syllables
   A Korean keyboard does not send letters, it sends *parts*. ㅎ ㅏ ㄱ arrive
   one at a time and have to be folded into the single character 학, and the
   fold is not obvious: the consonant after a vowel might be that syllable's
   final, or it might be the next syllable's initial, and which one it turns
   out to be is only settled by what arrives after it. 학 + ㅛ is 하 + 교, not
   학 + ㅛ — the ㄱ jumps ship the moment a vowel needs an initial.

   Syllable = 0xAC00 + (initial × 21 + medial) × 28 + final.
   ══════════════════════════════════════════════ */
const JAMO_L = ['ㄱ','ㄲ','ㄴ','ㄷ','ㄸ','ㄹ','ㅁ','ㅂ','ㅃ','ㅅ','ㅆ','ㅇ','ㅈ','ㅉ','ㅊ','ㅋ','ㅌ','ㅍ','ㅎ'];
const JAMO_V = ['ㅏ','ㅐ','ㅑ','ㅒ','ㅓ','ㅔ','ㅕ','ㅖ','ㅗ','ㅘ','ㅙ','ㅚ','ㅛ','ㅜ','ㅝ','ㅞ','ㅟ','ㅠ','ㅡ','ㅢ','ㅣ'];
const JAMO_T = ['','ㄱ','ㄲ','ㄳ','ㄴ','ㄵ','ㄶ','ㄷ','ㄹ','ㄺ','ㄻ','ㄼ','ㄽ','ㄾ','ㄿ','ㅀ','ㅁ','ㅂ','ㅄ','ㅅ','ㅆ','ㅇ','ㅈ','ㅊ','ㅋ','ㅌ','ㅍ','ㅎ'];

/* the pairs that fuse: ㅗ then ㅏ is not two vowels, it is ㅘ */
const V_PAIR = {'ㅗㅏ':'ㅘ','ㅗㅐ':'ㅙ','ㅗㅣ':'ㅚ','ㅜㅓ':'ㅝ','ㅜㅔ':'ㅞ','ㅜㅣ':'ㅟ','ㅡㅣ':'ㅢ'};
const T_PAIR = {'ㄱㅅ':'ㄳ','ㄴㅈ':'ㄵ','ㄴㅎ':'ㄶ','ㄹㄱ':'ㄺ','ㄹㅁ':'ㄻ','ㄹㅂ':'ㄼ','ㄹㅅ':'ㄽ',
                'ㄹㅌ':'ㄾ','ㄹㅍ':'ㄿ','ㄹㅎ':'ㅀ','ㅂㅅ':'ㅄ'};
/* and the same pairs read backwards, for taking one apart on backspace */
const V_SPLIT = {}, T_SPLIT = {};
Object.keys(V_PAIR).forEach(k => { V_SPLIT[V_PAIR[k]] = [k.charAt(0), k.charAt(1)]; });
Object.keys(T_PAIR).forEach(k => { T_SPLIT[T_PAIR[k]] = [k.charAt(0), k.charAt(1)]; });

const SYL_BASE = 0xAC00, SYL_COUNT = 11172;

/* txt is everything already settled; l/v/t is the one syllable still open */
let hg = { txt: '', l: -1, v: -1, t: 0 };

function hgPiece() {
  if (hg.l >= 0 && hg.v >= 0) {
    return String.fromCharCode(SYL_BASE + (hg.l * 21 + hg.v) * 28 + hg.t);
  }
  if (hg.l >= 0) return JAMO_L[hg.l];
  if (hg.v >= 0) return JAMO_V[hg.v];
  return '';
}
const hgText = () => hg.txt + hgPiece();
function hgClear() { hg = { txt: '', l: -1, v: -1, t: 0 }; }
function hgSettle() { hg.txt += hgPiece(); hg.l = -1; hg.v = -1; hg.t = 0; }

function hgPush(ch) {
  const vi = JAMO_V.indexOf(ch);

  if (vi >= 0) {
    /* A vowel needs an initial, and if the open syllable is holding a final
       consonant, that consonant is the initial it needs — 학 + ㅛ → 하교. A
       compound final splits and only its second half leaves. */
    if (hg.l >= 0 && hg.v >= 0 && hg.t > 0) {
      const split = T_SPLIT[JAMO_T[hg.t]];
      const moved = split ? split[1] : JAMO_T[hg.t];
      hg.t = split ? JAMO_T.indexOf(split[0]) : 0;
      hgSettle();
      hg.l = JAMO_L.indexOf(moved); hg.v = vi;
      return;
    }
    if (hg.v >= 0) {                       // two vowels in a row: fuse or break
      const fused = V_PAIR[JAMO_V[hg.v] + ch];
      if (fused) { hg.v = JAMO_V.indexOf(fused); return; }
      hgSettle(); hg.v = vi;
      return;
    }
    hg.v = vi;                             // completes an open initial, or stands alone
    return;
  }

  const li = JAMO_L.indexOf(ch), ti = JAMO_T.indexOf(ch);

  if (hg.l >= 0 && hg.v >= 0) {
    if (hg.t === 0) {
      if (ti > 0) { hg.t = ti; return; }   // provisionally this syllable's final
    } else {
      const fused = T_PAIR[JAMO_T[hg.t] + ch];
      if (fused) { hg.t = JAMO_T.indexOf(fused); return; }
    }
  }

  hgSettle();
  if (li >= 0) hg.l = li;
  else hg.txt += ch;                       // a jamo with no initial form of its own
}

function hgBack() {
  if (hg.t > 0) {
    const split = T_SPLIT[JAMO_T[hg.t]];
    hg.t = split ? JAMO_T.indexOf(split[0]) : 0;
    return;
  }
  if (hg.v >= 0) {
    const split = V_SPLIT[JAMO_V[hg.v]];
    hg.v = split ? JAMO_V.indexOf(split[0]) : -1;
    return;
  }
  if (hg.l >= 0) { hg.l = -1; return; }

  if (!hg.txt) return;
  /* Nothing open, so reopen the last settled character and take one piece off
     it — deleting 학 should leave 하, the way every Korean keyboard behaves. */
  const arr = Array.from(hg.txt);
  const last = arr.pop();
  hg.txt = arr.join('');
  const code = last.charCodeAt(0) - SYL_BASE;
  if (code >= 0 && code < SYL_COUNT) {
    hg.l = Math.floor(code / 588);
    hg.v = Math.floor((code % 588) / 28);
    hg.t = code % 28;
    hgBack();
  }
}

/* ══════════════════════════════════════════════
   TYPING — step three
   Recognising a word from three options and producing it from nothing are
   different skills, and only the second one is what writing Korean asks of
   you. This shows the meaning and nothing else.

   The keyboard is the app's own. Telling an Uzbek learner to install a
   Korean IME before they can use a third of the app is a wall at the exact
   moment they are ready for the hardest step, so the layout is drawn here —
   the standard 2-set arrangement, so what it teaches transfers.
   ══════════════════════════════════════════════ */
const KB_ROWS = [
  ['ㅂ','ㅈ','ㄷ','ㄱ','ㅅ','ㅛ','ㅕ','ㅑ','ㅐ','ㅔ'],
  ['ㅁ','ㄴ','ㅇ','ㄹ','ㅎ','ㅗ','ㅓ','ㅏ','ㅣ'],
  ['ㅋ','ㅌ','ㅊ','ㅍ','ㅠ','ㅜ','ㅡ']
];
const KB_SHIFT = {'ㅂ':'ㅃ','ㅈ':'ㅉ','ㄷ':'ㄸ','ㄱ':'ㄲ','ㅅ':'ㅆ','ㅐ':'ㅒ','ㅔ':'ㅖ'};
/* a physical keyboard, for desktop — the same 2-set mapping Korean uses */
const KB_QWERTY = {
  q:'ㅂ', w:'ㅈ', e:'ㄷ', r:'ㄱ', t:'ㅅ', y:'ㅛ', u:'ㅕ', i:'ㅑ', o:'ㅐ', p:'ㅔ',
  a:'ㅁ', s:'ㄴ', d:'ㅇ', f:'ㄹ', g:'ㅎ', h:'ㅗ', j:'ㅓ', k:'ㅏ', l:'ㅣ',
  z:'ㅋ', x:'ㅌ', c:'ㅊ', v:'ㅍ', b:'ㅠ', n:'ㅜ', m:'ㅡ',
  Q:'ㅃ', W:'ㅉ', E:'ㄸ', R:'ㄲ', T:'ㅆ', O:'ㅒ', P:'ㅖ'
};

let tp = { queue: [], idx: 0, now: null, locked: false, timer: 0, shift: false };
/* the graded text, held so a keystroke arriving after the verdict can be undone
   without having to take focus — and therefore the keyboard — away */
let tpSettled = '';

/* Spacing is not part of spelling a single word, and a syllable typed as
   separate jamo is the same syllable — NFC settles that before comparing. */
const koNorm = s => {
  const raw = String(s == null ? '' : s);
  let out = raw;
  try { out = raw.normalize('NFC'); } catch (e) {/* ancient engine */}
  return out.replace(/\s+/g, '');
};

function buildKeyboard() {
  const shiftIco = '<svg viewBox="0 0 24 24" class="ico" aria-hidden="true">' +
    '<path d="M12 4 4.5 12H9v6h6v-6h4.5z"/></svg>';
  const backIco = '<svg viewBox="0 0 24 24" class="ico" aria-hidden="true">' +
    '<path d="M9 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6-7z"/><path d="m11 9.5 5 5m0-5-5 5"/></svg>';

  $('kb').innerHTML = KB_ROWS.map((row, r) => {
    const keys = row.map(ch =>
      '<button type="button" class="kb-key" data-kb="' + ch + '" lang="ko">' + ch + '</button>').join('');
    if (r !== 2) return '<div class="kb-row' + (r === 1 ? ' kb-row-mid' : '') + '">' + keys + '</div>';
    return '<div class="kb-row">' +
      '<button type="button" class="kb-key kb-mod" data-kb="shift" data-i18n-aria="kbShift">' + shiftIco + '</button>' +
      keys +
      '<button type="button" class="kb-key kb-mod" data-kb="back" data-i18n-aria="kbBack">' + backIco + '</button>' +
      '</div>';
  }).join('');
}

function paintShift() {
  $('kb').classList.toggle('shifted', tp.shift);
  document.querySelectorAll('#kb .kb-key').forEach(b => {
    const base = b.dataset.kb;
    if (base === 'shift') { b.setAttribute('aria-pressed', String(tp.shift)); return; }
    if (base === 'back') return;
    b.textContent = (tp.shift && KB_SHIFT[base]) ? KB_SHIFT[base] : base;
  });
}

/* Which keyboard is in play is a preference, not a session setting — someone
   who owns a Korean keyboard owns it tomorrow too, so the choice is stored. */
function tpNative() { return !!db.kbNative; }
const tpValue = () => tpNative() ? $('tp-input').value : hgText();

function paintKbMode() {
  const native = tpNative();
  $('kb').hidden = native;
  $('tp-input').hidden = !native;
  $('tp-val').hidden = native;
  $('tp-field').classList.toggle('native', native);
  // the label names where you are going, not where you are
  $('tp-kbswitch-txt').textContent = t(native ? 'kbUseApp' : 'kbUseOwn');
  $('tp-kbswitch').setAttribute('aria-pressed', String(native));
}

function setKbMode(native) {
  if (tpNative() === !!native) return;
  const carry = tpValue();                 // whatever is half-typed comes along
  db.kbNative = !!native;
  saveNow();
  if (native) {
    $('tp-input').value = carry;
  } else {
    hgClear();
    hg.txt = carry;                        // settled text; nothing left composing
  }
  paintKbMode();
  paintTypeField();
  if (native && !tp.locked) focusNative();
}

/* The keyboard should be up and waiting, not one tap away — but only when the
   typing screen is actually the one on screen. */
function focusNative() {
  if (!tpNative() || current !== 'type') return;
  const el = $('tp-input');
  try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
  try { const n = el.value.length; el.setSelectionRange(n, n); } catch (e) {}
}

function paintTypeField() {
  const v = tpValue();
  if (!tpNative()) $('tp-val').textContent = v;
  $('tp-field').classList.toggle('empty', !v);
  $('tp-check').disabled = tp.locked || !koNorm(v);
}

/* a word never met cannot be spelled from memory, so step three asks only
   about words that have been through a session at least once */
function typeQueue() {
  return metQueue().filter(c => String(c.korean || '').trim()).slice(0, SESSION_MAX);
}

function startTyping() {
  if (breakBlocked()) return;
  const q = typeQueue();
  if (!q.length) { toast(t('tNothing')); return; }
  clearTimeout(tp.timer);
  tp.queue = q; tp.idx = 0; tp.now = null; tp.locked = false; tp.shift = false;
  sessionMode = 'type';
  stats = newStats();
  clearCheer();
  paintShift();
  paintKbMode();
  go('type');
  showType();
}

function showType() {
  clearTimeout(tp.timer);
  const c = tp.queue[tp.idx];
  if (!c) return finishSession();
  tp.now = c;
  tp.locked = false;
  hgClear();
  $('tp-input').value = '';
  /* No readOnly toggling any more — see checkType. The field must stay focused
     from the first word of the session to the last, or the phone's keyboard
     drops and every correct answer costs a tap to get it back. */
  $('tp-answer').hidden = true;
  $('tp-answer').innerHTML = '';
  paintKbMode();          // the attempt goes back to full size after a miss

  const word = String(c.translation || '');
  const w = $('tp-word');
  w.textContent = word;
  w.classList.toggle('long', Array.from(word).length > 15);

  $('tp-field').classList.remove('right', 'wrong');
  const truth = $('tp-truth');
  truth.textContent = '';
  truth.classList.remove('in');
  $('tp-skip').disabled = false;
  if (tp.shift) { tp.shift = false; paintShift(); }
  paintTypeField();

  $('tp-count').textContent = (tp.idx + 1) + '/' + tp.queue.length;
  const pct = tp.idx / tp.queue.length * 100;
  $('tp-fill').style.width = pct + '%';
  $('tp-fill').parentElement.setAttribute('aria-valuenow', Math.round(pct));

  restart($('tp-ask'), 'qz-in');
  focusNative();
}

function checkType(gaveUp) {
  const c = tp.now;
  if (tp.locked || !c) return;
  const typed = tpValue();
  if (!gaveUp && !koNorm(typed)) { restart($('tp-field'), 'nudge'); return; }

  tp.locked = true;
  tpSettled = $('tp-input').value;     // what a stray keystroke gets put back to
  const right = !gaveUp && koNorm(typed) === koNorm(c.korean);

  $('tp-field').classList.add(right ? 'right' : 'wrong');
  /* readOnly used to go up here to stop further typing. On a phone that is the
     same thing as dismissing the keyboard: the field is focused, readOnly blurs
     it, and focus() on the next word cannot raise the keyboard again because it
     is no longer inside a user gesture. So every correct answer cost a tap on
     the field before you could type. The field now stays editable and focused
     for the whole session; the input handler drops keystrokes while locked. */
  $('tp-check').disabled = true;
  $('tp-skip').disabled = true;
  haptic('notify', right ? 'success' : 'error');
  sfx(right ? 'right' : 'wrong');
  applyGrade(c, right ? 'direct' : 'fail');
  touchStreak();
  stats.total++;
  if (right) stats.direct++;

  const truth = $('tp-truth');
  if (right) {
    truth.textContent = c.romanization || '';
  } else {
    /* The word, plainly, in the field and at the size it was being typed at.

       It used to underline the characters that went wrong, on the grounds that
       "the second syllable is 교, not 꾜" teaches more than "not 학교". What that
       actually produced was a red rule under most of the word most of the time —
       a wrong answer is usually wrong from the first character on, so the
       marking marked everything and distinguished nothing. The comparison is
       already there to be made: the attempt is struck through directly above it.

       Nothing underneath now but the pronunciation. The attempt stays visible
       and only shrinks, which is what lets the <input> keep focus — and with it
       the phone's keyboard. */
    const ans = $('tp-answer');
    ans.textContent = koNorm(c.korean);
    ans.hidden = false;
    truth.textContent = c.romanization || '';
  }
  restart(truth, 'in');

  /* And the belt to that pair of braces. If focus did get away — a stray tap, a
     client that ignores a cancelled pointerdown — this runs inside the same tap
     that graded the answer, which is the only context a phone will raise its
     keyboard from. The next word arrives on a timer, where it would not. */
  focusNative();

  // a word that could not be spelled comes back before the session is over
  if (!right && tp.queue.length < SESSION_MAX + 6) tp.queue.push(c);
  cheerCheck(right, tp.idx + 1, tp.queue.length);

  tp.timer = setTimeout(() => { tp.idx++; showType(); },
    reduceMotion ? 400 : (right ? 900 : 2600));
}

/* ───────────── typing events ───────────── */
buildKeyboard();

$('btn-type').addEventListener('click', startTyping);
$('tp-quit').addEventListener('click', quitSession);
$('tp-timer').addEventListener('click', () => openSheet('pom-sheet'));
$('tp-check').addEventListener('click', () => checkType(false));
$('tp-skip').addEventListener('click', () => checkType(true));
/* Not letting Check and I-don't-know take focus was the other half of the
   dropped keyboard. Removing readOnly kept the field editable, but pressing a
   button still moved focus onto the button — and on a phone focus leaving the
   field is the keyboard leaving the screen. Cancelling the default on the way
   down keeps focus where it is; the click still lands and still grades. */
['tp-check', 'tp-skip'].forEach(id => {
  $(id).addEventListener('mousedown', e => e.preventDefault());
  $(id).addEventListener('pointerdown', e => { if (e.pointerType !== 'mouse') e.preventDefault(); });
});

function kbHit(b) {
  if (tp.locked) return;
  const k = b.dataset.kb;
  haptic('select');
  if (k === 'shift') { tp.shift = !tp.shift; paintShift(); return; }
  if (k === 'back') { hgBack(); paintTypeField(); return; }
  hgPush((tp.shift && KB_SHIFT[k]) ? KB_SHIFT[k] : k);
  if (tp.shift) { tp.shift = false; paintShift(); }
  paintTypeField();
}

/* The letter lands on the way down, not on the way up.
   This was bound to click, which does not fire until the finger lifts — so
   every character appeared on release and the keyboard ran a whole press behind
   the hand. No phone keyboard behaves that way, and it is the entire reason
   this felt slow rather than anything being slow.
   preventDefault also keeps the press from carrying focus off the field or
   scrolling the stage, which is what the old bare pointerdown listener was for. */
$('kb').addEventListener('pointerdown', e => {
  const b = e.target.closest('[data-kb]');
  if (!b) return;
  e.preventDefault();
  kbHit(b);
});
/* Space or Enter on a focused key fires a click with no pointer behind it, and
   detail 0 is how that is told apart from the one a tap would also produce. */
$('kb').addEventListener('click', e => {
  if (e.detail !== 0) return;
  const b = e.target.closest('[data-kb]');
  if (b) kbHit(b);
});

$('tp-kbswitch').addEventListener('click', () => {
  haptic('select');
  setKbMode(!tpNative());
});

/* the device's own keyboard writes straight into the field; its IME has
   already done the composing, so there is nothing here to fold together */
$('tp-input').addEventListener('input', () => {
  /* The verdict is in and the field is deliberately still focused and editable,
     so that the keyboard does not drop between words. Anything typed into that
     gap is put back rather than left sitting under a graded answer. */
  if (tp.locked) { $('tp-input').value = tpSettled; return; }
  paintTypeField();
});
$('tp-input').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); checkType(false); }
});

/* a physical keyboard types the same 2-set layout */
document.addEventListener('keydown', e => {
  if (current !== 'type') return;
  if (e.target.matches('input,textarea')) return;
  if (tpNative()) return;             // their keyboard, their layout
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Enter') { e.preventDefault(); checkType(false); return; }
  if (tp.locked) return;
  if (e.key === 'Backspace') { e.preventDefault(); hgBack(); paintTypeField(); return; }
  const jamo = KB_QWERTY[e.key] ||
    (JAMO_V.indexOf(e.key) >= 0 || JAMO_L.indexOf(e.key) >= 0 ? e.key : null);
  if (!jamo) return;
  e.preventDefault();
  hgPush(jamo);
  paintTypeField();
});

/* ═══════════════ DAILY STREAK ═══════════════ */
const dayKey = ts => { const d = new Date(ts); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };

function touchStreak() {
  const today = dayKey(Date.now());
  if (db.lastDay === today) return;             // already counted today
  db.streak = (db.lastDay === dayKey(Date.now() - DAY)) ? (db.streak || 0) + 1 : 1;
  db.lastDay = today;
  saveNow();
}

/* Adding and subtracting DAY in milliseconds is wrong twice a year: the days
   either side of a clock change are 23 and 25 hours long, and a run of dates
   built out of fixed-size jumps drifts onto the wrong day. Ask the calendar
   instead. */
const shiftDays = (d, n) => {
  const out = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  out.setDate(out.getDate() + n);
  return out;
};
const parseDay = k => {
  const p = String(k || '').split('-').map(Number);
  return (p.length === 3 && p.every(n => n > 0)) ? new Date(p[0], p[1] - 1, p[2]) : null;
};

/* Which calendar days the current run covers. Nothing new is stored for this:
   a run of N ending on lastDay IS the last N days, so the week strip is read
   back out of the two fields the streak already keeps. The cost is that it
   only knows the current run — a week with a break in it shows the days since
   the break, which is exactly the set the streak is counting. */
function practicedDays() {
  const set = new Set();
  const last = parseDay(db.lastDay);
  const run = db.streak || 0;
  if (!last || run < 1) return set;
  for (let i = 0; i < run; i++) set.add(dayKey(shiftDays(last, -i).getTime()));
  return set;
}

/* Is the run still standing? Today counts, and so does yesterday — the day is
   not over yet, so a streak last touched yesterday has not been broken, only
   left unspent. That second case is the one worth being loud about. */
const streakAlive = () => db.lastDay === dayKey(Date.now()) ||
                          db.lastDay === dayKey(Date.now() - DAY);
const doneToday = () => db.lastDay === dayKey(Date.now());
const liveStreak = () => streakAlive() ? (db.streak || 0) : 0;

/* Monday-first, because every calendar the four interface languages ship with
   starts there. */
function weekFromMonday() {
  const now = new Date();
  const monday = shiftDays(now, -((now.getDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => shiftDays(monday, i));
}

const TICK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 13 4 4L19 7"/></svg>';

function renderStreakSheet() {
  const n = liveStreak();
  const done = doneToday();
  const wk = (I.T[lang] && I.T[lang].wk) || I.T.uz.wk;
  const did = practicedDays();
  const todayKey = dayKey(Date.now());

  $('sk-n').textContent = n;
  $('sk-lbl').textContent = t('streakLbl');
  $('sk-hero').classList.toggle('cold', n === 0);

  $('sk-week').innerHTML = weekFromMonday().map((d, i) => {
    const k = dayKey(d.getTime());
    const cls = did.has(k) ? ' done'
              : k === todayKey ? ' today'
              : d.getTime() > Date.now() ? ' ahead' : '';
    return `<div class="sk-day${cls}" role="listitem">
      <span class="sk-dow">${esc(wk[i])}</span>
      <span class="sk-dot">${did.has(k) ? TICK_SVG : ''}</span>
    </div>`;
  }).join('');

  /* One sentence, chosen by where you actually stand. The at-risk case is the
     only one that asks for something, and it is the only one that can. */
  $('sk-say').textContent =
    n === 0    ? t('streakSay0')
    : !done    ? t('streakSayRisk', { n })
    : n === 1  ? t('streakSay1')
    :            t('streakSayOn', { n });
}

/* ───────────── mastery sheet ─────────────
   The home card can show the number and the shape of the deck, but it cannot
   show the arithmetic, and the arithmetic is the whole question: why 52, and why
   is the bar in pieces. Stages 2 and 3 are the only ones that count, at a half
   and a whole, so the four rows here are exactly the four terms of the sum the
   card is the answer to. */
function renderMasterySheet() {
  const total = db.cards.length;
  const n = [0, 1, 2, 3].map(s => db.cards.filter(c => c.stage === s).length);
  const pct = total ? Math.round((n[2] * 0.5 + n[3]) / total * 100) : 0;

  $('ms-pct').textContent = pct + '%';
  $('ms-of').textContent = t('msOf', { n: total });

  const w = i => total ? (n[i] / total * 100) + '%' : '0';
  $('ms-seg1').style.width = w(1);
  $('ms-seg2').style.width = w(2);
  $('ms-seg3').style.width = w(3);
  $('ms-mark').hidden = !total || pct === 0;
  $('ms-mark').style.left = pct + '%';

  /* Worth is a glyph, not a sentence: 0, ½, 1. The stage carrying the most words
     is highlighted, and it is picked from the counts rather than being fixed, so
     the sheet is about this deck and not about the method in general. */
  const most = n.indexOf(Math.max.apply(null, n));
  const WORTH = ['0', '0', '½', '1'];
  $('ms-legend').innerHTML = [0, 1, 2, 3].map(s => {
    const cls = 'ms-row' + (s === most && total ? ' lead' : '') + (s >= 2 ? ' counts' : '');
    return `<div class="${cls}" role="listitem">
      <span class="ms-sw s${s}" aria-hidden="true"></span>
      <span class="ms-lbl-txt">${esc(t('stage' + s))}</span>
      <span class="ms-n tnum">${n[s]}</span>
      <span class="ms-w" aria-label="${esc(t('msWorth'))}">${WORTH[s]}</span>
    </div>`;
  }).join('');

  $('ms-sum').textContent = total ? t('msSum') : t('msEmpty');
  $('ms-notch').textContent = t('msNotch');
  $('ms-notch').hidden = !total || pct === 0;
}

/* ═══════════════ POMODORO ═══════════════
   Driven off wall-clock end times, not a counted-down integer — background
   tabs throttle timers, so anything counting ticks drifts badly.
   ═══════════════════════════════════════ */
const RING = 326.7;   // 2πr for r=52 in the dial svg
let pom = { phase: 'focus', running: false, endAt: 0, left: 0, tick: 0 };

const focusMs = () => (db.focusMin || 25) * 60000;
const restMs  = () => (db.restMin  || 5)  * 60000;
const phaseMs = () => pom.phase === 'focus' ? focusMs() : restMs();
/* pom.left is the raw paused remainder (0 = untouched); idle should read as a
   full phase, not 00:00, so fill it in here rather than in the stored state */
const pomLeft = () => pom.running ? Math.max(0, pom.endAt - Date.now())
                                  : (pom.left > 0 ? pom.left : phaseMs());
const mmss = ms => {
  const s = Math.ceil(ms / 1000);
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
};

/* ═══════════════ SOUND ═══════════════
   Everything audible in the app is built here out of oscillators. Nothing is
   loaded: the CSP is default-src 'none' with no media-src, so an <audio> file
   would be refused outright, while an oscillator is not a resource and needs
   no policy, no route and no bytes over the wire. It also leaves the pitch and
   the length as numbers that can be tuned rather than baked into a file.

   Two things silence all of it for a lot of people, both on purpose. A context
   cannot start until the user has touched something — every caller is inside a
   tap — and in a Telegram WebView it answers to the phone's physical silent
   switch. Neither is worth fighting: sound is the third channel behind the
   colour of the room and the haptic, and it never carries meaning alone.
   ═════════════════════════════════════ */
let actx = null;
function audioReady() {
  if (!db.sfx) return;               // one switch, and it means all sound
  try {
    if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === 'suspended') actx.resume();
  } catch (e) { actx = null; }
}

/* One note. The ramp in stops it clicking and the ramp out stops it thudding —
   a square-edged envelope is most of what makes a synthesised beep sound
   cheap. Exponential ramps cannot reach zero, hence the near-silent ends. */
function tone(freq, at, dur, peak) {
  /* Checked here and not only in audioReady: once a context exists it stays,
     so someone who turns the sound off mid-session would still be heard if
     this leaned on actx being null. */
  if (!db.sfx) return;
  audioReady();
  if (!actx) return;
  try {
    const t0 = actx.currentTime + at;
    const o = actx.createOscillator(), g = actx.createGain();
    o.type = 'sine'; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(actx.destination);
    o.start(t0); o.stop(t0 + dur + 0.05);
  } catch (e) {/* a context that died mid-session is not worth a crash */}
}

/* Answer sounds are quiet on purpose: they have to survive being heard twenty
   times in a session without becoming the thing you notice. */
const SFX = {
  // two notes rising a fifth — the shape everything already reads as "yes"
  right:  () => { tone(659.25, 0, 0.09, 0.05); tone(987.77, 0.05, 0.12, 0.045); },
  /* One soft low note, and that is all of it. A buzzer would teach people to
     practise less so they hear it less, which is the opposite of the job here.
     This says "not that one", not "WRONG". */
  wrong:  () => tone(220, 0, 0.15, 0.045),
  /* Between the two: brighter than an answer because it is rarer, shorter than
     the ending because the session is not over. It lands on top of the answer's
     own sound, so it is pitched above it rather than across it. */
  cheer:  () => [783.99, 1046.50, 1318.51]
                  .forEach((f, i) => tone(f, 0.06 + i * 0.055, 0.16, 0.04)),
  /* The one allowed to be a flourish. It fires once at the end of a session,
     so unlike a per-answer sound it never wears out — and this is where the
     payoff actually lands.

     It waits 0.18s because the last card is graded on the way in: without the
     gap the answer's own two notes and these four start on the same tick and
     arrive as one six-note smear. This way the ding lands, decays, and then
     the session is over. */
  finish: () => [523.25, 659.25, 783.99, 1046.50]
                  .forEach((f, i) => tone(f, 0.18 + i * 0.07, 0.28, 0.045)),
  /* Twenty-five minutes earns more than the two notes a card gets. Same bell
     construction as chime() — a second partial an octave up is the whole
     difference between a bell and a beep — but walked up a major triad and
     given a tail of three quiet high notes that arrive after the chord, which
     is the part that reads as sparkle. Still nobody's alarm clock: the peak is
     0.13, under chime's own 0.15. */
  fanfare: () => {
    [523.25, 659.25, 783.99, 1046.50].forEach((f, i) => {
      tone(f, i * 0.085, 1.1, 0.13);
      tone(f * 2.01, i * 0.085, 0.55, 0.04);
    });
    [1567.98, 2093.00, 2637.02].forEach((f, i) => tone(f, 0.46 + i * 0.07, 0.42, 0.028));
  },
};
const sfx = name => { const f = SFX[name]; if (f) f(); };

/* the timer's bell, louder and longer than an answer because it has to reach
   someone who stopped looking at the screen — but still soft, since a harsh
   alarm makes people dread the timer */
function chime(rising) {
  const notes = rising ? [523.25, 659.25, 783.99] : [659.25, 523.25];  // C-E-G up, E-C down
  notes.forEach((f, i) => {
    tone(f, i * 0.17, 1.5, 0.15);
    tone(f * 2.01, i * 0.17, 0.8, 0.045);   // a second partial reads as a bell, not a beep
  });
}

function pomRender() {
  const ms = pomLeft(), total = phaseMs();
  const txt = mmss(ms);
  $('pom-time').textContent = txt;
  $('pom-phase').textContent = pom.phase === 'focus' ? t('pomFocus') : t('pomBreak');
  $('pom-prog').style.strokeDashoffset = (RING * (total ? 1 - ms / total : 0)).toFixed(1);
  $('pom-prog').classList.toggle('rest', pom.phase === 'rest');
  $('pom-toggle').textContent = pom.running ? t('pomPause')
    : (ms > 0 && ms < total ? t('pomResume') : t('pomStart'));
  $('pom-count').textContent = db.pomCount ? db.pomCount + ' × ' + t('pomFocus') : '';

  const mini = $('timer-mini');
  mini.hidden = !pom.running; mini.textContent = txt;
  // both sessions carry the same chip in the same place in their top bar
  document.querySelectorAll('.rv-timer').forEach(rv => {
    rv.hidden = !pom.running; rv.textContent = txt;
    rv.classList.toggle('rest', pom.phase === 'rest');
  });
  $('btn-timer').classList.toggle('running', pom.running);
  // the break panel is up and holding the clock people are actually watching
  if (pomOverMode === 'rest') $('pom-over-time').textContent = txt;
}

function pomLoop() {
  pomRender();
  if (!pom.running) return;
  if (pomLeft() <= 0) return pomComplete();
  pom.tick = setTimeout(pomLoop, 250);
}

function pomStart() {
  if (pom.running) return;
  audioReady();                                   // the tap is our autoplay gesture
  pom.endAt = Date.now() + (pom.left > 0 ? pom.left : phaseMs());
  pom.running = true;
  haptic('impact', 'medium');
  pomLoop();
}
function pomPause() {
  if (!pom.running) return;
  pom.left = pomLeft();
  pom.running = false;
  clearTimeout(pom.tick);
  haptic('select');
  pomRender();
}
function pomReset() {
  pom.running = false; clearTimeout(pom.tick);
  pom.phase = 'focus'; pom.left = 0;
  haptic('select');
  pomRender();
}

function pomComplete() {
  pom.running = false; clearTimeout(pom.tick);
  const wasFocus = pom.phase === 'focus';
  if (wasFocus) { db.pomCount = (db.pomCount || 0) + 1; saveNow(); }
  pom.phase = wasFocus ? 'rest' : 'focus';
  pom.left = 0;
  /* The fanfare replaces the rising chime rather than joining it — two bells on
     the same tick arrive as one muddle. The break ending keeps the falling
     two-note chime: it is an ending, not an achievement. */
  if (wasFocus) { sfx('fanfare'); pomHaptic(); }
  else { chime(false); haptic('notify', 'success'); }
  pomRender();
  showPomOver(wasFocus ? 'win' : 'back');
}

function pomMsg(n) {
  if (n === 1) return t('pomM1');
  if (n === 2) return t('pomM2');
  if (n === 3) return t('pomM3');
  if (n === 4) return t('pomM4');
  return t('pomMore', { n: n });
}

/* ---------- the payoff ----------
   Every colour here is a token that already exists, so the celebration is the
   one moment the palette's single hue is joined by the gold and the green
   rather than a set of party colours invented for the occasion. */
const CONFETTI_TONES = ['var(--brand)', 'var(--gold)', 'var(--yes)', 'var(--text)', 'var(--tone-2)'];

function clearCelebration() {
  $('pom-cannon').innerHTML = '';
  $('pom-burst').innerHTML = '';
}

/* Built element by element and thrown away on the way out. That is not
   housekeeping — it is how the thing plays a second time: a fresh node is
   already at frame zero, so no class has to be removed and no layout flushed
   to restart forty-six animations at once. */
function pomCelebrate() {
  clearCelebration();
  if (reduceMotion) return;
  const spark = $('pom-burst'), cannon = $('pom-cannon');

  const flash = document.createElement('span');
  flash.className = 'pom-flash';
  spark.appendChild(flash);

  for (let i = 0; i < 2; i++) {
    const w = document.createElement('span');
    w.className = 'pom-wave';
    w.style.animationDelay = (i * 150) + 'ms';
    spark.appendChild(w);
  }

  const RAYS = 12;
  for (let i = 0; i < RAYS; i++) {
    const r = document.createElement('span');
    r.className = 'pom-ray';
    r.style.setProperty('--ra', (i * (360 / RAYS)) + 'deg');
    r.style.animationDelay = (60 + (i % 3) * 45) + 'ms';
    spark.appendChild(r);
  }

  /* Angles are laid out evenly and then jittered rather than picked at random:
     random alone leaves bald quadrants and clumps, and an even ring alone
     reads as a cog. The upward bias in cy is what buys the fall — paper that
     bursts sideways has nowhere to go afterwards. */
  const N = 60, fall = window.innerHeight || 700;
  for (let i = 0; i < N; i++) {
    const p = document.createElement('i');
    const a = (i / N) * Math.PI * 2 + (Math.random() - 0.5) * 0.55;
    const d = 130 + Math.random() * 250;
    const cx = Math.cos(a) * d;
    const cy = Math.sin(a) * d - 110;
    const w = 6 + Math.random() * 6;
    p.style.width = w.toFixed(1) + 'px';
    // a third of it is square, the rest is ribbon: one shape reads as a pattern
    p.style.height = (Math.random() < 0.34 ? w : w * (1.5 + Math.random())).toFixed(1) + 'px';
    p.style.background = CONFETTI_TONES[i % CONFETTI_TONES.length];
    p.style.borderRadius = Math.random() < 0.3 ? '99px' : '2px';
    const spin = (Math.random() < 0.5 ? -1 : 1) * (180 + Math.random() * 280);
    p.style.setProperty('--cx', cx.toFixed(1) + 'px');
    p.style.setProperty('--cy', cy.toFixed(1) + 'px');
    p.style.setProperty('--cx2', (cx * 1.32).toFixed(1) + 'px');
    p.style.setProperty('--fy', (fall * (0.58 + Math.random() * 0.38)).toFixed(0) + 'px');
    p.style.setProperty('--cr', spin.toFixed(0) + 'deg');
    p.style.setProperty('--cr2', (spin * 2.4).toFixed(0) + 'deg');
    /* Slow, and deliberately: the first pass was over inside a second and a
       half, which is long enough to notice and too short to enjoy. Nothing is
       waiting on this — a five-minute break is the next thing to happen — so
       the paper gets time to actually fall. */
    p.style.setProperty('--cd', (2300 + Math.random() * 900).toFixed(0) + 'ms');
    p.style.animationDelay = (i * 11) + 'ms';
    cannon.appendChild(p);
  }
}

/* One success notification is what saving a word gets, and this is not that.
   Three, spaced, so it lands as a flourish rather than as a click. */
function pomHaptic() {
  haptic('notify', 'success');
  setTimeout(() => haptic('impact', 'medium'), 130);
  setTimeout(() => haptic('impact', 'heavy'), 270);
}

/* ---------- the break, enforced ----------
   'win' the block just landed · 'rest' the break is running and this panel is
   what stands between you and the cards · 'back' the break is over. */
let pomOverMode = null;

/* The rest clock is actually ticking. Not merely "the phase says rest" — that
   is also true in the moment between the bell and the tap on Rest now. */
const onBreak = () => pom.phase === 'rest' && pom.running;

/* The panel over the top is what really stops a tap getting through; this is
   the backstop. A rule you can get around by finding the one control that was
   left live is not a rule, it is a puzzle. */
function breakBlocked() {
  if (!onBreak()) return false;
  toast(t('tResting', { t: mmss(pomLeft()) }));
  haptic('notify', 'warning');
  return true;
}

function showPomOver(mode) {
  pomOverMode = mode;
  closeSheet('pom-sheet');
  const win = mode === 'win', resting = mode === 'rest';
  const o = $('pom-over');

  o.classList.toggle('win', win);
  $('pom-over-title').textContent =
    win ? t('pomDoneTitle') : resting ? t('pomBreak') : t('pomBreakTitle');
  $('pom-over-sub').textContent =
    win ? pomMsg(db.pomCount || 1) : resting ? t('pomRestSub') : t('pomBreakSub');
  /* the break's length before it starts, its live remainder once it has, and
     nothing at all once it is over */
  $('pom-over-time').hidden = mode === 'back';
  $('pom-over-time').textContent = win ? mmss(restMs()) : mmss(pomLeft());
  $('pom-over-skip').hidden = mode === 'back';
  $('pom-over-skip').textContent = resting ? t('pomSkipBreak') : t('pomSkip');
  // while resting there is nowhere to go but out, so there is one button
  $('pom-over-ok').hidden = resting;
  $('pom-over-ok').textContent = win ? t('pomRestNow') : t('pomBackToWork');

  o.hidden = false;
  requestAnimationFrame(() => o.classList.add('open'));
  /* Rest deliberately does not sweep up: tapping Rest now inside the first two
     seconds would otherwise vanish the paper mid-air. It keeps falling behind
     the break screen and lands on its own. */
  if (win) pomCelebrate();
  else if (mode === 'back') clearCelebration();
}
function hidePomOver() {
  pomOverMode = null;
  const o = $('pom-over');
  o.classList.remove('open');
  setTimeout(() => {
    o.hidden = true;
    o.classList.remove('win');
    clearCelebration();
  }, reduceMotion ? 0 : 280);
}

$('btn-timer').addEventListener('click', () => openSheet('pom-sheet'));
$('rv-timer').addEventListener('click', () => openSheet('pom-sheet'));
$('pom-scrim').addEventListener('click', () => closeSheet('pom-sheet'));
$('pom-toggle').addEventListener('click', () => pom.running ? pomPause() : pomStart());
$('pom-reset').addEventListener('click', pomReset);
/* "Rest now" starts the break and leaves the panel standing. That is the whole
   fix: the clock used to start and the panel used to leave, so the five minutes
   ran with the cards sitting there waiting to be swiped — a break in name only.
   Coming back the other way, after the break, the panel does leave. */
$('pom-over-ok').addEventListener('click', () => {
  if (pomOverMode === 'win') { pomStart(); showPomOver('rest'); return; }
  hidePomOver();
  pomStart();
});
/* The escape hatch, and the reason none of this needs to trap anybody: the
   break can always be walked out of, deliberately, by name. */
$('pom-over-skip').addEventListener('click', () => {
  hidePomOver();
  // the rest clock may well be running, and pomStart refuses to touch a running
  // timer — so it is stopped here before the phase is turned back over
  pom.running = false; clearTimeout(pom.tick);
  pom.phase = 'focus'; pom.left = 0;   // skip the break, straight back to work
  pomStart();
});
/* a throttled tab wakes up behind — resync the moment it comes back */
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !pom.running) return;
  if (pomLeft() <= 0) pomComplete(); else pomRender();
});

/* ═══════════════ LEADERBOARD ═══════════════
   Ranking people against each other needs a server; everything else in this
   app is local-first. Your own row is real, the list below stays honestly
   empty until renderBoardList() is handed rows.
   ═══════════════════════════════════════════ */
/* ---------- talking to the leaderboard ----------
   Reads are open; a write carries the raw initData string so the server can
   check Telegram's signature. The stats are the client's claim, and the server
   treats them as exactly that — it caps them and it never lets the body say
   who you are. Everything here degrades to the empty state on failure. */
let boardState = 'idle';        // idle | loading | ok | off | error
let boardMine = null;           // my rank, when the server knows it
let boardAt = 0;                // last successful fetch

const initDataRaw = () => {
  try { return (tg && typeof tg.initData === 'string') ? tg.initData : ''; }
  catch (e) { return ''; }
};

async function reportScore() {
  const raw = initDataRaw();
  if (!raw) return null;                 // outside Telegram there is nobody to be
  try {
    const res = await fetch('/api/score', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        initData: raw,
        name: db.name || userName || '',
        emoji: myEmoji(),
        /* Telegram only fills photo_url in some launch contexts, so this is
           often '' — the server treats that as "no photo" and the row falls
           back to initials, which is the same thing it did before. */
        photo: userPhoto || '',
        learned: db.cards.filter(c => c.stage >= 2).length,
        streak: db.streak || 0,
        total: db.cards.length,
      }),
    });
    if (!res.ok) return null;
    const out = await res.json();
    return out && typeof out.rank === 'number' ? out.rank : null;
  } catch (e) { return null; }
}

async function loadBoard(force) {
  if (boardState === 'loading') return;
  if (!force && boardState === 'ok' && Date.now() - boardAt < 30000) return;

  boardState = 'loading';
  renderBoardList(boardRows);

  const rank = await reportScore();       // publish first, so the list includes me
  if (rank) boardMine = rank;

  try {
    const res = await fetch('/api/board', { headers: { 'Accept': 'application/json' } });
    if (res.status === 503) { boardState = 'off'; boardRows = null; }
    else if (!res.ok) { boardState = 'error'; }
    else {
      const out = await res.json();
      boardRows = (out && Array.isArray(out.rows)) ? out.rows : [];
      boardState = 'ok';
      boardAt = Date.now();
    }
  } catch (e) { boardState = 'error'; }

  if (current === 'board') renderBoard();
}

function renderBoard() {
  const learned = db.cards.filter(c => c.stage >= 2).length;
  // with no name set the heading would just repeat the "You" tag below it
  const who = db.name || userName;
  $('you-name').textContent = who || t('boardYou');
  $('you-name').nextElementSibling.hidden = !who;
  paintAvatar($('you-av'), who || t('boardYou'), userPhoto);
  // the emoji holds the badge until the server can tell me where I stand
  $('you-rank').textContent = boardMine ? '#' + boardMine : myEmoji();
  $('you-rank').classList.toggle('tnum', !!boardMine);
  countTo($('you-learned'), learned);
  countTo($('you-streak'), db.streak || 0);
  countTo($('you-total'), db.cards.length);
  renderBoardList(boardRows);
}

/* The whole backend seam: assign boardRows = [{name, learned}] from a fetch
   and call renderBoard(). Nothing else needs to change. */
let boardRows = null;
function renderBoardList(rows) {
  const wrap = $('board-list');
  const has = !!(rows && rows.length);
  const empty = $('board-empty');
  empty.hidden = has;

  if (!has) {
    wrap.innerHTML = '';
    // say which kind of nothing this is, rather than one shrug for all of them
    empty.querySelector('.empty-sub').textContent =
      boardState === 'loading' ? t('boardLoading')
      : boardState === 'error' ? t('boardOffline')
      : boardState === 'ok' ? t('boardFirst')
      : t('boardSoon');
    return;
  }

  const mine = (db.name || userName || '').trim();
  wrap.innerHTML = rows.map((r, i) => `
    <div class="board-row${(mine && r.name === mine && (r.rank || i + 1) === boardMine) ? ' is-me' : ''}">
      <span class="board-rank tnum">${esc(String(r.rank || i + 1))}</span>
      ${avatarHTML(r.name, r.photo)}
      <span class="board-name">${esc(r.name)}</span>
      <span class="board-emo">${esc(r.emoji || '')}</span>
      <span class="board-score tnum">${esc(String(r.learned))}</span>
    </div>`).join('');
  stagger(wrap.querySelectorAll('.board-row'), 30, 300);
}

/* ═══════════════ SETTINGS ═══════════════ */
function buildEmojis() {
  const cur = myEmoji();
  $('emo-grid').innerHTML = EMOJIS.map(e =>
    '<button type="button" class="emo' + (e === cur ? ' on' : '') + '" data-emo="' + esc(e) +
    '" role="radio" aria-checked="' + (e === cur) + '">' + esc(e) + '</button>').join('');
}

$('emo-grid').addEventListener('click', e => {
  const b = e.target.closest('[data-emo]');
  if (!b) return;
  db.emoji = b.dataset.emo;
  saveNow();
  haptic('select');
  buildEmojis();
  $('you-rank').textContent = myEmoji();
});

function renderSettings() {
  setSyncState(canSync() ? syncState : 'off');
  $('f-name').value = db.name || userName || '';
  buildEmojis();
  paintAvatar($('set-av'), db.name || userName || '?', userPhoto);
  $('lang-now').textContent = I.NAMES[lang];
  const theme = document.documentElement.getAttribute('data-theme');
  document.querySelectorAll('#seg-theme button').forEach(b =>
    b.classList.toggle('on', b.dataset.themeSet === theme));
  document.querySelectorAll('#seg-focus button').forEach(b =>
    b.classList.toggle('on', +b.dataset.focus === (db.focusMin || 25)));
  document.querySelectorAll('#seg-rest button').forEach(b =>
    b.classList.toggle('on', +b.dataset.rest === (db.restMin || 5)));
  document.querySelectorAll('#seg-sfx button').forEach(b =>
    b.classList.toggle('on', (b.dataset.sfx === '1') === (db.sfx !== false)));
}

$('btn-name').addEventListener('click', () => {
  db.name = $('f-name').value.trim().slice(0, 24);
  userName = db.name;
  saveNow();
  $('greet').textContent = userName ? t('greet') + ', ' + userName : t('greet');
  paintAvatar($('set-av'), userName || '?', userPhoto);
  haptic('notify', 'success');
  toast(t('tNameSaved'));
});

$('seg-theme').addEventListener('click', e => {
  const b = e.target.closest('[data-theme-set]');
  if (!b) return;
  db.theme = b.dataset.themeSet; saveNow();
  applyTheme(db.theme); renderSettings(); haptic('select');
});
$('seg-sfx').addEventListener('click', e => {
  const b = e.target.closest('[data-sfx]');
  if (!b) return;
  db.sfx = b.dataset.sfx === '1'; saveNow();
  renderSettings(); haptic('select');
  /* Play the thing that was just switched on. It answers the only question the
     row raises — what does it sound like — and it is also the tap that unlocks
     the audio context, so the first real answer sound is not the one lost to
     the browser's gesture rule. */
  if (db.sfx) sfx('right');
});
$('seg-focus').addEventListener('click', e => {
  const b = e.target.closest('[data-focus]');
  if (!b) return;
  db.focusMin = +b.dataset.focus; saveNow();
  if (!pom.running && pom.phase === 'focus') pom.left = 0;
  renderSettings(); pomRender(); haptic('select');
});
$('seg-rest').addEventListener('click', e => {
  const b = e.target.closest('[data-rest]');
  if (!b) return;
  db.restMin = +b.dataset.rest; saveNow();
  if (!pom.running && pom.phase === 'rest') pom.left = 0;
  renderSettings(); pomRender(); haptic('select');
});

/* ---------- export ----------
   <a download> is ignored outright by Telegram's iOS and Android WebViews:
   the tap does nothing and click() does not throw, so the old code claimed
   success every time and handed the user nothing. Each route below is either
   verifiable or not attempted, and the toast says which one actually ran. */
function backupName() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return 'koko-' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '.json';
}

function tryDownload(text, name, type) {
  try {
    const url = URL.createObjectURL(new Blob([text], { type: type || 'application/json' }));
    const el = document.createElement('a');
    el.href = url; el.download = name; el.rel = 'noopener';
    document.body.appendChild(el); el.click(); el.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return true;
  } catch (e) { return false; }
}

async function tryCopy(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (e) {/* denied, or not a secure context */}
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:-2000px;left:0;opacity:0';
    document.body.appendChild(ta);
    ta.select(); ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (e) { return false; }
}

/* The words a person actually collected, numbered #1..#N in the order they were
   added — the thing you would print out and keep. */
function wordListHTML(standalone) {
  const rows = db.cards.slice().sort((x, y) => (x.seq || 0) - (y.seq || 0));
  let when = '';
  try { when = new Date().toLocaleDateString(); } catch (e) {}

  const body = rows.map(c => '<tr>' +
    '<td class="pr-n">' + esc(String(c.seq || '')) + '</td>' +
    '<td class="pr-ko" lang="ko">' + esc(c.korean) + '</td>' +
    '<td class="pr-rom">' + esc(c.romanization || '') + '</td>' +
    '<td class="pr-tr">' + esc(c.translation) + '</td>' +
    '<td class="pr-mn">' + esc([c.harmonization, c.scene].filter(Boolean).join(' \u00b7 ')) + '</td>' +
    '</tr>').join('');

  const inner =
    '<div class="pr-head"><span class="pr-title">KOKO</span>' +
    '<span class="pr-meta">' + esc(t('impBackupSub', { n: rows.length })) +
    (when ? ' \u00b7 ' + esc(when) : '') + '</span></div>' +
    '<table class="pr-tbl"><thead><tr>' +
    '<th class="pr-n">#</th><th>' + esc(t('fKorean')) + '</th><th>' + esc(t('fRom')) +
    '</th><th>' + esc(t('fUz')) + '</th><th>' + esc(t('mnemonic')) + '</th>' +
    '</tr></thead><tbody>' + body + '</tbody></table>';

  if (!standalone) return inner;

  /* a self-contained file, for clients whose WebView has no print dialog */
  return '<!doctype html><html lang="' + esc(I.T[lang].htmlLang) + '"><head>' +
    '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>KOKO</title><style>' + PRINT_CSS + '</style></head>' +
    '<body><div id="print-sheet">' + inner + '</div></body></html>';
}

/* the print rules, lifted out of the page so the standalone file carries them */
const PRINT_CSS = [
  'body{margin:20px;background:#fff;color:#000;font-family:system-ui,-apple-system,sans-serif;font-size:11pt}',
  '.pr-head{display:flex;align-items:baseline;justify-content:space-between;border-bottom:2px solid #000;padding-bottom:6px;margin-bottom:12px}',
  '.pr-title{font-size:20px;font-weight:800;letter-spacing:.04em}',
  '.pr-meta{font-size:11px;color:#555}',
  '.pr-tbl{width:100%;border-collapse:collapse}',
  '.pr-tbl th{font-size:10px;text-transform:uppercase;letter-spacing:.06em;text-align:left;padding:0 8px 5px 0;border-bottom:1px solid #999;color:#444}',
  '.pr-tbl td{padding:6px 8px 6px 0;border-bottom:1px solid #e2e2e2;vertical-align:top}',
  '.pr-tbl tr{break-inside:avoid}',
  '.pr-n{width:44px;color:#666}',
  '.pr-ko{font-family:"Noto Sans KR","Malgun Gothic","Apple SD Gothic Neo",sans-serif;font-size:15px;font-weight:700;white-space:nowrap}',
  '.pr-rom{font-size:12px;color:#666;white-space:nowrap}',
  '.pr-tr{font-weight:600}',
  '.pr-mn{font-size:12px;color:#555}',
  'thead{display:table-header-group}',
  '@page{margin:14mm}',
].join('');

function exportWords() {
  if (!db.cards.length) { toast(t('impNone')); haptic('notify', 'warning'); return; }
  const sheet = $('print-sheet');
  sheet.innerHTML = wordListHTML(false);

  const stamp = backupName().slice(5, 15);      // YYYY-MM-DD
  const title = document.title;
  document.title = 'koko-words-' + stamp;       // most browsers name the PDF after this

  let printed = false;
  try {
    if (typeof window.print === 'function') { window.print(); printed = true; }
  } catch (e) {/* a WebView with no print dialog */}
  setTimeout(() => { document.title = title; sheet.innerHTML = ''; }, 1500);

  if (printed) { haptic('notify', 'success'); return; }
  /* no dialog here, so hand over a file they can open and print anywhere */
  if (tryDownload(wordListHTML(true), 'koko-words-' + stamp + '.html', 'text/html')) {
    toast(t('tWordsFile')); haptic('notify', 'success'); return;
  }
  toast(t('tExpFail')); haptic('notify', 'error');
}

$('btn-words').addEventListener('click', exportWords);

/* ---------- speech check ----------
   Telegram runs inside a different WebView on every platform and each one
   answers differently about speech. Rather than guess from here, this reports
   what the device in the user's hand actually does. */
/* Where this particular device hides its voice list. Worth naming exactly:
   "system speech settings" sends people hunting, and most give up. */
function voiceHelp() {
  const p = inTelegram ? String(tg.platform || '') : '';
  const ua = navigator.userAgent || '';
  if (p === 'ios' || /iPhone|iPad|iPod/.test(ua))
    return 'iPhone: Settings > Accessibility > Spoken Content > Voices > add Korean';
  if (p === 'android' || /Android/.test(ua))
    return 'Android: Settings > Accessibility > Text-to-speech output > Install voice data > Korean';
  if (p === 'macos' || /Mac OS X/.test(ua))
    return 'Mac: System Settings > Accessibility > Spoken Content > System Voice > Manage Voices > Korean';
  if (/Windows/.test(ua))
    return 'Windows: Settings > Time & language > Speech > Manage voices > Add voices > Korean. ' +
           'Then restart the browser — it only reads the voice list at startup.';
  return 'Install a Korean voice in your system speech settings, then restart the browser.';
}

function speechCheck() {
  const out = [];
  const plat = inTelegram ? ('telegram ' + (tg.platform || '?')) : 'browser';
  out.push('platform: ' + plat);

  if (!canSpeak()) {
    out.push('engine: MISSING');
    out.push('');
    out.push('This browser has no speech engine, so no word can be spoken here.');
    notify(out.join('\n'));
    return;
  }

  let vs = [];
  try { vs = window.speechSynthesis.getVoices() || []; } catch (e) { out.push('getVoices threw'); }
  out.push('engine: present');
  out.push('voices: ' + vs.length);
  out.push('korean: ' + (koVoice ? koVoice.name + ' / ' + koVoice.lang : 'NONE'));
  if (vs.length) out.push('langs: ' + vs.map(v => v.lang).slice(0, 10).join(' '));
  if (!koVoice && vs.length) { out.push(''); out.push(voiceHelp()); }

  const fired = [];
  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    out.push('events: ' + (fired.length ? fired.join(' ') : 'NONE FIRED'));
    if (!fired.length) {
      out.push('');
      out.push(vs.length
        ? 'The engine accepted the word and then stayed silent. On this WebView, speech is not available.'
        : 'The engine reports no voices at all, which is usual inside an app WebView.');
    }
    notify(out.join('\n'));
  };

  try {
    const u = new SpeechSynthesisUtterance('\uD559\uAD50');
    u.lang = 'ko-KR';
    if (koVoice) u.voice = koVoice;
    u.onstart = () => fired.push('start');
    u.onend = () => { fired.push('end'); finish(); };
    u.onerror = e => { fired.push('error:' + ((e && e.error) || '?')); finish(); };
    window.speechSynthesis.speak(u);
  } catch (e) {
    fired.push('threw:' + (e && e.message));
  }
  setTimeout(finish, 2600);
}

$('btn-saytest').addEventListener('click', speechCheck);

/* RFC 4180: a field holding a comma, a quote or a newline is wrapped, and an
   inner quote is doubled. Without this a translation like "love, affection"
   would come back as two columns. */
function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function wordsCsv() {
  const rows = db.cards.slice().sort((x, y) => (x.seq || 0) - (y.seq || 0));
  // Excel reads a bare UTF-8 CSV as mojibake; the BOM is what makes Hangul
  // survive a double-click. Our own importer strips it again on the way back.
  return '\uFEFF' + rows.map(c => csvCell(c.korean) + ',' + csvCell(c.translation)).join('\r\n');
}

async function exportBackup() {
  if (!db.cards.length) { toast(t('impNone')); haptic('notify', 'warning'); return; }
  const text = wordsCsv();
  const name = 'koko-words-' + backupName().slice(5, 15) + '.csv';
  // the two clients where the anchor is known to be dead
  const deadAnchor = inTelegram && (tg.platform === 'ios' || tg.platform === 'android');

  let file = null;
  try { file = new File([text], name, { type: 'text/csv' }); } catch (e) {}
  const shareable = !!(file && navigator.canShare && navigator.canShare({ files: [file] }));

  if (!deadAnchor && tryDownload(text, name, 'text/csv;charset=utf-8')) {
    toast(t('tExported')); haptic('notify', 'success'); return;
  }

  if (shareable) {
    try {
      // A share sheet that never opens leaves the promise pending forever and
      // the user staring at a button that did nothing. Losing the race falls
      // through to the clipboard; a real sheet still resolves on its own.
      const SHARE_LIMIT = 15000;
      let timedOut = false;
      const raced = await Promise.race([
        navigator.share({ files: [file], title: 'KOKO' }).then(() => 'shared'),
        new Promise(r => setTimeout(() => { timedOut = true; r('timeout'); }, SHARE_LIMIT)),
      ]);
      if (raced === 'shared') { toast(t('tExpShared')); haptic('notify', 'success'); return; }
      if (!timedOut) return;
    } catch (e) {
      if (e && e.name === 'AbortError') return;    // sheet dismissed: not a failure
    }
  }

  if (await tryCopy(text)) { toast(t('tExpCopied')); haptic('notify', 'success'); return; }

  // last resort on a locked-down WebView: still try the anchor rather than nothing
  if (deadAnchor && tryDownload(text, name, 'text/csv;charset=utf-8')) { toast(t('tExported')); return; }

  toast(t('tExpFail'));
  haptic('notify', 'error');
}

$('btn-export').addEventListener('click', exportBackup);

$('btn-reset').addEventListener('click', () => {
  confirmAsk(t('setResetConfirm'), async () => {
    const btn = $('btn-reset');
    btn.disabled = true;

    /* Stop anything already on its way out before touching the cloud. A
       deferred write landing after localStorage is cleared would put the deck
       straight back, and pagehide flushes one on the way into the reload. */
    clearSave();
    savePending = false;
    if (syncTimer) { clearTimeout(syncTimer); syncTimer = 0; }

    const stamp = Date.now();
    try {
      await wipeCloud(stamp);
    } catch (e) {
      // nothing has been deleted, so say so and leave the deck exactly as it was
      save();                              // re-arm the write we just cancelled
      btn.disabled = false;
      toast(t('tResetFail'));
      haptic('notify', 'error');
      return;
    }

    /* Written rather than removed, and carrying the same stamp as the cloud:
       clearing the key outright would leave this device at lastWipeAt 0, so the
       first sync after the reload would read its own tombstone as news and wipe
       a deck that is already empty. */
    try {
      localStorage.setItem(KEY, JSON.stringify(Object.assign({}, DEFAULTS, {
        theme: db.theme, lang: db.lang, kbNative: db.kbNative, sfx: db.sfx,
        lastWipeAt: stamp,
      })));
    } catch (e) { try { localStorage.removeItem(KEY); } catch (_) {} }
    location.reload();
  });
});

/* ═══════════════ BULK IMPORT ═══════════════
   People arrive with a file someone else made: a CSV out of Excel, a tab
   export from Anki, a note full of "학교 - maktab" lines. None of them agree on
   a separator, a column order, or an encoding, so the parser guesses and then
   *shows its guess* before a single card is written.
   ══════════════════════════════════════════════ */
const IMP_MAX_ROWS = 20000;              // past this the tab, not the app, is the limit
const IMP_MAX_BYTES = 8 * 1024 * 1024;
const IMP_SAMPLE = 5;
const HANGUL = /[\u1100-\u11FF\u3130-\u318F\uA960-\uA97F\uAC00-\uD7A3]/;
const IMP_ROLES = ['korean', 'translation', 'rom', 'harm', 'scene', 'skip'];
const IMP_ROLE_KEY = {
  korean: 'impRoleKo', translation: 'impRoleTr', rom: 'impRoleRom',
  harm: 'impRoleHarm', scene: 'impRoleScene', skip: 'impRoleSkip'
};
const HEAD_WORDS = new RegExp('^(korean|korea|hangul|\ud55c\uad6d\uc5b4|\ub2e8\uc5b4|word|words|term|so.?z|koreys\\w*|' +
  '\u0441\u043b\u043e\u0432\u043e|\u043a\u043e\u0440\u0435\u0439\u0441\u043a\\w*|translation|tarjima|ma.?no|\u043f\u0435\u0440\u0435\u0432\u043e\u0434|\u0437\u043d\u0430\u0447\u0435\u043d\u0438\u0435|meaning|\ub73b|english|uzbek|' +
  'reading|pronunciation|talaffuz|romanization|\ubc1c\uc74c|back|front)$', 'i');

let impRows = null;        // string[][], header already dropped
let impMap = [];           // one role per column
let impCut = 0;            // lines dropped by the row cap
let impBatch = null;       // id of the last committed import, for undo
let impBackup = null;      // a parsed KOKO backup, when that is what was handed to us
let impLast = null;        // {n, a, b} of that import, so it survives a language change
let impBusy = false;

/* Excel on a Korean Windows still writes EUC-KR, and old Russian exports are
   cp1251. Decode as UTF-8 first; a replacement char means it was something else. */
function impDecode(buf) {
  let s = new TextDecoder('utf-8').decode(buf);
  if (s.indexOf('\uFFFD') >= 0) {
    for (const enc of ['euc-kr', 'windows-1251', 'windows-1252']) {
      try {
        const alt = new TextDecoder(enc).decode(buf);
        if (alt.indexOf('\uFFFD') < 0) { s = alt; break; }
      } catch (e) {/* encoding not supported here */}
    }
  }
  return s.replace(/^\uFEFF/, '');
}

/* RFC 4180 for single-character separators: "a,b" is one field, "" is a quote */
function impParseQuoted(text, d) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch !== '"') { f += ch; }
      else if (text[i + 1] === '"') { f += '"'; i++; }
      else q = false;
    } else if (ch === '"' && f === '') q = true;
    else if (ch === d) { row.push(f); f = ''; }
    else if (ch === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else if (ch !== '\r') f += ch;
  }
  row.push(f); rows.push(row);
  return rows;
}

/* one line, quote-aware. The multi-line parser below is the real one; this is
   for scoring candidates, where a quoted comma must not look like a column. */
function impSplitLine(line, d) {
  if (line.indexOf('"') < 0) return line.split(d);
  const out = []; let f = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch !== '"') f += ch;
      else if (line[i + 1] === '"') { f += '"'; i++; }
      else q = false;
    } else if (ch === '"' && f === '') q = true;
    else if (ch === d) { out.push(f); f = ''; }
    else f += ch;
  }
  out.push(f);
  return out;
}

/* a cell may still arrive quoted from a path that did not parse quotes */
function impUnquote(v) {
  const s = String(v == null ? '' : v).trim();
  return (s.length > 1 && s[0] === '"' && s[s.length - 1] === '"')
    ? s.slice(1, -1).replace(/""/g, '"').trim() : s;
}

/* last resort: no separator at all, so cut where the Hangul run ends */
function impSplitHangul(line) {
  let a = -1, b = -1;
  for (let i = 0; i < line.length; i++) {
    if (HANGUL.test(line[i])) { if (a < 0) a = i; b = i; }
  }
  if (a < 0) return [line.trim()];
  const ko = line.slice(a, b + 1).trim();
  const rest = (line.slice(0, a) + ' ' + line.slice(b + 1))
    .replace(/^[\s\-\u2013\u2014:,;|=.\d)(\]\[]+/, '')
    .replace(/[\s\-\u2013\u2014:,;|=]+$/, '').trim();
  return rest ? [ko, rest] : [ko];
}

const IMP_QUOTED = ['\t', ';', ','];      // the three that show up quoted in the wild
const IMP_CAND = [
  { id: 'tab',   ch: '\t' },
  { id: 'semi',  ch: ';' },
  { id: 'comma', ch: ',' },
  { id: 'pipe',  ch: '|' },
  { id: 'eq',    ch: '=' },
  { id: 'dash',  re: /\s+[-\u2013\u2014]+\s+/ },
  { id: 'colon', re: /\s*[:\uFF1A]\s+/ },
  { id: 'gap',   re: /\s{2,}/ }
];

/* how well does this separator explain the file? coverage x consistency */
function impScore(lines, split) {
  let two = 0; const counts = {};
  for (const l of lines) {
    const f = split(l).map(s => s.trim()).filter(s => s !== '');
    if (f.length >= 2) two++;
    counts[f.length] = (counts[f.length] || 0) + 1;
  }
  let modal = 0, mc = 0;
  for (const k in counts) if (counts[k] > mc) { mc = counts[k]; modal = +k; }
  if (modal < 2) return 0;
  return (two / lines.length) * (mc / lines.length);
}

function impSplitAll(text) {
  const lines = text.split(/\r\n|\r|\n/).filter(l => l.trim() !== '');
  if (!lines.length) return [];
  const sample = lines.slice(0, 200);

  let best = null, bestScore = 0.55;      // below this, nothing really fits
  for (const c of IMP_CAND) {
    const split = c.ch
      ? (IMP_QUOTED.indexOf(c.ch) >= 0 ? (l => impSplitLine(l, c.ch)) : (l => l.split(c.ch)))
      : (l => l.split(c.re));
    const s = impScore(sample, split);
    if (s > bestScore) { bestScore = s; best = c; }
  }

  let rows;
  if (best && best.ch && IMP_QUOTED.indexOf(best.ch) >= 0) {
    rows = impParseQuoted(text, best.ch).filter(r => r.some(v => v.trim() !== ''));
  } else if (best) {
    const split = best.ch ? (l => l.split(best.ch)) : (l => l.split(best.re));
    rows = lines.map(split);
  } else {
    rows = lines.map(impSplitHangul);
  }
  return rows.map(r => r.map(v => impUnquote(v).slice(0, 300)));
}

/* the Korean column is the one actually holding Hangul — order varies by file */
function impAutoMap(rows) {
  const n = rows.reduce((m, r) => Math.max(m, r.length), 0);
  const hang = [], fill = [];
  for (let c = 0; c < n; c++) {
    let h = 0, f = 0;
    for (const r of rows) {
      const v = r[c] || '';
      if (v) { f++; if (HANGUL.test(v)) h++; }
    }
    hang.push(f ? h / f : 0);
    fill.push(rows.length ? f / rows.length : 0);
  }
  const map = new Array(n).fill('skip');
  let ko = -1, best = 0.5;
  for (let c = 0; c < n; c++) if (fill[c] > 0.5 && hang[c] > best) { best = hang[c]; ko = c; }
  if (ko < 0) ko = 0;                     // romanised-only file: assume column 1
  map[ko] = 'korean';
  let tr = -1;
  for (let c = 0; c < n; c++) if (c !== ko && fill[c] > 0.5) { tr = c; break; }
  if (tr < 0) for (let c = 0; c < n; c++) if (c !== ko) { tr = c; break; }
  if (tr >= 0) map[tr] = 'translation';
  return map;
}

/* row 0 is a header if it names fields, or if it alone lacks the Hangul
   that the rest of its column has */
function impIsHeader(rows, map) {
  if (rows.length < 2) return false;
  const first = rows[0];
  const named = first.filter(v => v && HEAD_WORDS.test(v)).length;
  if (named >= Math.max(1, Math.ceil(first.filter(v => v).length / 2))) return true;
  const ko = map.indexOf('korean');
  if (ko < 0 || HANGUL.test(first[ko] || '')) return false;
  let h = 0, n = 0;
  for (let i = 1; i < Math.min(rows.length, 40); i++) {
    const v = rows[i][ko] || '';
    if (v) { n++; if (HANGUL.test(v)) h++; }
  }
  return n > 0 && h / n > 0.6;
}

const impCell = (r, i) => (i >= 0 && r[i] ? r[i] : '');
const normKo = s => String(s || '').replace(/\s+/g, '').toLowerCase();

/* You usually notice a bad import from the deck, not from the result panel —
   so coming back to an untouched Import screen keeps the panel, and Undo. */
function impEnter() {
  if (impBatch && impLast && !$('imp-text').value.trim()) { impShowResult(true); return; }
  impPreview();
}

/* keepPicker: arriving back here is a request to import something, so the box
   comes with the panel. Landing here straight off an import is not, so it does
   not — that moment belongs to the outcome.

   Hiding it unconditionally made this a dead end. impEnter shows this panel on
   every arrival while impBatch is set; the panel offers only Undo and My words;
   and the single line that clears impBatch is an input handler on the textarea
   that had just been hidden. One import per launch, with no way back to the box
   short of undoing the import or restarting the app. */
function impShowResult(keepPicker) {
  if (!impLast) return;
  $('imp-in').hidden = !keepPicker;
  $('imp-prev').hidden = true;
  $('imp-acts').hidden = true;
  $('imp-res').hidden = false;
  $('imp-res-acts').hidden = false;
  $('imp-res-n').textContent = impLast.n;
  $('imp-res-t').textContent = t('impDone', { n: impLast.n });
  $('imp-res-sub').textContent = t('impRange', { a: impLast.a, b: impLast.b });

  /* Only offer it while there is still something in the set to learn. Coming
     back to this panel after finishing them should not promise a session that
     would open empty. */
  const left = impBatch
    ? db.cards.filter(c => c.batch === impBatch && (isNew(c) || c.due <= Date.now())).length
    : 0;
  $('imp-learn').hidden = !left;
  $('imp-learn').textContent = t('impLearn', { n: left });
}

/* a backup is JSON, not a word list — same picker, different outcome */
function impReadBackup(text) {
  const s = text.trim();
  if (s.charAt(0) !== '{') return null;
  let o;
  try { o = JSON.parse(s); } catch (e) { return null; }
  if (!o || typeof o !== 'object' || !Array.isArray(o.cards)) return null;
  const cards = o.cards;
  o = plain(o);
  o.cards = cards;
  return o;
}

function impShowBackup(o) {
  impBackup = o;
  const n = o.cards.length;
  let when = '';
  try { if (o.savedAt) when = new Date(o.savedAt).toLocaleDateString(); } catch (e) {}
  $('imp-prev').hidden = false;
  $('imp-found').textContent = t('impBackup');
  $('imp-tbl').innerHTML = '<p class="imp-bk">' +
    esc(t('impBackupSub', { n: n })) + (when ? ' \u00b7 ' + esc(when) : '') + '</p>';
  $('imp-warn').textContent = t('impRestoreWarn');
  $('imp-warn').className = 'imp-warn danger';
  $('imp-warn').hidden = false;
  $('imp-go').textContent = t('impRestore');
  $('imp-go').disabled = false;
}

function impRestore() {
  const o = impBackup;
  if (!o) return;
  confirmAsk(t('impRestoreConfirm', { n: o.cards.length }), () => {
    const prevRaw = (() => { try { return localStorage.getItem(KEY); } catch (e) { return null; } })();
    const now = Date.now();
    const next = Object.assign({}, DEFAULTS, o);
    delete next.app; delete next.v; delete next.savedAt;

    // A backup is a file from anywhere — hand-edited, truncated, or hostile.
    // Every field is re-shaped, bounded and type-checked on the way in.
    let maxSeq = 0;
    next.cards = o.cards
      .slice(0, IMP_MAX_ROWS)
      .filter(c => c && typeof c === 'object' && !Array.isArray(c) &&
                   String(c.korean || '').trim())
      .map((c, i) => {
        const src = plain(c);
        const card = Object.assign({}, CARD_SHAPE);
        card.korean = clampStr(src.korean, 120).trim();
        card.romanization = clampStr(src.romanization, 120);
        card.translation = clampStr(src.translation, 200);
        card.harmonization = clampStr(src.harmonization, 120);
        card.scene = clampStr(src.scene, 400);
        card.stage = clampInt(src.stage, 0, 3, 0);
        card.reps = clampInt(src.reps, 0, 1e6, 0);
        card.lapses = clampInt(src.lapses, 0, 1e6, 0);
        card.ease = Math.min(5, Math.max(1.3, Number(src.ease) || 2.5));
        card.interval = clampInt(src.interval, 0, 3650, 0);
        card.failStreak = clampInt(src.failStreak, 0, 999, 0);
        card.mark = clampInt(src.mark, 0, 2, 0);
        card.id = clampStr(src.id, 64) || newId(now + i);
        card.seq = clampInt(src.seq, 0, 1e9, 0);
        card.due = clampInt(src.due, 0, 4e15, now) || now;
        card.createdAt = clampInt(src.createdAt, 0, 4e15, now - i) || (now - i);
        if (src.batch) card.batch = clampStr(src.batch, 40);
        maxSeq = Math.max(maxSeq, card.seq);
        return card;
      });
    next.cards.forEach(c => { if (!c.seq) c.seq = ++maxSeq; });
    next.nextSeq = Math.max(clampInt(next.nextSeq, 1, 1e9, 1), maxSeq + 1);
    next.theme = (next.theme === 'dark' || next.theme === 'light') ? next.theme : null;
    next.lang = I.T[next.lang] ? next.lang : null;
    next.name = clampStr(next.name, 24);
    next.emoji = EMOJIS.indexOf(next.emoji) >= 0 ? next.emoji : '';
    next.focusMin = clampInt(next.focusMin, 1, 180, 25);
    next.restMin = clampInt(next.restMin, 1, 120, 5);
    next.streak = clampInt(next.streak, 0, 1e6, 0);
    next.pomCount = clampInt(next.pomCount, 0, 1e7, 0);
    next.lastDay = clampStr(next.lastDay, 10);
    // absent means an older backup, which predates the setting — so: on
    next.sfx = next.sfx !== false;

    const before = db;
    db = next;
    if (!commit(prevRaw)) { db = before; return; }

    impBackup = null; impBatch = null; impLast = null;
    impRows = null;
    deckShown = DECK_PAGE;
    $('imp-text').value = '';
    applyTheme(db.theme || document.documentElement.getAttribute('data-theme'));
    applyLang(db.lang || lang);
    userName = db.name || userName;
    $('greet').textContent = userName ? t('greet') + ', ' + userName : t('greet');
    haptic('notify', 'success');
    toast(t('tRestored', { n: db.cards.length }));
    go('deck');
  });
}

function impPreview() {
  const text = $('imp-text').value;
  impCut = 0;
  impBackup = null;
  $('imp-in').hidden = false;
  $('imp-res').hidden = true;
  $('imp-res-acts').hidden = true;
  $('imp-acts').hidden = false;

  if (!text.trim()) {
    impRows = null;
    $('imp-prev').hidden = true;
    $('imp-go').disabled = true;
    $('imp-go').textContent = t('impGo', { n: 0 });
    return;
  }

  const bk = impReadBackup(text);
  if (bk) { impRows = null; impShowBackup(bk); return; }

  let rows = impSplitAll(text);
  if (rows.length > IMP_MAX_ROWS) { impCut = rows.length - IMP_MAX_ROWS; rows = rows.slice(0, IMP_MAX_ROWS); }
  impMap = impAutoMap(rows);
  if (impIsHeader(rows, impMap)) {
    rows = rows.slice(1);
    impMap = impAutoMap(rows);            // re-read now that the labels are gone
  }
  impRows = rows;
  impRender();
}

function impRender() {
  const rows = impRows || [];
  const koC = impMap.indexOf('korean'), trC = impMap.indexOf('translation');
  const seen = new Set(db.cards.map(c => normKo(c.korean)));
  const inFile = new Set();
  let good = 0, dupes = 0, bad = 0;

  for (const r of rows) {
    const ko = impCell(r, koC), tr = impCell(r, trC);
    if (!ko || !tr) { bad++; continue; }
    const k = normKo(ko);
    if (seen.has(k) || inFile.has(k)) { dupes++; continue; }
    inFile.add(k); good++;
  }

  $('imp-prev').hidden = false;
  $('imp-found').textContent = t('impFound', { n: rows.length });

  const cols = impMap.length;
  const head = impMap.map((role, i) =>
    '<th><select class="imp-sel' + (role === 'korean' || role === 'translation' ? ' on' : '') +
    '" data-col="' + i + '" aria-label="' + esc(t('impCol', { n: i + 1 })) + '">' +
    IMP_ROLES.map(r => '<option value="' + r + '"' + (r === role ? ' selected' : '') + '>' +
      esc(t(IMP_ROLE_KEY[r])) + '</option>').join('') +
    '</select></th>').join('');

  const body = rows.slice(0, IMP_SAMPLE).map(r => '<tr>' +
    impMap.map((role, i) => '<td class="' + (role === 'korean' ? 'is-ko' : role === 'skip' ? 'is-off' : '') +
      '"' + (role === 'korean' ? ' lang="ko"' : '') + '>' + esc(r[i] || '') + '</td>').join('') +
    '</tr>').join('');

  $('imp-tbl').innerHTML = cols
    ? '<table><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table>' : '';

  const notes = [];
  if (koC < 0 || trC < 0) notes.push(t('impNeed'));
  if (dupes) notes.push(t('impDupes', { n: dupes }));
  if (bad) notes.push(t('impBad', { n: bad }));
  if (impCut) notes.push(t('impCut', { n: IMP_MAX_ROWS }));
  $('imp-warn').innerHTML = notes.map(esc).join('<br>');
  $('imp-warn').className = 'imp-warn';
  $('imp-warn').hidden = !notes.length;

  $('imp-go').textContent = t('impGo', { n: good });
  $('imp-go').disabled = good === 0 || impBusy;
}

/* one role per column: assigning Korean or Translation swaps with whoever had it */
$('imp-tbl').addEventListener('change', e => {
  const sel = e.target.closest('.imp-sel');
  if (!sel) return;
  const col = +sel.dataset.col, role = sel.value;
  if (role !== 'skip') {
    const prev = impMap.indexOf(role);
    if (prev >= 0 && prev !== col) impMap[prev] = impMap[col];
  }
  impMap[col] = role;
  haptic('select');
  impRender();
});

let impTypeTimer;
$('imp-text').addEventListener('input', () => {
  if ($('imp-text').value.trim()) { impBatch = null; impLast = null; }
  clearTimeout(impTypeTimer);
  impTypeTimer = setTimeout(impPreview, 220);   // a paste of 5k lines needs a breath
});

async function impReadFile(f) {
  if (f.size > IMP_MAX_BYTES) { toast(t('impBig')); return; }
  try {
    const buf = await f.arrayBuffer();
    $('imp-text').value = impDecode(buf);
    haptic('notify', 'success');
    impPreview();
  } catch (e) { toast(t('impBig')); }
}

$('imp-file').addEventListener('change', e => {
  const f = e.target.files && e.target.files[0];
  if (f) impReadFile(f);
  e.target.value = '';        // picking the same file twice must still fire
});

/* desktop Telegram and browsers can drop a file straight onto the zone */
const impDrop = $('imp-drop');
['dragenter', 'dragover'].forEach(ev => impDrop.addEventListener(ev, e => {
  e.preventDefault(); impDrop.classList.add('over');
}));
['dragleave', 'drop'].forEach(ev => impDrop.addEventListener(ev, e => {
  e.preventDefault(); impDrop.classList.remove('over');
}));
impDrop.addEventListener('drop', e => {
  const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (f) impReadFile(f);
});

$('imp-clear').addEventListener('click', () => {
  $('imp-text').value = '';
  haptic('select');
  impPreview();
});
$('imp-back').addEventListener('click', () => { haptic('select'); go('add'); });

$('imp-go').addEventListener('click', () => {
  if (impBusy) return;
  if (impBackup) { impRestore(); return; }
  if (!impRows) return;
  const koC = impMap.indexOf('korean'), trC = impMap.indexOf('translation');
  if (koC < 0 || trC < 0) return;

  impBusy = true;
  $('imp-go').disabled = true;
  $('imp-prog').hidden = false;
  $('imp-prev').hidden = true;
  $('imp-in').hidden = true;
  window.scrollTo(0, 0);

  const prevRaw = (() => { try { return localStorage.getItem(KEY); } catch (e) { return null; } })();
  const now = Date.now();
  const batch = 'b' + now;
  const romC = impMap.indexOf('rom'), harmC = impMap.indexOf('harm'), sceneC = impMap.indexOf('scene');
  const seen = new Set(db.cards.map(c => normKo(c.korean)));
  const made = [];
  let i = 0;

  const chunk = () => {
    const end = Math.min(i + 400, impRows.length);
    for (; i < end; i++) {
      const r = impRows[i];
      const ko = impCell(r, koC), tr = impCell(r, trC);
      if (!ko || !tr) continue;
      const k = normKo(ko);
      if (seen.has(k)) continue;
      seen.add(k);
      // createdAt walks backwards so the deck's newest-first sort shows the
      // file in its original order, #1 at the top
      made.push(newCard({
        korean: ko.slice(0, 120), translation: tr.slice(0, 200),
        romanization: impCell(r, romC).slice(0, 120),
        harmonization: impCell(r, harmC).slice(0, 120),
        scene: impCell(r, sceneC).slice(0, 400),
        batch: batch, createdAt: now - made.length
      }, now + made.length));
    }
    $('imp-bar-fill').style.width = Math.round(i / impRows.length * 100) + '%';
    if (i < impRows.length) { setTimeout(chunk, 0); return; }
    impFinish(made, batch, prevRaw);
  };
  setTimeout(chunk, 60);       // let the progress bar paint before the work starts
});

function impFinish(made, batch, prevRaw) {
  impBusy = false;
  $('imp-prog').hidden = true;
  $('imp-bar-fill').style.width = '0%';

  if (!made.length) {
    $('imp-in').hidden = false;
    $('imp-prev').hidden = false;
    toast(t('impNone'));
    haptic('notify', 'warning');
    return;
  }

  const firstSeq = made[0].seq, lastSeq = made[made.length - 1].seq;
  db.cards = made.concat(db.cards);

  if (!commit(prevRaw)) {
    // rolled all the way back — db is whatever was on disk before.
    // Say so first: rebuilding the preview re-parses the whole paste, which on
    // the 20k-row file that caused this takes long enough to notice.
    toast(t('impFull'));
    haptic('notify', 'error');
    setTimeout(impPreview, 0);
    return;
  }

  impBatch = batch;
  impLast = { n: made.length, a: firstSeq, b: lastSeq };
  deckShown = DECK_PAGE;
  $('imp-text').value = '';
  impRows = null;
  impShowResult();
  haptic('notify', 'success');
  renderHome();
}

$('imp-undo').addEventListener('click', () => {
  if (!impBatch) return;
  const prevRaw = (() => { try { return localStorage.getItem(KEY); } catch (e) { return null; } })();
  const gone = db.cards.filter(c => c.batch === impBatch);
  if (!gone.length) return;
  const maxSeq = gone.reduce((m, c) => Math.max(m, c.seq || 0), 0);
  db.cards = db.cards.filter(c => c.batch !== impBatch);
  // an import that never happened should give its numbers back — but only if
  // nothing has been added on top of it since
  if (maxSeq === (db.nextSeq || 1) - 1) db.nextSeq = maxSeq - gone.length + 1;
  commit(prevRaw);
  impBatch = null; impLast = null;
  deckShown = DECK_PAGE;
  $('imp-res').hidden = true;
  $('imp-res-acts').hidden = true;
  $('imp-acts').hidden = false;
  haptic('notify', 'warning');
  toast(t('impUndone'));
  renderHome();
  impPreview();
});

/* ═══════════════ CLOUD SYNC ═══════════════
   Telegram gives every Mini App a per-user key-value store on its own servers,
   synced across that user's devices. No database, no backend, no cost — which
   is why the deck lives here rather than in Postgres.

   Limits: 1024 keys, 4096 characters each. The card list is JSON, split into
   chunks; everything small enough to fit in one value rides in the meta key.
   ══════════════════════════════════════════════ */
const CS_META = 'koko_meta', CS_CHUNK = 'koko_c';
const CS_VALUE_MAX = 3800;        // spec allows 4096; leave room for nothing else
const CS_CHUNK_MAX = 400;         // ~1.5 MB of cards, far past any real deck
const CS_BATCH = 40;              // keys per getItems call
const DEL_MAX = 300, DEL_AGE = 60 * 24 * 3600 * 1000;

const cloud = () => (tg && tg.CloudStorage && atLeast('6.9')) ? tg.CloudStorage : null;
const canSync = () => !!cloud();

let syncing = false, syncTimer = 0, lastSyncAt = 0, syncState = 'idle';

const csGet = k => new Promise((res, rej) => {
  const c = cloud(); if (!c) return rej(new Error('no-cloud'));
  c.getItem(k, (err, v) => err ? rej(new Error(String(err))) : res(v || ''));
});
const csGetMany = keys => new Promise((res, rej) => {
  const c = cloud(); if (!c) return rej(new Error('no-cloud'));
  c.getItems(keys, (err, v) => err ? rej(new Error(String(err))) : res(v || {}));
});
const csSet = (k, v) => new Promise((res, rej) => {
  const c = cloud(); if (!c) return rej(new Error('no-cloud'));
  c.setItem(k, v, err => err ? rej(new Error(String(err))) : res(true));
});
const csDel = keys => new Promise(res => {
  const c = cloud(); if (!c || !keys.length) return res(false);
  try { c.removeItems(keys, () => res(true)); } catch (e) { res(false); }
});

/* csDel above drops its error on the floor, which is right for clearing stale
   chunks — a leftover key costs nothing and the next push overwrites it. It is
   wrong for the reset, where "probably gone" is what made that button appear
   broken, so this one reports failure. */
const csDelStrict = keys => new Promise((res, rej) => {
  const c = cloud(); if (!c) return rej(new Error('no-cloud'));
  if (!keys.length) return res(true);
  try { c.removeItems(keys, err => err ? rej(new Error(String(err))) : res(true)); }
  catch (e) { rej(e); }
});

/* Deleting everything has to mean the cloud too. Clearing localStorage alone
   accomplished nothing that survived the reload: the app came back with an
   empty deck, sync found a cloud revision newer than its own, took the
   one-sided branch and pulled every word back. Multiple times, as reported.

   The cloud goes first, and its removal is checked. If it cannot be cleared the
   device is left alone: wiping local against a cloud copy that is still there
   just stages the same disappointment again a few seconds later. */
async function wipeCloud(stamp) {
  if (!canSync()) return;                 // no cloud to contradict us

  /* The higher of what the cloud claims and what we remember writing. They
     disagree when a push died half way, and the leftovers are exactly what
     would be read back as a deck. */
  let n = Number(db.cloudChunks) || 0;
  let cloudRev = 0;
  try {
    const raw = await csGet(CS_META);
    if (raw) {
      const m = JSON.parse(raw);
      const claimed = (m && Number(m.n)) || 0;
      if (claimed > n) n = claimed;
      cloudRev = (m && Number(m.rev)) || 0;
    }
  } catch (e) {/* unreadable meta still leaves the count we remember */}
  n = Math.max(0, Math.min(CS_CHUNK_MAX, Math.floor(n) || 0));

  const keys = [];
  for (let i = 0; i < n; i++) keys.push(CS_CHUNK + i);
  for (let i = 0; i < keys.length; i += CS_BATCH) {
    await csDelStrict(keys.slice(i, i + CS_BATCH));
  }

  /* The meta key is rewritten, not removed. Removing it made the deletion
     invisible: another device found nothing in the cloud, read that as "never
     used, upload what we have", and pushed its own copy straight back — so
     wiping the desktop left the phone untouched and then restored everything.
     Absence cannot carry an instruction. This says the deck is empty, and when
     it was emptied, which is a thing the other devices can act on. */
  await csSet(CS_META, JSON.stringify({
    v: 1, rev: Math.max(db.rev || 0, cloudRev) + 1, n: 0,
    at: stamp, wipedAt: stamp, s: {}, del: [],
  }));

  // this button's entire history is looking like it worked when it had not
  const back = await csGet(CS_META);
  let m = null;
  try { m = back ? JSON.parse(back) : null; } catch (e) {/* unreadable */}
  if (!m || Number(m.wipedAt) !== stamp) throw new Error('tombstone-missing');
}

function tombstone(korean) {
  const k = normKo(korean);
  if (!k) return;
  db.del = (db.del || []).filter(x => x && x[0] !== k);
  db.del.push([k, Date.now()]);
  pruneTombstones();
}
function pruneTombstones() {
  const cut = Date.now() - DEL_AGE;
  db.del = (db.del || []).filter(x => x && x[1] > cut).slice(-DEL_MAX);
}

const SETTING_KEYS = ['theme', 'lang', 'streak', 'lastDay', 'pomCount',
                      'focusMin', 'restMin', 'name', 'emoji', 'nextSeq', 'sfx'];
const settingsOf = d => {
  const o = {};
  SETTING_KEYS.forEach(k => { o[k] = d[k]; });
  return o;
};

/* the same shaping the restore path uses: cloud data is ours, but a half-written
   chunk is still a possibility */
function shapeCard(src, i, now) {
  const c = Object.assign({}, CARD_SHAPE, plain(src));
  c.korean = clampStr(c.korean, 120).trim();
  c.translation = clampStr(c.translation, 200);
  c.romanization = clampStr(c.romanization, 120);
  c.harmonization = clampStr(c.harmonization, 120);
  c.scene = clampStr(c.scene, 400);
  c.stage = clampInt(c.stage, 0, 3, 0);
  c.reps = clampInt(c.reps, 0, 1e6, 0);
  c.mark = clampInt(c.mark, 0, 2, 0);
  c.failStreak = clampInt(c.failStreak, 0, 999, 0);
  c.ease = Math.min(5, Math.max(1.3, Number(c.ease) || 2.5));
  c.seq = clampInt(c.seq, 0, 1e9, 0);
  c.due = clampInt(c.due, 0, 4e15, now) || now;
  c.createdAt = clampInt(c.createdAt, 0, 4e15, now - i) || (now - i);
  c.id = clampStr(c.id, 64) || newId(now + i);
  return c;
}
const shapeAll = list => {
  const now = Date.now();
  return (Array.isArray(list) ? list : [])
    .filter(x => x && typeof x === 'object' && String(x.korean || '').trim())
    .slice(0, IMP_MAX_ROWS)
    .map((x, i) => shapeCard(x, i, now));
};

/* Two devices that both changed since they last agreed. Union by the word
   itself, because ids are minted per device; the copy with more review history
   wins, and a delete beats a copy that has not been touched since. */
function mergeDecks(localCards, cloudCards, dels) {
  const del = new Map();
  dels.forEach(list => (list || []).forEach(x => {
    if (x) del.set(x[0], Math.max(del.get(x[0]) || 0, x[1] || 0));
  }));

  const by = new Map();
  const touched = c => Math.max(c.lastAt || 0, c.createdAt || 0);
  const take = c => {
    const k = normKo(c.korean);
    const prev = by.get(k);
    if (!prev) { by.set(k, c); return; }
    if ((c.reps || 0) > (prev.reps || 0) ||
        ((c.reps || 0) === (prev.reps || 0) && touched(c) > touched(prev))) by.set(k, c);
  };
  localCards.forEach(take);
  cloudCards.forEach(take);

  const out = [];
  by.forEach((c, k) => {
    const t = del.get(k);
    if (t && t > touched(c)) return;     // deleted after this copy was last touched
    out.push(c);
  });
  out.sort((x, y) => (y.createdAt || 0) - (x.createdAt || 0));
  return out;
}

/* Each device hands out numbers on its own, so a merge can bring two different
   words both calling themselves #3. The older one keeps the number; the other
   gets the next free one, and no number is ever used twice. */
function renumber(cards, startAt) {
  let next = Math.max(1, startAt | 0);
  cards.forEach(c => { next = Math.max(next, (c.seq || 0) + 1); });

  const used = new Set();
  cards.slice()
    .sort((x, y) => (x.createdAt || 0) - (y.createdAt || 0))
    .forEach(c => {
      if (c.seq > 0 && !used.has(c.seq)) { used.add(c.seq); return; }
      while (used.has(next)) next++;
      c.seq = next; used.add(next); next++;
    });
  return next;
}

async function readChunks(n) {
  const parts = [];
  for (let i = 0; i < n; i += CS_BATCH) {
    const keys = [];
    for (let j = i; j < Math.min(n, i + CS_BATCH); j++) keys.push(CS_CHUNK + j);
    const got = await csGetMany(keys);
    keys.forEach(k => parts.push(got[k] || ''));
  }
  try { return JSON.parse(parts.join('') || '[]'); } catch (e) { return null; }
}

async function pushAll() {
  /* The revision is read with the snapshot it describes, not after the upload.
     Reading it at the end counted a word added mid-flight as already sent:
     syncedRev caught up to a rev whose card had never been in the payload,
     localChanged went false, and it was never pushed. It survived locally
     until the cloud next changed anywhere else, at which point the one-sided
     branch replaced the deck wholesale and it was gone. Read here instead, a
     word arriving mid-upload simply leaves rev ahead of syncedRev, and the
     next sync carries it. */
  const rev = db.rev || 0;
  const json = JSON.stringify(db.cards);
  const chunks = [];
  for (let i = 0; i < json.length; i += CS_VALUE_MAX) chunks.push(json.slice(i, i + CS_VALUE_MAX));
  if (chunks.length > CS_CHUNK_MAX) throw new Error('too-big');

  for (let i = 0; i < chunks.length; i++) await csSet(CS_CHUNK + i, chunks[i]);

  const stale = [];
  for (let i = chunks.length; i < (db.cloudChunks || 0); i++) stale.push(CS_CHUNK + i);
  if (stale.length) await csDel(stale);

  pruneTombstones();
  await csSet(CS_META, JSON.stringify({
    v: 1, rev: rev, n: chunks.length, at: Date.now(),
    /* carried forward, not dropped: a device that was offline through the wipe
       still has to hear about it, and it would otherwise be erased by the first
       ordinary push after one */
    wipedAt: db.lastWipeAt || 0,
    s: settingsOf(db), del: db.del || [],
  }));
  db.cloudChunks = chunks.length;
  db.syncedRev = rev;
}

function adoptSettings(s) {
  if (!s) return;
  const before = { theme: db.theme, lang: db.lang };
  if (s.theme === 'dark' || s.theme === 'light') db.theme = s.theme;
  if (I.T[s.lang]) db.lang = s.lang;
  db.name = clampStr(s.name, 24) || db.name;
  db.emoji = EMOJIS.indexOf(s.emoji) >= 0 ? s.emoji : db.emoji;
  db.streak = Math.max(clampInt(db.streak, 0, 1e6, 0), clampInt(s.streak, 0, 1e6, 0));
  db.pomCount = Math.max(clampInt(db.pomCount, 0, 1e7, 0), clampInt(s.pomCount, 0, 1e7, 0));
  db.lastDay = (s.lastDay && String(s.lastDay).length <= 10) ? s.lastDay : db.lastDay;
  db.focusMin = clampInt(s.focusMin, 1, 180, db.focusMin);
  db.restMin = clampInt(s.restMin, 1, 120, db.restMin);
  // only adopt a decision the other device actually recorded
  if (typeof s.sfx === 'boolean') db.sfx = s.sfx;
  if (db.theme !== before.theme && db.theme) applyTheme(db.theme);
  if (db.lang !== before.lang && db.lang) applyLang(db.lang);
}

function afterSync() {
  userName = db.name || userName;
  $('greet').textContent = userName ? t('greet') + ', ' + userName : t('greet');
  if (current === 'home') renderHome();
  else if (current === 'deck') { deckShown = DECK_PAGE; renderDeck(); }
  else if (current === 'settings') renderSettings();
  else if (current === 'board') renderBoard();
}

function setSyncState(s) {
  syncState = s;
  const el = $('sync-state');
  if (!el) return;
  el.classList.toggle('on', s === 'ok');
  el.classList.toggle('bad', s === 'error' || s === 'off');
  el.textContent = s === 'ok' ? t('syncOk')
    : s === 'busy' ? t('syncBusy')
    : s === 'error' ? t('syncFail')
    : t('syncOff');
}

async function syncNow() {
  if (syncing || !canSync()) { if (!canSync()) setSyncState('off'); return; }
  syncing = true;
  setSyncState('busy');
  try {
    const raw = await csGet(CS_META);
    let meta = null;
    if (raw) { try { meta = plain(JSON.parse(raw)); } catch (e) { meta = null; } }

    const cloudRev = meta ? (meta.rev || 0) : -1;

    /* A delete-everything from somewhere else. Asked before the revision logic
       and independently of it: whoever pressed that button meant all of it,
       everywhere, and a device holding unsynced edits does not get to overrule
       them by merging its copy back in.

       It resets rather than returns — twice over. `syncing` is cleared past the
       catch, so an early return would wedge sync for good; and the wipe is not
       an alternative to syncing but a thing that happens before it. Left level
       with the cloud, a device that was away for both the wipe and the words
       added after it would land on empty and stay there, agreeing with a
       revision it never read. Set behind instead, so the pull below still runs
       and it ends up holding whatever the cloud holds now. */
    const wipedAt = meta ? Number(meta.wipedAt) || 0 : 0;
    if (wipedAt > (db.lastWipeAt || 0)) {
      clearSave();
      savePending = false;
      db = Object.assign({}, DEFAULTS, {
        // the words go; how this device looks and sounds is its own business
        theme: db.theme, lang: db.lang, kbNative: db.kbNative, sfx: db.sfx,
        lastWipeAt: wipedAt,
        rev: 0, syncedRev: 0, cloudChunks: 0,
      });
      afterSync();
    }

    const localRev = db.rev || 0, agreed = db.syncedRev || 0;
    const localChanged = localRev > agreed;
    const cloudChanged = cloudRev > agreed;

    if (!meta) {
      await pushAll();
    } else if (cloudChanged) {
      const cards = await readChunks(meta.n || 0);
      /* Asked again after the download, not reused from before it. Reading the
         whole deck out of the cloud takes real time, and a word added during it
         turns a one-sided update into a two-sided one. Deciding beforehand meant
         `db.cards = shapeAll(cards)` overwrote that word, and `db.rev = cloudRev`
         threw away the very increment that would have revealed the loss. */
      const twoSided = (db.rev || 0) > agreed;
      if (cards) {
        if (twoSided) {
          db.cards = mergeDecks(db.cards, shapeAll(cards), [db.del, meta.del]);
          db.del = mergeTombstones(db.del, meta.del);
        } else {
          db.cards = shapeAll(cards);
          db.del = Array.isArray(meta.del) ? meta.del : [];
        }
        adoptSettings(meta.s);
        db.nextSeq = renumber(db.cards, Math.max(db.nextSeq || 1, (meta.s && meta.s.nextSeq) || 1));
        if (twoSided) {
          db.rev = Math.max(db.rev || 0, cloudRev) + 1;
        } else {
          db.rev = cloudRev; db.syncedRev = cloudRev; db.cloudChunks = meta.n || 0;
        }
        afterSync();
      }
      // a failed read still leaves local work to send, exactly as before
      if (twoSided) await pushAll();
    } else if (localChanged) {
      await pushAll();
    }

    lastSyncAt = Date.now();
    setSyncState('ok');
    try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) {}
  } catch (e) {
    setSyncState(String(e && e.message) === 'no-cloud' ? 'off' : 'error');
  }
  syncing = false;
}

function mergeTombstones(a, b) {
  const m = new Map();
  [a || [], b || []].forEach(list => list.forEach(x => {
    if (x) m.set(x[0], Math.max(m.get(x[0]) || 0, x[1] || 0));
  }));
  const cut = Date.now() - DEL_AGE;
  return Array.from(m.entries()).filter(x => x[1] > cut).slice(-DEL_MAX);
}

/* pushes are batched: a review session should not be a hundred round trips */
function scheduleSync() {
  if (!canSync() || syncTimer) return;
  syncTimer = setTimeout(() => { syncTimer = 0; syncNow(); }, 3500);
}
function syncSoon() {
  if (syncTimer) { clearTimeout(syncTimer); syncTimer = 0; }
  syncNow();
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { flushSave(); syncSoon(); }
  else if (Date.now() - lastSyncAt > 15000) syncNow();
});

/* ───────────── language ───────────── */
function applyLang(code) {
  lang = I.T[code] ? code : 'uz';
  db.lang = lang; saveNow();
  const d = I.T[lang];

  document.documentElement.lang = d.htmlLang;
  document.querySelectorAll('[data-i18n]').forEach(el => {
    const v = d[el.dataset.i18n]; if (v != null) el.textContent = v;
  });
  // these keys carry <b>/<i> emphasis; the strings are ours, not user input
  document.querySelectorAll('[data-i18n-html]').forEach(el => {
    const v = d[el.dataset.i18nHtml]; if (v != null) el.innerHTML = v;
  });
  document.querySelectorAll('[data-i18n-ph]').forEach(el => {
    const v = d[el.dataset.i18nPh]; if (v != null) el.placeholder = v;
  });
  document.querySelectorAll('[data-i18n-aria]').forEach(el => {
    const v = d[el.dataset.i18nAria]; if (v != null) el.setAttribute('aria-label', v);
  });
  // example placeholders — the sound-alike only makes sense in the user's own language
  const ex = I.EXAMPLE[lang] || I.EXAMPLE.uz;
  document.querySelectorAll('[data-ex]').forEach(el => {
    el.placeholder = ex[el.dataset.ex] || '';
  });

  $('greet').textContent = userName ? d.greet + ', ' + userName : d.greet;
  $('add-title').textContent = editingId ? d.addEdit : d.addNew;
  $('lang-now').textContent = I.NAMES[lang];
  buildLangList();
  pomRender();
  paintKbMode();          // its label is a sentence, not a static string
  renderHome();
  if (current === 'deck') renderDeck();
  if (current === 'board') renderBoard();
  if (current === 'settings') renderSettings();
  if (current === 'import') impEnter();
}

function buildLangList() {
  $('lang-list').innerHTML = I.LIST.map(c => `
    <button type="button" class="lang-opt${c === lang ? ' on' : ''}" data-lang="${c}"
            role="button" aria-pressed="${c === lang}">
      <span class="lang-name" lang="${c}">${esc(I.NAMES[c])}</span>
      <span class="lang-code2">${esc(I.CODES[c])}</span>
      <svg viewBox="0 0 24 24" class="ico tick" aria-hidden="true"><path d="m5 13 4 4L19 7"/></svg>
    </button>`).join('');
}

function openSheet(id) {
  const s = $(id);
  s.hidden = false;
  requestAnimationFrame(() => s.classList.add('open'));
  if (id === 'pom-sheet') pomRender();
  if (id === 'streak-sheet') renderStreakSheet();
  /* The bar inside animates its widths from 0, the same as the home one, so the
     numbers have to be written after the sheet is on its way up or the growth is
     spent behind a closed sheet */
  if (id === 'mastery-sheet') requestAnimationFrame(renderMasterySheet);
  haptic('select');
}
function closeSheet(id) {
  const s = $(id);
  if (s.hidden) return;
  s.classList.remove('open');
  setTimeout(() => { s.hidden = true; }, reduceMotion ? 0 : 280);
}

$('btn-streak').addEventListener('click', () => openSheet('streak-sheet'));
$('streak-scrim').addEventListener('click', () => closeSheet('streak-sheet'));
$('sk-ok').addEventListener('click', () => closeSheet('streak-sheet'));

$('btn-mastery').addEventListener('click', () => openSheet('mastery-sheet'));
$('ms-scrim').addEventListener('click', () => closeSheet('mastery-sheet'));
$('ms-ok').addEventListener('click', () => closeSheet('mastery-sheet'));

$('btn-lang').addEventListener('click', () => openSheet('lang-sheet'));
$('lang-scrim').addEventListener('click', () => closeSheet('lang-sheet'));
$('lang-list').addEventListener('click', e => {
  const b = e.target.closest('[data-lang]');
  if (!b) return;
  haptic('notify', 'success');
  applyLang(b.dataset.lang);
  closeSheet('lang-sheet');
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  /* Escape closes the panel — except while the break is running, where closing
     it is exactly the hole this was built to fill. Skip the break is right
     there, and it is a decision rather than a keystroke. */
  if (!$('pom-over').hidden) {
    if (pomOverMode !== 'rest') hidePomOver();
    return;
  }
  closeSheet('lang-sheet');
  closeSheet('pom-sheet');
  closeSheet('streak-sheet');
  closeSheet('mastery-sheet');
});

/* ───────────── theme ───────────── */
/* The splash paints one orange field over everything, and the host's chrome
   has to agree with it while it is up — a white header above an orange screen
   is the seam the field was meant to avoid. So the theme's real colour is held
   back until the splash clears, which is the one moment applyTheme is called
   again for no other reason. */
const SPLASH_BG = '#F97316';
let splashUp = !!document.getElementById('splash');

function applyTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  const bg = splashUp ? SPLASH_BG : (t === 'dark' ? '#000000' : '#FFFFFF');
  document.querySelector('meta[name=theme-color]').setAttribute('content', bg);
  if (tg && atLeast('6.1')) {
    try { tg.setHeaderColor(bg); tg.setBackgroundColor(bg); } catch (e) {}
  }
}
/* theme now lives in Settings as a segmented control */

/* ───────────── boot ───────────── */
load();

/* language: saved choice → Telegram account language → browser → Uzbek */
const tgUser = tg && tg.initDataUnsafe ? tg.initDataUnsafe.user : null;
if (tgUser && tgUser.first_name) userName = tgUser.first_name;
/* photo_url is optional — Telegram only fills it in some launch contexts, and
   the CDN link can go stale, so nothing depends on it being there */
if (tgUser && tgUser.photo_url) userPhoto = tgUser.photo_url;
lang = db.lang || I.detect(
  (inTelegram && tgUser && tgUser.language_code) || navigator.language || 'uz');
applyLang(lang);

/* Light is the app's own default, not the host's. Following tg.colorScheme
   meant the same new user opened a different app depending on a Telegram
   setting they were not thinking about, and the light theme is the one this
   was designed against. Anyone who wants dark says so in Settings, and that
   choice is what db.theme holds. index.html carries data-theme="light" for
   the same reason — the attribute has to be right before this file runs, or
   the first paint is dark and then snaps. */
applyTheme(db.theme || 'light');

if (tg) {
  try {
    tg.ready();
    tg.expand();
    if (atLeast('7.7') && tg.disableVerticalSwipes) tg.disableVerticalSwipes();
    syncViewport();
    ['viewportChanged', 'safeAreaChanged', 'contentSafeAreaChanged']
      .forEach(ev => { try { tg.onEvent(ev, syncViewport); } catch (e) {} });
    if (tg.BackButton) {
      tg.BackButton.onClick(() => {
        if (current === 'review' || current === 'quiz' || current === 'type') quitSession();
        else if (current === 'done') go('home');
        else if (current === 'import') go('add');
        else if (editingId) { resetForm(); go('deck'); }
        else go('home');
      });
    }
    /* Not to adopt Telegram's scheme — the default is ours now — but because
       switching it resets the header and background colours applyTheme sets,
       and without this the chrome keeps the old theme's colour. */
    tg.onEvent('themeChanged', () => applyTheme(db.theme || 'light'));
  } catch (e) {}
}

if (db.name) userName = db.name;
resetForm();
pomRender();
setSyncState(canSync() ? 'idle' : 'off');
if (canSync()) syncNow();
renderHome();
$('greet').textContent = userName ? t('greet') + ', ' + userName : t('greet');
requestAnimationFrame(() => movePill('home'));

/* ───────────── splash ─────────────
   The animation, including the fade-out, belongs to CSS in index.html — it has
   to, because a splash that needs JS to leave is a splash that traps the app
   whenever JS fails. Nothing here is load-bearing. It waits for the fade the
   stylesheet already scheduled, then takes the finished node out of the tree,
   and lets an impatient tap cut the rest short. */
(function () {
  const sp = $('splash');
  if (!sp) return;
  let gone = false;

  const remove = () => { if (sp.parentNode) sp.parentNode.removeChild(sp); };

  /* Telegram paints the header and the strip under the page itself, and there
     is no way to ask it to animate them. Left alone they hold solid orange
     while the field in between washes to white — the three-band look this
     whole change exists to remove. So they are walked along the same ramp by
     hand. Deliberately coarse: every call is a message to the host, and about
     eight steps is already past the point where the eye reads it as a fade. */
  const CHROME_STEPS = 8;
  function rampChrome(ms) {
    if (!tg || !atLeast('6.1')) return;
    const to = (db.theme || 'light') === 'dark' ? [0, 0, 0] : [255, 255, 255];
    const from = [249, 115, 22];                       // SPLASH_BG
    const t0 = performance.now();
    let sent = -1;
    const step = () => {
      if (gone) return;                                // a tap already settled it
      const p = Math.min(1, (performance.now() - t0) / ms);
      const n = Math.round(p * CHROME_STEPS);
      if (n !== sent) {
        sent = n;
        const hex = '#' + from
          .map((v, i) => Math.round(v + (to[i] - v) * (n / CHROME_STEPS)))
          .map(v => v.toString(16).padStart(2, '0')).join('');
        try { tg.setHeaderColor(hex); tg.setBackgroundColor(hex); } catch (e) {}
      }
      if (p < 1) requestAnimationFrame(step);
    };
    step();
  }

  /* `washed` is the timed path, where the field has already turned into the
     page's own colour and the node is invisible — nothing to do but remove it.
     A tap arrives mid-animation instead, so that one has to run the wash. */
  const drop = washed => {
    if (gone) return;
    gone = true;
    splashUp = false;
    applyTheme(db.theme || 'light');           // settle the chrome on the exact value
    if (washed) { remove(); return; }
    sp.classList.add('done');
    setTimeout(remove, 260);
  };

  sp.addEventListener('animationstart', e => {
    if (e.animationName === 'spWash' || e.animationName === 'spWashDark') {
      rampChrome(reduceMotion ? 200 : 320);    // matches the CSS wash exactly
    }
  });
  sp.addEventListener('animationend', e => { if (e.animationName === 'spGone') drop(true); });
  sp.addEventListener('pointerdown', () => drop(false));
  /* animationend does not fire in a background tab, and a splash left standing
     is the app left unusable — so this runs regardless, well after the CSS
     timeline is spent. */
  setTimeout(() => drop(true), 2600);
})();

})();
