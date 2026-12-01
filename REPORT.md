# job-1295 — GAW Awesomizer 1.1.9: hoverzoom dismiss + leak (branch zcode/gaw-awesomizer-119-hover-leak)

Worker: ZCode session `sess_1f21e98a-131c-4e3b-87bd-d9aa42679ed6`, pid 47844, model GLM-5.3.
Parent: `f2e2224933fe9de15cdace0ad604e86e46c6c011` (tests/gaw-118-evidence). Product base: v1.1.8 @ `ab0c844`.

## Root cause

**A — leave-hide reset loop.** `HOVER._onOver` cleared `_hideTimer` on EVERY document
`mouseover` before `resolveTarget` ran, so the 1500 ms leave-hide armed by `mouseout`
kept resetting while the pointer moved anywhere on the page. Evidence: RED test H2
(box stays `pe-visible` after leave + stray mouseovers).

**B — auto-pin vetoes every dismiss.** Tweet `show()` auto-sets `STATE.hoverPinned`;
`hide()`/`mouseout`/box-`mouseleave` refused to hide while pinned or while a video was
referenced; `_pointerOverBox` could latch; pin-abandon stalled on stale/missing
`_mx/_my`; no `blur`/`visibilitychange`/document-`mouseleave` handlers; the anonymous
400 ms innerHTML wipe blanked a quick re-show (blank visible box). Evidence: RED H3–H9.

**C — duplicate engine + scan storm + async race.** The `data-pe-engine` claim only
stood down for a DIFFERENT engine name, so a second isolated-world inject doubled the
watchdog, 10 s scan, feed observer and listeners (and replaced the box). The
MutationObserver body-fallback watched the status bar's own subtree while
`_doScanFeed` unconditionally rewrote `updateStatusBar().innerHTML` — a self-sustaining
per-frame scan loop (RED L1 measured 188 scans in a 3 s quiet window). Async
`_onOver` had no generation token, so a slow earlier `resolveTarget` hijacked the box
after a newer hover (RED H10).

## Fix (extension/content.js, v1.1.9 + manifest 1.1.9)

- Leave of thumb/box arms a SHORT force-hide (`HIDE_LEAVE_MS = 350`); only a mouseover
  on a real hover anchor or the box cancels it. `_onOver` resolves first, never cancels
  for plain content.
- scroll / window blur / visibilitychange-hidden / document mouseleave / target removal
  (watchdog `isConnected` check) / Escape (now also fires on a `pe-visible` box with a
  stale key) all `hide(true)` — bypassing auto-pin, stale `_pointerOverBox` and video refs.
- Immediate hide: drop `pe-visible`/`pe-pinned`, set `visibility:hidden`; the delayed
  content wipe moved into an owned `_wipeTimer` that `show()`/`hide()` cancel and that
  never wipes a re-shown box. Every hide that proceeds also clears pin state.
- Pin-abandon treats coords older than 3.5 s (`STATE._mAt`) as gone instead of stalling.
- `_onOver` generation token (`_gen`) discards stale async completions.
- Load-time AND init-time stand-down when `data-pe-engine` is claimed (any value).
- Feed observer owned by the engine, ignores extension-UI writes (`pe-*` ids/addedNodes,
  `#pe-hover-box…` subtree); `updateStatusBar` idempotent (skips unchanged innerHTML),
  `createStatusBar` idempotent. LRU caps unchanged (K1).
- Full `teardown()` (HOVER + engine): intervals, observers, document/window listeners,
  box, status bar, styles, claim. Exposed via `window.__PE_DEBUG__` (isolated world only).

## Proof

- RED on parent `f2e2224`: `tests/awesomizer-119-pre-change-RED.txt` — 0/16 pass,
  16 expected-fail, 0 unexpected (each for the contractual reason).
- GREEN after fix: `tests/awesomizer-119-post-change-PASS.txt` — 16/16 pass.
- 118 suite 23/23 (W3 version-synced to 1.1.9, job-1257 convention; no other assertion
  touched), helpers 18/18, `node --check` OK on all 9 JS files. Idempotent re-runs green.
- No live writes: `dist/browser-ext-live` (incl. `habcdkeippncddigemomcphpglodjnlj`)
  has 0 files newer than the pre-job marker; no `browser-ext-live` worktree used; no
  0.4.0 (#1228) path touched; no merge to main; no Hermes/bus restart; no Telegram.

## Ruled out

- Not a Chrome/CSS transition issue (box stayed interactive, `pe-visible` persisted).
- Not a fetch/relay leak (caches were already LRU-capped; K1 confirms caps hold).
- Not the 1.1.6 hoveredPostEl blindness fix regressing (untouched).
- Not ModTools interference (stand-alone repro in the vm harness, no ModTools present).

Completion grade: TESTED (builder-side). Independent QA on fresh checkout still required
per contract — builder DONE is not acceptance.
