// E2E rig (job-1302) — real Chromium + real unpacked extension, LOCAL only.
// https://www.patriots.win/ and https://patriots.win/ are served from the
// saved fixture via request interception (no network egress at all; every
// other request is aborted). Proves on the REAL browser platform:
//   1. Chrome's real match-pattern engine injects content.js on the www host
//      (manifest apex+wildcard patterns) — not just my test translation.
//   2. The engine arms on www.patriots.win: claim, status bar, scan counts.
//   3. The apex host arms too.
import { chromium } from 'file:///D:/AI/_PROJECTS/FOXY/qa-harness/node_modules/playwright/index.mjs';
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import os from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXT = join(HERE, '..', '..', 'extension');
const FIXTURE = readFileSync(join(HERE, 'pdw-feed-2026-12-01.html'), 'utf8');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const results = [];
async function probe(host) {
    const profile = await mkdtemp(join(os.tmpdir(), 'gaw-e2e-'));
    const browser = await chromium.launchPersistentContext(profile, {
        headless: false,
        viewport: { width: 1280, height: 900 },
        args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
    });
    try {
        await browser.route('**/*', route => {
            const u = route.request().url();
            if (u === `https://${host}/` || u === `https://${host}/?`) {
                return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: FIXTURE });
            }
            return route.abort();
        });
        const page = await browser.newPage();
        const logs = [];
        page.on('console', m => logs.push(m.text().slice(0, 160)));
        await page.goto(`https://${host}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await sleep(4000); // extension init + scans + delayed rescans
        const r = await page.evaluate(() => ({
            claim: document.documentElement.getAttribute('data-pe-engine'),
            bar: !!document.getElementById('pe-status-bar'),
            barText: (document.getElementById('pe-status-bar') || {}).innerText || '',
            posts: document.querySelectorAll('.post').length,
        }));
        r.host = host;
        r.peLog = logs.filter(l => l.includes('[PE]')).slice(0, 3);
        results.push(r);
    } finally {
        await browser.close();
    }
}
for (const host of ['www.patriots.win', 'patriots.win']) await probe(host);
// negative control: the same fixture served from an UNRELATED host must NOT
// arm the extension (the manifest must not have become broad).
await probe('example.com');
console.log(JSON.stringify(results, null, 2));
const [www, apex, unrelated] = results;
const ok = www.claim === 'GAW Awesomizer' && www.bar && www.posts >= 20 && /\[PDW\]/.test(www.barText)
    && apex.claim === 'GAW Awesomizer' && apex.bar && apex.posts >= 20
    && unrelated && unrelated.claim === null && !unrelated.bar;
console.log(ok ? 'E2E-OK: armed on www + apex, inert on unrelated host' : 'E2E-FAIL');
process.exit(ok ? 0 : 1);
