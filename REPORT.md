# job-1300 — GAW Awesomizer 1.1.9 R2: fix QA-1295 findings (branch zcode/gaw-awesomizer-119-hover-leak)

Worker: ZCode session (GLM-5.3), shell pid 615, node v26.13.1. PC CATSFIVE.
Parent: `6c19dec554f50e8b924835299389c8635a8d7b09`. RED: `c303eaad7eb3220af3138da1af7d08a927770ac9`
(tests only). GREEN: `c24a931370e336071da5c7b20f3c7c32b9bbd805` (code only;
`git diff RED..GREEN -- tests/` empty). The R1 report (job-1295) is preserved in
git history at `6c19dec`.

## Root cause (per QA-1295 finding, with RED evidence)

**M-1295-1 (Major, user-pin regression).** While a box is pinned, `_onOver` returns
early at `if (!CONFIG.hoverZoom || STATE.hoverPinned) return;` and the box
`mouseleave` returns early at `if (STATE.hoverPinned || STATE.currentVideo) return;`
— so nothing cancelled the 350 ms document-`mouseout` force-hide. The user's pin
died ~350 ms after the pointer left the box (faster than an unpinned box). Also, the
SPACE pin path set only `STATE.hoverPinned`, never `HOVER._userPinned`. Evidence:
RED P1 ("user-pinned box closed within 350ms of pointer leave"), RED P2 ("SPACE pin
is not a USER pin"), RED P3 ("user-pinned box closed on document mouseleave").

**m-1295-1 (blank recreated status bar).** `createStatusBar()` kept the previous
`_lastStatusBarHtml` memo; with unchanged counts/config `updateStatusBar()` found
`html === _lastStatusBarHtml` and skipped the `innerHTML` write — a page-removed and
recreated bar rendered blank. Evidence: RED S1 ("recreated status bar is BLANK").

**m-1295-2 (teardown incompleteness).** The global `teardown()` never removed the
anonymous window `error` listener, never restored the `console.error` wrapper, never
disconnected `_seenObserver` nor cleared `_seenTimers`, and never restored the XHR
`send` patch (re-wrapped on every inject). Evidence: RED T1a–T1d, RED T2
("re-inject left 2 window error listeners").

**m-1295-3 (unpinned box-leave timing).** The box `mouseleave` re-armed the legacy
1500 ms soft `hide()` AFTER the document `mouseout` had armed the 350 ms
force-hide, clobbering it — an unpinned box-leave still took the slow, vetoable
path. Evidence: RED U1 ("unpinned box still visible 500ms after box-leave").

**m-1295-4 (test gap).** The harness used real `Date.now`, so the pin-abandon /
stale-coords rule (the dismissal path user pins now rely on) was never
deterministically tested. Evidence: new A1/A2 run on a mocked clock (pass on
6c19dec too — the rule was correct, just unproven).

**m-1295-5 (process).** R1 had no separate RED commit and only truncated hashes.
Fixed here: RED commit `c303eaa` before the fix, full 64-char hashes below.

## Fix (extension/content.js only, v1.1.9 unchanged, manifest 1.1.9 unchanged)

- `HOVER._hOut` (document `mouseout`) and `_hLeave` (document `mouseleave`) skip the
  force-hide while `HOVER._userPinned` — user-pinned dismissal stays with
  pin-abandon, Escape or explicit close (the same exemption the scroll handler
  already gave `_userPinned`). Auto-pinned boxes still close on leave (P4).
- SPACE pin sets `HOVER._userPinned = true` + resets `_pinAbandonSince` (matching
  the click path); pinning by click or SPACE also cancels a still-pending
  leave-hide timer.
- Box `mouseleave` arms the same `HIDE_LEAVE_MS` (350 ms) force-hide as the
  document path.
- `createStatusBar()` resets `_lastStatusBarHtml = ''` on the create path.
- `teardown()` removes the window `error` listener (now named `_hWinError`),
  restores `console.error = origError`, disconnects `_seenObserver`, clears every
  `_seenTimers` entry, and restores `XMLHttpRequest.prototype.send`;
  `interceptNetworkForIds()` is idempotent (guard flag). Double teardown is a
  clean no-op; teardown → re-inject leaves exactly one engine.

## Proof

- RED on parent `6c19dec`: `tests/test-119-r2-pre-change-RED.txt` — 4/14 pass,
  10 expected-fail (all assertion failures, no syntax/import errors),
  0 unexpected. P4 (auto-pin closes on leave), S2 (version 1.1.9) and A1/A2
  (virtual-clock pin-abandon) correctly PASS on the parent.
- GREEN after fix: R2 suite 14/14 (`tests/test-119-r2.mjs`), idempotent re-run
  14/14. 119 suite 16/16, 118 suite 23/23, helpers 18/18 (all re-run at RED
  state AND at GREEN state; no regression in the 16/23/18 baseline).
- `node --check` OK on all 11 tracked JS/MJS files (baseline's 10 + the new R2
  suite). node v26.13.1.
- No live writes: zero files in `dist/browser-ext-live` (incl.
  `habcdkeippncddigemomcphpglodjnlj`, 1186 files) modified during the job
  window; no deploy, restart, merge, main-branch write, or Telegram.

## Ruled out

- Not a watchdog regression (pin-abandon correctly dismisses abandoned user pins
  after the 3500 ms threshold — A1/A2; the watchdog never touches a near, fresh
  user pin within the test window).
- Not the 1.1.8→1.1.9 scroll-exemption logic (scroll always exempted
  `_userPinned`; P4 proves the auto-pin path is intact).
- Not a `hide(true)` semantics issue (force-hide resets `_userPinned` on every
  hide, so no stale flag leaks into the next hover).
- Not a double-inject claim failure (K2 stands down before wrapping
  `console.error`; the claim/`__PE_INIT` removal in teardown makes re-inject
  intentional and single-engine — T2).

## sha256 (LF — git blob bytes as committed; Windows worktree checks out CRLF via core.autocrlf=true)

- `extension/content.js` @ GREEN `c24a931`:
  `f9f941e6ee71fc3c3fa731adafe7eb64e31c29b213ddbb84f008324f357b9f35`
- `extension/manifest.json` (unchanged from 6c19dec, matches QA-1295's value):
  `bb014452d1c951e905c66f47bdd693fb5e41d46336541327d402bd3e9647696f`
- `tests/test-119-r2.mjs`:
  `8276bc754f4a12af75c93856e1ab08912be89331045c1c13321a0f3f1fd4af5b`
- `tests/test-119-r2-pre-change-RED.txt`:
  `dbb82d345ded1f54856c43df3d3ce8b90204ea83df3015a837a0f6a1fd928d49`

Completion grade: TESTED (builder side). Independent QA on a fresh checkout is
still required per contract — builder DONE is not acceptance.
