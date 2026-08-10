# KOKO — Koreys so'zlari (TOG mnemonika)

Telegram Mini App for learning Korean vocabulary with the **TOG method**
(Tarjima → Obraz → Garmoniya). Uzbek, English, Russian and Korean interface.
No build step, no dependencies.

```
index.html    markup
styles.css    theme tokens, layout, the flip choreography
app.js        SRS engine, session logic, Telegram bridge
leaderboard.js  initData verification, the two API endpoints
i18n.js       all user-facing strings, in four languages
server.js     the host — dependency-free, strict CSP
```

---

## What makes it different from Anki

Ordinary SRS asks you to rate your own confidence on four buttons. KOKO asks one
question with two answers:

| Button | Effect |
|---|---|
| Eslay olmadim | Card resets, returns in 10 min and again later in the session |
| O'zim esladim | Stage up, interval grows, any `!` mark walks back one step |

Cards move through four stages: **Yangi → Obraz bilan → Mustaqil → Avtomatik**.
Once a card reaches *Mustaqil*, the back face **hides the image by default** — the
mnemonic is scaffolding, and scaffolding is meant to come down. It's one tap away
if you stumble.

There was a third button once, *Obraz orqali* — "I got it, but only through the
image". It carried the scaffold-decay signal directly. It was cut because two
choices is what people were actually making, and the stage still moves without it.

---

## What the card does not show

Three things were taken off the card, each because it answered a question nobody
was asking:

- **The stage tag** (`ON MY OWN`, `WITH IMAGE`) in the top-left. It described the
  card's SRS state to someone who only wanted to read a word.
- **The grade labels.** Two icons remain — a red cross and a green tick, at 34px.
  The words were repeating what the marks already said in every language at once.
  The labels moved to `aria-label`, so a screen reader still gets them.
- **The mnemonic, until it is asked for.** The back opens with the answer and a
  shut *Show the image* bar; seeing both at once costs the retrieval that makes the
  method work. A card with no mnemonic hides the bar entirely rather than offering
  a toggle that reveals nothing.

This replaced the old scaffold-decay behaviour, where the image auto-hid once a card
reached *Mustaqil*. Always shut is simpler and stricter, and it does not depend on
the learner trusting a stage they cannot see.

## Hearing the word

A speaker button under the Korean word on the card front. It uses **Web Speech**, the
engine already inside every browser: no API, no key, no per-word cost, no network, and
the sound starts instantly.

What it needs is a **Korean voice installed on the device**. Phones sold in Korea have
one; elsewhere it often has to be added in system speech settings. Nothing throws when
the language is missing — the engine simply never speaks — so the button dims when no
`ko` voice is listed, and if speech has not started within 900 ms it says why instead
of leaving someone tapping a dead button.

It speaks at `rate 0.9`, a shade slower than conversation, and clears the queue before
every utterance because iOS wedges after a few otherwise. Changing card cuts the audio.

### The bug worth remembering

It fires on **pointerdown, not click**. The button sits inside a `perspective` +
`preserve-3d` stage, and there a press and a release a pixel apart resolve their click
to a common ancestor — the card face — so the button never hears it. A finger that
shifts slightly would have hit exactly that. Pressing also means audio starts on touch
rather than on release. The `click` handler stays for keyboard activation, ignoring
anything within 700 ms of a press.

### When it does not speak

**Settings → Data → Check the voice** asks the device in the user's hand and shows
what it said: platform, whether an engine exists, how many voices, which Korean voice
if any, and which of `start` / `end` / `error` actually fired. Speech support differs
on every WebView, so guessing from a desk is worthless — this makes the answer a
screenshot.

Two fixes came out of the first report of silence:

- `cancel()` called immediately before `speak()` can **swallow the utterance** on
  Chrome. The queue is now cleared only when something is actually in it, which keeps
  the iOS wedge fix without the Chrome side effect.
- The same guard applies when a card changes.

The likely remaining cause is the WebView itself. **Android System WebView has
historically shipped without speech synthesis**, so a Telegram Android client can
report an engine, accept the word, and stay silent. That is exactly the case the
check names.

### If coverage is not good enough

Server-side TTS with caching is the upgrade, and it is cheaper than it sounds: Korean
words average ~3 characters and each unique word is synthesised once, so 10,000 words
is about **$0.12** on Google Cloud Standard voices, or **$0.48** on Neural2. The cost
is the plumbing — an API key, an audio cache, storage — not the bill.

## The three steps, on the home screen

```
 1  Cards            🂠  →      orange    #F97316
 2  Quiz             ?  →      deeper    #DD5A11
 3  Writing          가  →      deepest   #B8420C
```

One word each on a plain card. The step number says which rung, the object on
the right says what the step actually is, and all the colour on the row lives
in three places: that object, the sweep that crosses it, and the badge.

**The rows are cards, not fills.** They were solid orange blocks first. Moving
the colour onto the moving part leaves the row quiet and puts the one warm
thing where the eye already goes, and it hands the page back to the type. The
ladder survives the move — the same hue at three depths — but the rungs stop
well short of brown now, because a 24px object has to read as *orange*, not as
*dark*, and the deep values that existed to carry white text on a fill no
longer have a job.

**The objects are objects, not pictures of objects.** Each is built from plain
elements in a `preserve-3d` box under real `perspective`, so the depth between
the layers is depth the browser computes rather than shading somebody drew.
Each is solid in its own rung of the orange, and any detail on it — the `?`,
the tick, the strokes — is the card's own colour showing through rather than a
third one introduced.

| | What it does |
|---|---|
| 1 | three cards stacked in depth, turning on the spot |
| 2 | a tile with `?` on one face and a tick on the other, flipping |
| 3 | **가**, written — ㄱ, then ㅏ's stem, then its bar |

