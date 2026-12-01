// Fixture refresh rig (job-1302, 2026-12-01) — ONE public read of
// https://patriots.win/ (the contract's allowed apex read; the www read was
// consumed by curl earlier and 301s to apex anyway).
// Renders the SPA in a real Chromium (curl only gets a 1.9 KB shell),
// waits for the feed, then dumps:
//   - pdw-feed-2026-12-01.html  : <main> (or body) outerHTML  — the fixture
//   - pdw-census-2026-12-01.json: selector census + one full card sample
// No scrolling, no extra navigations, no API reads beyond the page itself.
import { chromium } from 'file:///D:/AI/_PROJECTS/FOXY/qa-harness/node_modules/playwright/index.mjs';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));

const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(45000);
    await page.goto('https://patriots.win/', { waitUntil: 'domcontentloaded' });
    // wait for the SPA to render the feed (any post-ish card), cap at 30s
    await page.waitForSelector('.post, .post-item, [data-index], article', { timeout: 30000 }).catch(() => {});
    await sleep(6000); // settle feed render

    const census = await page.evaluate(() => {
        const q = s => document.querySelectorAll(s).length;
        const main = document.querySelector('main') || document.body;
        const card = document.querySelector('.post-item') || document.querySelector('.post') || document.querySelector('[data-index]');
        return {
            url: location.href,
            title: document.title,
            counts: {
                post: q('.post'), postItem: q('.post-item'), dataIndex: q('[data-index]'),
                permalink: q('a[href*="/p/"]'), thumb: q('.thumb'),
                thumbImg: q('.thumb img'), anyImg: q('img'),
                mediaPreviewImg: q('img[src*="media.scored.co/preview"]'),
                vote: q('.vote'), upBtn: q('.up'), downBtn: q('.down'),
                voteDelta: q('.vote-delta'), dataDirection: q('[data-direction]'),
                count: q('.count'), title: q('.title'), domain: q('.domain'),
                time: q('time'), timeago: q('.timeago'), dataCreated: q('[data-created]'),
                tweet: q('[data-tweet]'), previewParent: q('.preview-parent'),
                flLuNk: q('[class*="flLuNk"]'), contentExcerpt: q('.content a[href^="http"]'),
                videoContainer: q('.video-container[data-src]'),
            },
            firstCardClass: card ? card.getAttribute('class') : null,
            cardSample: card ? card.outerHTML.slice(0, 6000) : null,
            mainTag: main.tagName, mainClass: main.getAttribute('class'),
        };
    });
    const html = await page.evaluate(() => (document.querySelector('main') || document.body).outerHTML);
    writeFileSync(join(HERE, 'pdw-feed-2026-12-01.html'), html);
    writeFileSync(join(HERE, 'pdw-census-2026-12-01.json'), JSON.stringify(census, null, 2));
    console.log(JSON.stringify({ url: census.url, title: census.title, counts: census.counts, mainTag: census.mainTag }, null, 2));
} finally {
    await browser.close();
}
