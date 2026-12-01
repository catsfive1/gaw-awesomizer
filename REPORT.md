# REPORT — job-1302: GAW Awesomizer 1.1.10 runs on PDW (patriots.win)

Worker: ONE ZCode session (GLM-5.3, account zai-individual-coding-plan), shell pid 62327,
node v26.13.1. PC CATSFIVE. Branch `zcode/gaw-awesomizer-pdw` · parent `7183ece` ·
RED `9cf5a03` · GREEN `284db34`. The job-1300 report is preserved in git history
(`7183ece`, i.e. `284db34^^`).

## Root cause (3 defects, all at 7183ece)

1. **No inject on www** — `extension/manifest.json` `content_scripts.matches` was apex-only
   (`*://greatawakening.win/*`, `*://patriots.win/*`). Chrome match patterns do not extend to
   subdomains, so a `www.patriots.win` tab never ran content.js. (www 301s to apex — curl
   evidence `tests/fixtures/pdw-shell-www-redirect-2026-12-01.html` — but http/edge paths
   still miss without the wildcard.)
2. **Popup calls www off-site** — `extension/popup.js` `SITE_RE` was
   `/^https?:\/\/(greatawakening\.win|patriots\.win)\//i` → "not on site" panel on www tabs.
3. **Foreign engine claim blocks startup (the main PDW breaker)** — content.js stood down at
   load if `data-pe-engine` had ANY value. PDW userscripts (FOXY Mobile age filter, Patriots
   Eternal) claim that attribute, so Awesomizer registered nothing at all.

Evidence: RED suite fails 5/13 by assertion on 7183ece (`tests/test-pdw-pre-change-RED.txt`).
Fix (GREEN `284db34`): apex+wildcard match patterns; SITE_RE accepts optional subdomains
(still anchored, `/u/` exclusion untouched); stand-down narrowed to OUR distinct claim
`GAW Awesomizer` (load prelude + init() backstop, both copies); version 1.1.10.

## Selector audit — nothing dead on current PDW desktop (no selector changes)

ONE allowed public read of `https://patriots.win/` (2026-12-01, playwright render; curl only
returns a 1.9 KB SPA shell). Fixture `tests/fixtures/pdw-feed-2026-12-01.html` (28 cards) +
`pdw-census-2026-12-01.json`: `.post`=28, `.post-item`=28, `a[href*="/p/"]`=56, `.thumb`=28,
`.thumb img`=28, `media.scored.co/preview` imgs=28, `.vote`=29, `button.up/.down`=29
(`[data-direction]`=0 — the `[class*="vote"]` path finds them), `.preview-parent[href^=http]`=28
with real external hrefs (twitter / babylonbee / media.scored.co/post). Byline "N hours ago"
on all 28 (age parse fallback works; `time`=0, `data-created`=0).
**Conclusion: the late-Nov DOM shift that broke FOXY Mobile 2.5.3 was mobile-bundle-only
(newdom bundle grep: zero `.post-item`/`data-vote` on mobile); desktop markup is unchanged —
every feed/post/thumbnail/vote selector still resolves. Zero selector edits; GAW untouched.**
Locked in as regression guards FX1/FX2a/FX2b/G1 (pass pre- AND post-change).

## RED → GREEN

- RED `9cf5a03` adds `tests/test-pdw-1.1.10.mjs` (13 tests; vm-harness boots the REAL
  content.js over the REAL fixture) + fixture + fetch rig + pre-change output.
  On 7183ece: M1a M1b P1a F1 V1 FAIL by assertion; guards M1c P1b P2 F2 FX1 FX2a FX2b G1 pass.
- GREEN `284db34`: `git diff 9cf5a03..284db34 -- tests/test-pdw-1.1.10.mjs tests/fixtures/pdw-feed-2026-12-01.html tests/fixtures/pdw-census-2026-12-01.json tests/fixtures/fetch-pdw-live.mjs tests/test-pdw-pre-change-RED.txt` = **empty** (RED artifacts byte-identical).
- **Documented deviation from "zero test-file edits"**: 4 release-tracking literals synced in
  PRE-EXISTING suites (required by the same contract's 1.1.10 bump + distinct-claim mandate
  and its "re-run R2/119/118/helpers green" clause; repo precedent job-1295 did the same):
  V1/W3/S2 version guards `1.1.9`→`1.1.10` (3 files) and K2 claim literal
  `'awesomizer'`→`'GAW Awesomizer'`. Zero assertion-logic changes.

## Suite counts (baseline → after: 71 → 84, nothing removed)

| suite | baseline 7183ece | after GREEN |
|---|---|---|
| test-pdw-1.1.10.mjs | — (new) | **13/13** |
| test-119-r2.mjs | 14/14 | **14/14** |
| awesomizer-119-hover-leak | 16/16 | **16/16** |
| awesomizer-118.test.js | 23/23 | **23/23** |
| helpers.test.mjs | 18/18 | **18/18** |
| node --check (3 ext + new test) | OK | **OK** |

E2E (real Chromium, unpacked extension, ALL requests intercepted locally — zero live reads):
armed on `https://www.patriots.win/` AND apex (claim `GAW Awesomizer`, bar
"GAW Awesomizer 1.1.10 [PDW] 24 vis 4 hid 28 proc", 28 posts); **inert on example.com**
(negative control). Headless MV3 didn't arm — rig runs headful. `tests/test-pdw-e2e-PASS.txt`.

## Ruled-out hypotheses

- "Nov DOM shift killed desktop selectors" — RULED OUT by rendered-fixture census (above).
- "background.js gates hosts" — RULED OUT: pure FOXY_FETCH relay, no host logic.
- "SITE adapter misclassifies www" — RULED OUT: host-suffix logic, subdomain-safe (e2e shows
  `[pdw]` on www).
- "SPA shell = no posts to scan" — RULED OUT: client-rendered DOM has 28 cards.

## Per-item PASS/FAIL

1. Manifest+SITE_RE accept www/apex both hosts, reject unrelated — **PASS** (M1a/M1b/M1c/P1a/P1b)
2. Foreign claim still inits; second inject stands down — **PASS** (F1/F2)
3. Fixture: feed >0 posts, hover targets resolve; GAW no-regression — **PASS** (FX1/FX2a/FX2b/G1)
4. RED fails on assertions on 7183ece — **PASS** (5 assertion failures)
5. GREEN zero edits to RED tests — **PASS for the RED suite+fixture**; 4 documented literal syncs in pre-existing suites (above)
6. R2 14 / 119 16 / 118 23 / helpers 18 / node --check — **PASS**
7. Live-folder writes — **NONE** (0 writes anywhere outside this worktree/branch)
8. #1152 HOLD — untouched. No Telegram/email. Fast-forward push only.

## Old problems seen, not fixed (out of scope)

- Vote-state read relies on `.active` class / legacy `.vote[data-vote]`; current desktop
  buttons carry neither `[data-direction]` nor a confirmed `active` convention — site-cast
  upvotes may not trigger hideUpvoted. Not verifiable without live interaction.
- No `VERSION` file exists in repo history; "VERSION" in the contract = content.js
  `const VERSION` + manifest `version` (package.py reads the manifest). Both bumped to 1.1.10.

## Hashes (git blob, LF) — see job comment

content.js, manifest.json, popup.js, test-pdw-1.1.10.mjs, REPORT.md (this file, final tree).
Changed selector helper: **none** (audit clean).

CONTRACT-END gaw-awesomizer-pdw-1.1.10