The third one is the point of the set. It does not display a letter, it *writes*
one, in the order a hand puts the strokes down. Every path carries
`pathLength="100"`, so one dash length fits all three strokes however long each
really is and each can be timed by percentage instead of by being measured. They
land in sequence, hold long enough to be read as a syllable, then lift together
and the page starts again.

All three share one **3.2s** beat and a 120ms stagger, so the row reads as a
single pulse travelling down it rather than three loops fighting each other.

Under `prefers-reduced-motion` everything holds still — and the writing icon is
forced to `stroke-dashoffset:0`, because an undrawn path is an invisible one and
stopping the animation would otherwise leave step three showing a blank tile.

**The sheen runs on all three**, and fades as the ground darkens: a white wash
lifts a dark surface far harder than a light one, so at a flat `.17` the sweep on
step three reads about twice as strong as on step one. At `.17 / .13 / .09` all
three land within 1 L\* of each other.

**One hue at three depths, not three colours.** Three unrelated hues would say
"three unrelated places". The same hue getting darker says "the same thing,
harder", and it adds no new colour to an app whose rule is that every colour
means exactly one thing — orange is the primary action, gold is the streak,
green/red are right and wrong inside a session.

**The sweep is balanced per rung, and the balancing reverses between themes.**
This is the one non-obvious thing in the row. On paper the wash *darkens* a
near-white card, so a deeper rung shows more and needs less alpha: 12 / 9 / 7%.
On black it *lifts* a near-black card instead, so the brightest rung is now the
strongest and the ramp turns over: 8 / 9 / 11%. Left running one way, the dark
theme measured 8.1 / 4.9 / 2.8 L\* — step one nearly three times step three.
Both sets land inside 0.8 L\* now.

### Why orange and not the lime it started as

The ladder was built in green first, off the existing `--brand` lime. Orange
turned out to be the better ground for it on two counts, and to cost one thing:

- **Contrast, at every rung.** Lime measured 2.19:1 against white type; this
  orange measures 2.80:1, and the deeper two improved with it.
- **It gives green back its one job.** With a green brand, the app's action
  colour and the *you got that right* colour were the same family. They are not
  the same idea, and now they no longer look like it — the verdict colours
  inside a session read unambiguously.
- **The cost is the gold.** `--gold` — the streak flame and the leaderboard
  card — was the single warm note against a cool app, and it is now warm on
  warm (brand vs gold: 1.55:1 light, 1.31:1 dark). Still tellable apart, since
  the gold is yellower, but it no longer pops. That was a deliberate trade.

Reverting is six token values in the two theme blocks; nothing else in the app
names a colour directly.

**A step you cannot take yet goes grey, not faint.** A washed-out green reads as
a rendering fault; an unfilled row reads as *not yet*. In place of the count it
shows the one short thing in the way — `Done`, `No words`, `3+ words`,
`Cards first` — never a sentence.

## Step two — the quiz

The card asks you to grade yourself, and a learner who has just read the answer is
a generous judge. The home screen offers a second, numbered action underneath it:
a multiple-choice question with a wrong answer in it, so the app does the judging.

```
학교
hakkyo
What does this mean?
  1  odam     2  maktab  ✓   3  gul
```

**Both directions.** Questions alternate strictly between Korean → meaning and
meaning → Korean. A fair coin produces runs of four and five identical questions,
and a run of five reads as the mixing being broken rather than as randomness.

**The wrong answers come from your own deck.** That is what makes the question
worth asking — every option is a word you are actually learning, so telling them
apart is the thing being trained. They are deduplicated by text, so a deck with two
words for *water* never offers *water* twice and never offers the right answer as
one of the wrong ones.

**It grades the same SRS.** A right answer is `direct`, a wrong one is `fail` —
identical to swiping the card. A miss therefore resets the interval, costs 0.2
ease, counts toward the `!` marks, and comes back inside the same session. Recognising
from three options is easier than free recall, so mastery does move faster here than
it does through the cards; that is a deliberate choice, not an oversight.

**What it asks about.** Unlike the review it is not gated on anything being due —
testing yourself on a word you met yesterday is the point. Due cards come first,
then the rest of the deck in a different order every session, then words never seen
at all, which belong to step one. Capped at `SESSION_MAX` like everything else.

**On a miss** the whole word is spelled out — Hangul, pronunciation, meaning — and
the question holds for 1.9s instead of 0.76s, because the miss is where the learning
is. The speaker button only appears in the Korean → meaning direction; hearing the
word when the word is the answer would give it away.

Needs three words in the deck before it can build a question. Below that the action
is disabled and says so.

## Step three — typing it out

Recognising a word among three options and producing it from nothing are
different skills, and only the second is what writing Korean asks of you. Step
three shows the meaning and nothing else. You type the Hangul.

```
      school
  WRITE IT IN KOREAN
  ┌──────────────────┐
  │       학교        │
  └──────────────────┘
  ㅂ ㅈ ㄷ ㄱ ㅅ ㅛ ㅕ ㅑ ㅐ ㅔ
   ㅁ ㄴ ㅇ ㄹ ㅎ ㅗ ㅓ ㅏ ㅣ
  ⇧ ㅋ ㅌ ㅊ ㅍ ㅠ ㅜ ㅡ ⌫
```

**The keyboard is ours, by default.** Telling an Uzbek learner to install a
Korean IME before they can use a third of the app is a wall at the exact moment
they are ready for the hardest step. The layout is the standard 2-set (두벌식)
arrangement, so the muscle memory it builds is the one a real Korean keyboard
will want later. A physical keyboard types the same mapping (`g k r` → 학).

**Anyone who already has a Korean keyboard can use it.** A globe chip above the
keys switches to a plain input and the phone's own IME — the same convention
real keyboards use for the same job. The switch is a stored preference, not a
session toggle, and a half-typed word crosses over intact in both directions:
going back to the app keyboard hands the composer the text it already has, so
typing simply continues from there. Their IME has already done the composing,
so in that mode the field takes whatever it is given.

That mode has one hazard worth naming. A soft keyboard does not shrink the
page, it covers it, and the height Telegram reports is deliberately the
*stable* one — the height with no keyboard open. Left alone, the Check button
sits behind the keys. `--kb-inset` is measured off `visualViewport` and given
back, so the buttons come to rest above the keyboard; `Enter`/Done grades the
answer regardless, which is the guarantee that does not depend on any of that
arithmetic being right on a given phone.

**Composing is the hard part.** A Korean keyboard does not send letters, it
sends *parts*, and folding them into syllables is not mechanical:

| Typed | Gives | Why |
|---|---|---|
| `ㅎ ㅏ ㄱ` | 학 | initial, medial, final |
| `ㅎ ㅏ ㄱ ㅛ` | 하교 | the ㄱ jumps — a vowel needs an initial |
| `ㅎ ㅏ ㄱ ㄱ ㅛ` | 학교 | how 학교 is really typed |
| `ㄱ ㅗ ㅏ` | 과 | ㅗ + ㅏ fuse into ㅘ |
| `ㄷ ㅏ ㄹ ㄱ` | 닭 | ㄹ + ㄱ fuse into the final ㄺ |
| `ㄷ ㅏ ㄹ ㄱ ㅣ` | 달기 | only half of a compound final jumps |
| `학` ⌫ | 하 | backspace decomposes, it does not delete |

Syllable = `0xAC00 + (initial × 21 + medial) × 28 + final`. The composer lives in
`hgPush()` / `hgBack()` and is covered by 25 sequence tests.

**Marking is exact**, once spacing is dropped and the text is NFC-normalised —
so a syllable typed as loose jamo still counts, and `학 교` counts. One wrong
character is a miss: in Korean a changed letter is a different word.

**A miss underlines the characters that went wrong.** "Not 학교" teaches
nothing; `문 물 mul` — their attempt struck through, the truth with 물 underlined
— teaches the word. The question holds for 2.6s so it can be read.

**It asks only about words already met**, because a word you have never seen
cannot be spelled from memory. *I don't know* reveals the answer and counts as
a miss, so nobody is ever stuck.

## The three boxes

The course's shoebox system, as a view rather than a second state machine:

| Box | Contains |
|---|---|
| **Yodlash kerak** | stage 0–1 — still being learned |
| **Yodlab bo'ldim** | stage 2–3 — recalled without the image |
| **Muammoli so'zlar** | anything carrying a `!!` |

They're tabs on the deck screen, computed from state you already have. A card is
never "moved" between boxes by hand — it lands where its own history puts it.

## Word numbers and difficulty marks

Every word gets a **lifetime number** the moment it's created — `#1`, `#2`, `#3` —
shown top-right on the card and in the deck list. It never renumbers when you delete
something, so `#340` genuinely means the 340th word you ever added.

Bottom-right carries the difficulty mark, exactly as in the course photo:

- **`!`** after `FAIL_WARN` (3) consecutive misses
- **`!!`** after `FAIL_HARD` (4) — and the card drops into the problem box

Marked words are sorted to the **front of the review queue**, so the words fighting
you come up first rather than hiding at the back.

The mark is earned by failing and cleared by succeeding: any unaided recall walks it
back one step (`!!` → `!` → none), and a single non-fail resets the consecutive
counter. Both thresholds are one-line constants at the top of `app.js` if 4 in a row
turns out to be too rare in practice.

## The add form folds

Korean word, pronunciation and translation are always visible. The **Mnemonika**
block underneath — sound-alike word, image, and the tips — collapses to a single bar
when you tap its header.

It is **folded on every arrival at the form**, not just the first. It is optional and
it is tall, and a beginner meeting five fields at once freezes. Opening it once is a
decision about one word, not a new default.

Three details that matter:

- Collapsed is **purely visual** — the inputs stay in the form and still save, so
  folding the block can never lose what someone already typed.
- A folded block holding text shows a **dot** next to the title, so nothing hides
  silently.
- Editing a word that already has a mnemonic **opens the block** — you can't edit
  what you can't see. The decision is made from the field contents inside `go()`,
  after `openEdit()` has filled them.

The panel is folded with `grid-template-rows: 1fr → 0fr`, which animates to the
content's real height without measuring it in JS. The gap under the header is a
`margin-top` on the first child rather than padding on the collapsing box: a
border-box can't shrink below its own padding, and 16px of it would survive the fold.
`inert` goes on the body so tab focus can't land inside a closed panel.

## Importing a ready list

**Add → Import a list** (also in Settings → Data). Paste a list or pick a file; every
line becomes a card, numbered in file order.

### What it accepts

Comma, semicolon, tab, pipe, `=`, ` - `, ` : ` and runs of spaces — the separator is
sniffed, not configured. Each candidate is scored by *coverage* (how many lines split
into two or more fields) × *consistency* (how many lines agree on the field count),
and the best one above 0.55 wins. Comma, semicolon and tab are scored **quote-aware**,
because `사랑,"love, affection"` would otherwise look like three columns, score badly,
and lose to a worse guess. That exact bug shipped for about ten minutes.

If nothing scores, the last resort is a **Hangul-boundary split**: find the Hangul run
in the line and treat the rest as the translation. That is what makes `학교 school`
work with no separator at all.

### Which column is which

The Korean column is found by **counting Hangul**, not by position — so
`school, 학교` maps as correctly as `학교, school`. The remaining first filled column
becomes the translation; anything further defaults to **Skip** rather than being
guessed at. Every column carries a dropdown in the preview header, and picking Korean
or Translation swaps it with whichever column held that role.

A first row is treated as a header if it names fields (`Korean`, `단어`, `перевод`,
`tarjima`, …) or if it alone lacks the Hangul the rest of its column has.

### Encoding

Decoded as UTF-8; a replacement character triggers a retry as **EUC-KR**, then
cp1251, then cp1252. Korean Windows Excel still writes EUC-KR, and that file would
otherwise arrive as pure mojibake. The UTF-8 BOM is stripped.

### Before anything is written

The preview shows the row count, the column mapping, five sample rows, and a count of
what will be skipped — duplicates already in your deck, duplicates inside the file
itself, and rows missing a word or a translation. Duplicates are matched on the Korean
word with whitespace and case normalised.

### Committing

Rows are built in chunks of 400 behind a progress bar, then written **once**. If the
write is refused, `commit()` puts the previous bytes back and restores `db` from them —
card count, `nextSeq` and all — and says so. Nothing is half-imported.

**Undo** survives leaving the screen, because you usually notice a bad import from the
deck rather than from the result panel. It removes the batch by its id and hands the
sequence numbers back, but only when nothing has been added on top since.

### Measured limits

localStorage, not the parser, is the ceiling. On desktop Chrome:

| Words | Store | Import | Deck opens |
|---|---|---|---|
| 5,000 | 1.4 MB | 0.9 s | 70 ms |
| 10,000 | 2.7 MB | 0.9 s | 70 ms |
| 17,000 | 4.7 MB | 1.0 s | 74 ms |
| 20,000 | — | refused, rolled back | — |

About **280 bytes per card**, so the wall is near 18,000 words on a 5 MB quota. The
row cap is 20,000 per import. A real backend would lift this; until then the failure
is honest rather than silent.

The deck renders **60 rows at a time** with a Show more button — 17,000 rows of DOM
would not survive a phone. Search runs over the whole deck, not the visible page.

## Sync across devices

Words followed the device, not the person: the same Telegram account on a phone and
a computer held two unrelated decks. **Telegram CloudStorage** fixes it — a per-user
key-value store on Telegram's own servers, synced across that user's devices, with no
database, no backend and no cost. It is why the deck does not live in Postgres.

Off automatically where it is unavailable — an older client, or a browser outside
Telegram — and the app then behaves exactly as it did before, local only. Settings →
Data shows which.

### Shape

1024 keys, 4096 characters each. The card list is JSON split into chunks of 3800
under `koko_c0…`, and `koko_meta` carries the revision, the chunk count, the settings
and the tombstones. Chunks left over from a larger deck are removed, not orphaned.

### Deciding what wins

Every write bumps a local `rev`; `syncedRev` is the revision the cloud last agreed
with. That gives four cases, and only the last one is interesting:

| | Action |
|---|---|
| No cloud copy | push |
| Cloud moved, local did not | pull |
| Local moved, cloud did not | push |
| **Both moved** | merge, then push |

The merge unions by the **word**, not by id — ids are minted per device, so the same
word added on a phone and a laptop has two of them. Where both sides hold a word, the
copy with more reviews wins, then the more recently touched.

**Deletes need tombstones.** A plain union resurrects anything deleted on one device,
because the other still has it. Deleting records the normalised word and a timestamp;
a copy is dropped when a tombstone is newer than the last time it was touched. Kept to
300 entries and 60 days.

**Numbers had to be repaired.** Each device hands out `#N` independently, so a merge
can bring two different words both calling themselves `#3`. The older keeps it; the
other takes the next free number. Tested — it was wrong first time.

### Cost

Pushes are batched behind a 3.5 s timer, so a review session is not a hundred round
trips, and flushed when the app is hidden. A pull runs on open and when the app comes
back to the foreground, at most every 15 s.

## Leaderboard

Off until you configure it. Unconfigured, `/api/*` answers `503` and the screen keeps
its honest empty state — exactly as it behaved before.

### Turning it on

Create a project on **Neon or Supabase's free tier** (500 MB; this needs about
200 bytes per user, so ~2 MB at ten thousand people). Run:

```sql
create table if not exists leaderboard (
  tg_id      bigint primary key,
  name       text not null default '',
  emoji      text not null default '',
  learned    int  not null default 0,
  streak     int  not null default 0,
  total      int  not null default 0,
  updated_at timestamptz not null default now()
);
create index on leaderboard (learned desc);
alter table leaderboard enable row level security;
-- no policies on purpose: only the service_role key reaches this table,
-- and that key never leaves the server
```

Then three Railway variables:

| Variable | Where it comes from |
|---|---|
| `BOT_TOKEN` | BotFather. Needed to verify signatures — without it writes return 503 |
| `SUPABASE_URL` | `https://<project>.supabase.co` |
| `SUPABASE_KEY` | the **service_role** key, server-side only |

Still no npm dependencies: Supabase speaks PostgREST over plain HTTPS and Node has
had `fetch` built in since 18, so the whole driver is two `fetch` calls.

### What the server refuses to believe

Only one thing is trusted from a client: **Telegram's signature.**

`initData` is verified with HMAC-SHA256 — `secret = HMAC("WebAppData", bot_token)`,
then `HMAC(secret, sorted key=value lines)`, compared in constant time. A payload
older than 24 hours is rejected so a captured one cannot be replayed forever.

Everything else in the body is treated as a claim:

- **`tg_id` comes from the signature, never from the body.** Sending someone else's
  id writes your own row. Tested.
- Name capped at 24 characters, emoji at 8, counts clamped to sane ceilings.
- `learned` can never exceed `total` — you cannot know more words than you have.
- 12 writes per minute per Telegram account, on top of the per-IP limit.
- Reads are open and never return `tg_id`.

### What it still cannot do

**A reported score can be false.** The app says "I learned 400 words" and the server
has no way to check. The only real fix is the server owning every review event, which
turns an offline-first app into an online one. The caps and rate limits make forgery
tedious rather than impossible; among a study group that is the right trade.

### Bugs this found

Two the mock PostgREST caught that no amount of reading would have:

- `Object.assign({headers}, init)` let a per-call `Prefer` header **replace the
  credentials**. Every upstream request went out unauthenticated — against real
  Supabase, a 401 on literally everything.
- An unrecognised `/api/` path returned without answering, leaving the socket open
  forever. A free connection leak for anyone who asked twice.

## Keeping the transition smooth

Two things were costing frames during a card change, both found by profiling a
3000-card deck at 4x CPU throttle rather than by looking:

- **`save()` ran inside `applyGrade`.** Serialising the whole deck is about a
  megabyte of work, and it landed in the middle of the animation. It is deferred to
  `requestIdleCallback` now, which is precisely "not during the transition", with an
  800 ms timeout as a backstop and a flush on `visibilitychange` / `pagehide` /
  `blur` / navigation. Deliberate actions — saving a name, picking an emoji, adding
  or deleting a word — still write immediately through `saveNow()`; only in-session
  grading is deferred, because only grading repeats mid-animation.
- **`void el.offsetWidth`**, the classic animation-restart trick, forced a full
  synchronous layout five times per card change: **61 ms** of it. Restarting through
  `getAnimations()` asks for the same thing without the layout.

| | before | after |
|---|---|---|
| Dropped frames, card change | 3 | **0** |
| Worst frame | 89.9 ms | **30 ms** |
| Forced layout | 61 ms | none |

## Long words, narrow screens

A real entry — `그록하다 (그륵하다 / 기록하다)` — pushed the delete button off the
screen. Three separate causes, all of which needed a real deck to find:

- **`.deck-list` is a grid, and an `auto` track sizes to max-content.** One long row
  widened the whole column past the container. `grid-template-columns:minmax(0,1fr)`
  is the fix, and the same exposure existed on the leaderboard, the language list and
  the method list.
- **`word-break: keep-all`** is correct Korean typography but forbids breaking inside
  a run, so an entry written without spaces could not shrink at all. Dropped in
  favour of `overflow-wrap: anywhere`, on the deck row and on the review card.
- The Korean line now clamps to two lines; the translation still ellipsises.

Tested at 320, 390, 520 and 900 px with entries that have no spaces, on both the deck
and the card.

## Pomodoro

Focus / break lengths are configurable in Settings (15/25/50 and 5/10/15).

The timer runs off **wall-clock end times, not a counted-down integer** — background
tabs throttle `setInterval` badly, so anything ticking a counter drifts. The display
recomputes from `endAt`, and a `visibilitychange` handler resyncs the instant you
come back. Leave the app for ten minutes and the timer is still correct.

The chime is generated with Web Audio — no audio files. Ascending C–E–G when focus
ends, a descending two-note when the break does, each built from a sine plus a
quiet second partial so it reads as a bell rather than a beep. Deliberately soft: an
alarm that startles you makes people avoid the timer.

Finishing a focus block raises a celebration overlay with a message that escalates
with your count (first pomodoro → found your rhythm → brain warmed up → earned a
long break → "{n} pomodoros, you're getting fluent"). `AudioContext` is unlocked on
the tap that starts the timer, which is the gesture browsers require.

## Streak

Counts consecutive days with at least one graded card. Ticks on the first grade of a
session, shown as a flame in the header that only lights while the streak is alive.

Worth knowing: this is the strict Duolingo-style version you asked for. It retains
well right up until someone breaks one, and then they tend to quit outright. A
weekly target ("5 of 7 days") is gentler and usually retains better — a small change
in `touchStreak()` if you ever want to try it.

## Leaderboard

Its own tab. Your own row is real — name, words learned (stage ≥ 2), day streak,
total — computed locally. The ranked list below it stays honestly empty until a
server exists, because ranking people against each other is the one thing in this
app that genuinely cannot be done locally.

The whole backend seam is two lines:

```js
boardRows = await (await fetch('/api/board')).json();  // [{name, learned, photo}]
renderBoard();
```

Nothing else changes. On session end you'd `POST {id, name, learned, streak}`.

### Avatars

`avatarHTML(name, photo)` / `paintAvatar(el, name, photo)` render a Telegram profile
photo when one is available and **initials on a tinted tile** when it isn't — the
same pattern Telegram's own Mini Apps use.

- The photo comes from `initDataUnsafe.user.photo_url`, which is **optional**:
  Telegram only fills it in some launch contexts, and the CDN link can go stale.
  Nothing depends on it. A broken image is caught in the capture phase (the `error`
  event doesn't bubble), the `<img>` is removed, and the initials underneath show
  through.
- The tint is a stable hash of the name, so a given person always looks the same.
  Five steps of the accent rather than five hues, to stay inside the two-colour
  palette — swap `.av-t0..4` for real hues if you'd rather match Telegram exactly.
- Costs nothing to store: a URL is ~100 bytes and the image itself lives in the
  browser's HTTP cache, not in `localStorage`. This is the opposite of the
  gallery-photo idea, which would have been megabytes per card.

Other users' photos would have to come from your backend via the Bot API
(`getUserProfilePhotos` → `getFile`); only your own is free from `initData`.

**Privacy note:** most people's Telegram photo is their face. A public leaderboard
showing real faces and names is a different product from one showing initials —
worth making photos opt-in if the board is ever global rather than a study group.

## Languages

Uzbek, English, Russian and Korean, switchable from the pill in the home header.
All strings live in `i18n.js`; nothing user-facing is hardcoded in `app.js`.

Resolution order on load: **saved choice → Telegram account language → browser
language → Uzbek.** The choice persists in `localStorage`.

The interface language is treated as the learner's **native** language, which is a
deliberate design decision rather than a shortcut. A harmonization only works in the
tongue you actually think in, so switching languages also switches:

- the input **placeholders** (the sound-alike example changes with the language),
- the worked **example** in the tips panel,
- the seven **demo cards**, re-harmonized per language.

That last one is the clearest illustration of the method. 학교 *hakkyo* becomes
*xokkey* in Uzbek, *хоккей* in Russian, *hockey* in English; 자동차 *jadongcha*
becomes *olcha* for an Uzbek speaker and *алыча* for a Russian one. Same word, a
different hook in each head.

Existing user cards are **never** rewritten when the language changes — they are the
learner's own work. Only the interface and future demo seeding follow the setting.

Adding a fifth language means adding one block to `T`, one to `SEEDS`, one to
`EXAMPLE`, and the code to `LIST` / `NAMES` / `CODES` / `detect()`. A test asserts
key parity, so a missing string fails loudly rather than silently rendering a key.

**Known gap:** Korean as an interface language is odd for an app that teaches Korean
vocabulary — the demo cards end up Korean→Korean. It is there for Korean speakers
using the app to build decks for others, and it is what a proper target-language
setting would eventually fix.

## Palette

**Monochrome, with colour where it means something.** Everything structural is black
and white. Colour appears in a fixed, tested set of places:

| Where | Colour | Why it earns it |
|---|---|---|
| Primary button, selected segment, running timer, the three home steps | `--brand` orange | the action, and the app's own mark |
| The *mastered* bar segment | `--brand` orange | the goal made visible |
| The lit streak flame, your leaderboard card | `--fire` / `--gold` | standing and streak, which are not correctness |
| Verdicts — grade buttons, quiz answers, the typing field | `--no` red, `--yes` green | wrong and right, the one pairing nobody has to be taught |

Nothing else. A test walks the home screen and the nav and fails if any element
outside that set renders a non-grey colour.

The hue is a fixed **orange** — `#FB8B3D` on dark, `#F97316` on light, with
`--brand-2` and `--brand-3` two rungs below it for steps two and three.

The type on it is **white, by request**, which is the palette's one knowing
compromise: 2.4:1 on dark and 2.8:1 on light, where dark ink on the same fill
would measure around 8:1. The same decision governs `--on-gold`. The three-rung
ramp exists partly to claw some of that back — the deeper two rungs carry white
at 4:1 and better.

It was briefly borrowed from `themeParams.button_color`, the accent each user picked
in Telegram. That reads well in principle and badly in practice: Telegram's default
is blue, so almost nobody saw the brand. Nothing a theme supplies can change the
colour now.

The base underneath is unchanged — two themes that are deliberate mirrors:

- **Dark** — `#000` background, `#FFF` type.
- **Light** — `#FFF` background, `#000` type.

Every token in one block has a twin in the other at the same distance from its
background, so the app is a true inversion rather than "inverted-ish". `--accent`
is simply the text colour now, and primary surfaces take `--on-primary` — black
type on a white button, white type on a black one.

Three places where a literal mirror would have been wrong:

- **The primary button's shadow.** On white, a black button casts a real shadow. On
  black a *white* glow was just fuzz around something already at maximum contrast, so
  `--lift` was `none` there. Now that the button carries a hue it earns a bloom
  instead: a soft, heavily-inset shadow tinted with `--brand`.
- **`--sheen`**, the highlight that tracks your finger across the card, is a light
  wash on black and a dark wash on white, where it reads as shading instead.

The review states used to be red / amber / green. With no hue at all they are a
**progression of contrast** — `--tone-1` through `--tone-3`, running dark grey →
mid grey → white in dark, and light grey → mid grey → black in light. That suits
the method better than three unrelated colours did: a word visibly gains contrast
as you stop needing its image. The same three tones drive the mastery bar, the deck
chips, and the grading buttons, so they all agree.

Nothing is signalled by colour alone — every state also carries a distinct icon and
a text label, which is what makes a zero-hue system workable. Error states use the
accent plus a shake rather than a red that doesn't exist in the palette.

Everything routes through `--accent`, `--accent-soft`, `--tone-1..3`, `--primary-a/b`,
`--on-primary` and `--lift`, so re-theming means editing the two blocks at the top of
`styles.css` and nothing else. Verified: `styles.css` contains no non-grayscale
colour value outside those two blocks.

## Motion

The easing curves in `styles.css` are not hand-picked bezier guesses — they are a
damped harmonic oscillator (`x(t) = 1 − e^(−ζωt)(cos ω_d t + (ζω/ω_d) sin ω_d t)`)
sampled into CSS `linear()` stops. Four springs, tuned to different jobs:

| Token | Duration | Overshoot | Used for |
|---|---|---|---|
| `--sp-flip` | 444ms | +4% | the card flip, tilt release |
| `--sp-snap` | 345ms | +8.7% | press states, stack promotion, nav pill |
| `--sp-soft` | 303ms | none | opacity and layout shifts |
| `--sp-pop`  | 621ms | +20% | success mark, progress bar |

`linear()` needs Chrome 113+ / Safari 17.2+. The cubic-bezier fallbacks are in the
**base** declarations and the springs override inside `@supports` — that order
matters, because an unsupported `linear()` inside a `transition` shorthand
invalidates the whole declaration rather than just the easing.

**The card.** Three nested layers, each owning one transform so they never fight:
`.card-lift` (enter/exit + the translateZ lift), `.card-tilt` (pointer tilt +
press scale), `.card-inner` (the flip rotation). While you hold the card it tracks
your finger 1:1 with no transition, leaning **toward** the touch point up to 9°,
with a specular highlight following underneath. Release springs back on a curve
softer than the press, so it relaxes rather than snapping.

Things that are load-bearing and easy to break:

- **`perspective: 800px`** on the stage, roughly 2.2× the card width. Push it past
  ~1200px and the 3D stops reading on a phone.
- **The translateZ lift is what sells the flip.** Without it the card never changes
  distance from the eye and reads as a flat sprite swap. Don't add a `scale()` on
  top — at this perspective the Z translation already magnifies ~8%.
- **`opacity`, `overflow`, and `filter` collapse `transform-style: preserve-3d`**
  per spec. Keep them off every element in the card chain; the faces are leaves, so
  they can safely have `overflow: hidden`.
- **The rect is cached on `pointerdown`**, not read per move — reading it in the
  move handler forces a layout every frame.
- Pointer events only, with `setPointerCapture`. Touch devices fire both pointer
  and touch events, so binding both double-fires.

Everything collapses under `prefers-reduced-motion`, which is covered by a test.

---

## Run it locally

```bash
cd koko
npm start          # node server.js
```

Open `http://localhost:8000`. It works as a plain website; the Telegram-specific
parts (haptics, back button, theme sync) simply no-op outside Telegram.

The deck starts **empty** — a new user should not open "My words" and find seven
words they never added, numbered ahead of their own #1.

Run it through `server.js` rather than `python -m http.server`, or you are testing
without the CSP and cache headers that production sends.

---

## Deploying to Railway

```
Zidan-Musk-Uzb/KOKO-vocab → Railway → New Project → Deploy from GitHub repo
```

`railway.json` sets the start command, a `/healthz` check, and restart-on-failure.
Nixpacks sees `package.json`, installs **nothing** (there are no dependencies), and
runs `node server.js`. Railway injects `PORT`; the server binds `0.0.0.0`.

Then: **Settings → Networking → Generate Domain**, and give that URL to BotFather.

### Will the Hobby plan hold?

Yes, with room to spare. This is one small Node process serving five files.

| | Measured / expected |
|---|---|
| Resident memory | ~55–70 MB idle |
| CPU | effectively zero — assets are compressed once at boot |
| Payload, first visit | **44 KB brotli**, all four files (185 KB raw) |
| Payload, repeat visit | ~0 — immutable assets, 304 on the HTML |
| Dependencies | none |

Hobby includes $5/month of usage. At ~0.1 GB resident that is roughly $1–2/month of
memory, near-zero CPU, and egress that stays trivial because a returning user
downloads nothing. Ten thousand first-time visits is about 450 MB of transfer.

Railway's own pricing changes; treat those as the shape of the bill, not a quote, and
watch the first week in the dashboard.

Two things that would change the answer: turning on multiple replicas, or adding a
database and a bot service later. Neither is needed now.

### Environment variables

None are required. Two are read if present:

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 8000 | set by Railway |
| `TRUST_PROXY_HOPS` | 1 on Railway, else 0 | how many proxies sit in front |

`TRUST_PROXY_HOPS` auto-detects Railway via `RAILWAY_ENVIRONMENT`. Only override it if
you put another proxy in front — see the rate-limit note in **Security**.

---

## Security

The threat model is narrow because the shape of the app is narrow: **there is no
backend, no database, no user accounts, and no upload endpoint.** Nothing a user
types or opens ever leaves their phone.

### The server

`server.js` has **zero dependencies**. Every npm package is another thing that can be
compromised upstream, and serving five files needs none of them.

- **Path traversal is structurally absent.** Files are read once at boot into an
  explicit route table. There is no filesystem access on the request path, so
  `/../server.js`, `/%2e%2e/package.json` and `/.env` are not defended against — they
  simply do not resolve to anything. Verified against a dozen encodings.
- **GET and HEAD only.** Everything else is `405`. There is nothing to POST to.
- **Slowloris timeouts**: headers must land in 12 s, a whole request in 20 s.
- Over-long URLs `414`. Malformed requests are closed at the socket.
- Graceful `SIGTERM` so a Railway redeploy does not cut live requests.

### Headers

Content-Security-Policy is strict — **no `unsafe-inline`, no `unsafe-eval`,
`default-src 'none'`** — which is why the deck's stagger animation is written through
the CSSOM instead of a `style=""` attribute. Verified with a
`securitypolicyviolation` listener across every screen in the app: zero violations.

`X-Frame-Options` is deliberately **absent**. It has no working allow-list value, and
Telegram Web runs Mini Apps inside an iframe on `web.telegram.org` — sending `DENY`
would break the app for every web user. `frame-ancestors` does the same job with the
precision this needs.

Also sent: `nosniff`, `Referrer-Policy: no-referrer`, a `Permissions-Policy` that
turns off camera/mic/geolocation/etc., and HSTS when the request arrived over TLS.

### "Can someone attack us by uploading a file?"

No — **there is nowhere to upload to.** The import feature reads the file with
`file.arrayBuffer()` in the browser and never transmits it. A hostile file can only
try to attack the person who opened it, so that is where the work went:

- Every value rendered from a file goes through `esc()`, which escapes
  `& < > " '`. Tested with four XSS payloads through the preview, the deck and the
  card: rendered as visible text, zero injected elements, no script execution.
- **Prototype pollution is blocked.** `JSON.parse` turns a literal `"__proto__"` key
  into an *own* property, and `Object.assign` copies it with `[[Set]]`, which fires
  the prototype setter. Everything parsed from disk or from a file goes through
  `plain()` first, which drops `__proto__`, `constructor` and `prototype`.
- **A restored backup is treated as hostile input**: every card re-shaped through
  `CARD_SHAPE`, every string length-capped, every number clamped to a sane range,
  `theme` and `lang` checked against an allow-list, card count capped at 20,000.
- Image URLs pass a scheme allow-list before reaching an `<img src>`.
- Rows are capped at 20,000 and files at 8 MB, so no file can hang the tab.

### "What about DDoS?"

Be clear-eyed here. The app-layer limiter is a **per-IP sliding window (120 requests
per 10 s) plus a process-wide backstop**. That stops one abusive client and keeps the
event loop alive. It does **not** stop a distributed flood — nothing running inside a
single container can.

The rate limiter only trusts `X-Forwarded-For` when a proxy is known to be in front,
and reads the *N*th entry from the right. Trusting the header blindly is the classic
bypass: a client invents a new IP per request and walks straight through. Both modes
are covered by tests — spoofing cannot dodge the limit when no proxy is configured,
and behind a proxy distinct users are not lumped into one bucket.

**For real protection, put Cloudflare in front — free tier is enough.** Add the domain
to Cloudflare, point it at the Railway domain with the proxy on, and floods are
absorbed at the edge while the origin serves cache misses only. That single step does
more than anything possible inside this process.

### If a backend is ever added

The one thing that will matter more than everything above: **verify `initData`
server-side**. HMAC-SHA256 the sorted `key=value` pairs with a key of
`HMAC_SHA256("WebAppData", bot_token)` and compare against the `hash` field. Never
trust `initDataUnsafe` on a server — the name is a warning, not decoration.

---

## Connect it to a bot

### 1. Host over HTTPS

Telegram will not load an HTTP page. Any static host works:

```bash
# Vercel
npx vercel --prod

# or push to GitHub and enable Pages in repo settings
```

### 2. Register the Mini App

In [@BotFather](https://t.me/BotFather):

```
/newbot                    → get your token
/newapp                    → pick the bot, give it a title, icon, and your HTTPS URL
/mybots → Bot Settings → Menu Button → set the same URL
```

The Menu Button is what puts a permanent "Open" button in the chat.

### 3. Minimal bot (Python)

```bash
pip install python-telegram-bot
```

```python
from telegram import Update, InlineKeyboardButton, InlineKeyboardMarkup, WebAppInfo
from telegram.ext import Application, CommandHandler, ContextTypes

URL = "https://your-domain.example"   # your hosted index.html

async def start(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    kb = InlineKeyboardMarkup([[
        InlineKeyboardButton("So'z o'rganish", web_app=WebAppInfo(url=URL))
    ]])
    await update.message.reply_text(
        "Salom! Koreys so'zlarini obrazlar orqali o'rganamiz.", reply_markup=kb
    )

app = Application.builder().token("YOUR_TOKEN").build()
app.add_handler(CommandHandler("start", start))
app.run_polling()
```

---

## Data

Everything lives in `localStorage` under the key `koko.v1`. That means:

- **Per-device.** A user who opens the bot on their phone and then on desktop sees
  two separate decks.
- **Not backed up.** Clearing Telegram's webview data wipes the deck.

Fine for testing with a handful of people. Before a real launch you need a backend
keyed on `Telegram.WebApp.initDataUnsafe.user.id`, with `initData` verified
server-side against your bot token (never trust `initDataUnsafe` on the server).

Replacing `load()` / `save()` in `app.js` with `fetch` calls is the whole migration —
nothing else touches storage.

### The word list

**Settings → Data → My word list (PDF)** builds a printable table — every word
numbered `#1` upward in the order it was added, with pronunciation, translation and
mnemonic — and opens the print dialog, where every platform offers *Save as PDF*.

Generating a PDF in JavaScript was the obvious idea and the wrong one: Hangul needs an
embedded CJK font, which is megabytes of payload for something the print dialog
already does with system fonts. Where a WebView has no print dialog, the same table
downloads as a **self-contained HTML file** that opens and prints anywhere.

### Export

**Settings → Data → Export my words** downloads a two-column CSV — Korean and
translation, nothing else — numbered in word order, named `koko-words-YYYY-MM-DD.csv`.

It carries a **UTF-8 BOM**, because Excel reads a bare UTF-8 CSV as mojibake and a
Korean word list that opens as garbage is worse than no file. Fields are quoted per
RFC 4180, so a translation like `love, affection` survives. The file re-imports
through **Import a list**, so it doubles as a way to move words to another device.

What it deliberately does not contain: progress, stage, streak, settings. Those live
only on the device, and a word list is what people asked to be able to read.

The route is chosen by client, because **`<a download>` is ignored outright by
Telegram's iOS and Android WebViews**: the tap does nothing, `click()` does not throw,
and the old code toasted "downloaded" every time while handing the user nothing.

| Client | Route |
|---|---|
| Browser, Telegram Desktop / Web | `<a download>` |
| Telegram iOS / Android | share sheet → clipboard → anchor as a last gasp |

A share sheet that never opens leaves its promise pending forever, so the share is
raced against 15 seconds and falls through to the clipboard rather than dead-ending
on a button that appears to do nothing.

### Restore

Feed a backup back through **Import a list** — same picker, same paste box. JSON with a
`cards` array is recognised as a backup rather than a word list, and the panel switches
to a count, a date, and a Restore button behind a confirm.

Every card is re-shaped through `CARD_SHAPE` on the way in, so a hand-edited or
truncated file cannot introduce a half-card: missing ids, sequence numbers, and dates
are filled, `nextSeq` is recomputed from the highest `seq` present, and `seeded` is
forced true so the demo deck never lands on top of a restore. The write goes through
the same `commit()` rollback as an import.

---

## Where AI plugs in

The hardest part for a user is inventing the *garmoniya* — an Uzbek word that sounds
like the Korean one. That belongs on the **bot side**, not in the Mini App:

```
user sends 자동차  →  bot asks a model for 3 Uzbek sound-alikes
                   →  bot replies with the options
                   →  user picks one, bot writes the card
```

Keep the app itself offering suggestions only *after* the user has tried. Images you
invent yourself stick; images handed to you do not — that's the whole premise of the
method, and auto-filling the field would quietly destroy it.

---

## Tuning

In `app.js`:

```js
const SESSION_MAX     = 20;   // words per session (matches the Image Finding drill)
const NEW_PER_SESSION = 8;    // new cards introduced per session
const QUIZ_OPTS       = 3;    // answers per quiz question — one right, two wrong
```

Interval maths lives in `applyGrade()` — a simplified SM-2 with an extra stage axis.
Both steps go through it, so there is one scheduler and not two.

## Keyboard (desktop testing)

Cards: `Space` flip · `1` failed · `2` direct
Quiz: `1` `2` `3` pick that answer — the same numbers printed on the buttons
Typing: the 2-set mapping (`g k r` → 학) · `Backspace` decompose · `Enter` check
