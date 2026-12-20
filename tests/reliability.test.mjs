// tests/reliability.test.mjs
//
// Deterministic, 100% offline coverage for the reliability seams:
// page-gating, vote-grace, settings sanitization, DOM null-guards,
// hover-preview binary classification, and storage corruption.
//
// Every function under test is sliced from the REAL extension source.
// No network. No greatawakening.win. No live site.
//
// Run: node --test tests/*.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSource, loadFn, extractFunction } from './_extract.mjs';

const src = loadSource('../extension/content.js');
const bg = loadSource('../extension/background.js');

function extractObjectLiteral(source, marker) {
  const start = source.indexOf(marker);
  if (start < 0) throw new Error('could not find ' + marker);
  let depth = 0, i = source.indexOf('{', start);
  for (; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') { depth--; if (depth === 0) break; }
  }
  return (0, eval)('(' + source.slice(source.indexOf('{', start), i + 1) + ')');
}

const RE = extractObjectLiteral(src, 'const RE = {');
const DEFAULT_CONFIG = extractObjectLiteral(src, 'const DEFAULT_CONFIG = {');

const asPlainObject = loadFn(src, 'asPlainObject');
const asBool = loadFn(src, 'asBool');
const asFiniteNumber = loadFn(src, 'asFiniteNumber');
const asStringList = loadFn(src, 'asStringList');
const coerceIdSet = loadFn(src, 'coerceIdSet');
const coerceTimestampMap = loadFn(src, 'coerceTimestampMap');
const sanitizeConfig = loadFn(src, 'sanitizeConfig', {
  DEFAULT_CONFIG, asPlainObject, asBool, asFiniteNumber, asStringList,
});
const normalizePath = loadFn(src, 'normalizePath');
const isFilterExemptPath = loadFn(src, 'isFilterExemptPath', { normalizePath });
const isUserProfilePath = loadFn(src, 'isUserProfilePath', { normalizePath });
const isCommentCountLabel = loadFn(src, 'isCommentCountLabel', {
  RE: { COMMENT_TEXT: /^\d+\s*comment/ },
});
const isLivePostPage = loadFn(src, 'isLivePostPage', { normalizePath });
const shouldAcceptVoteClick = loadFn(src, 'shouldAcceptVoteClick');
const isPeUiNode = loadFn(src, 'isPeUiNode');
const mutationBatchIsOnlyExtensionUi = loadFn(src, 'mutationBatchIsOnlyExtensionUi', { isPeUiNode });
const cleanupInflightLoader = loadFn(src, 'cleanupInflightLoader');
const resetInflightFlag = loadFn(src, 'resetInflightFlag');
const upvoteStillInGrace = loadFn(src, 'upvoteStillInGrace');
const getPostUUID = loadFn(src, 'getPostUUID', { RE });
const getPostAuthor = loadFn(src, 'getPostAuthor', { RE });
const findVoteButton = loadFn(src, 'findVoteButton');
const voteButtonDirection = loadFn(src, 'voteButtonDirection');
const isSticky = loadFn(src, 'isSticky');

const decodeBody = loadFn(bg, 'decodeBody');
const sniffMagicBytes = loadFn(bg, 'sniffMagicBytes');
const isGarbageText = loadFn(bg, 'isGarbageText');
const classifyPreviewResponse = loadFn(bg, 'classifyPreviewResponse', {
  decodeBody, sniffMagicBytes, isGarbageText,
});

// ─── Page gating ────────────────────────────────────────────────────────────

test('isFilterExemptPath: /search with query, hash, trailing slash, uppercase', () => {
  for (const p of ['/search', '/search/', '/search?q=foo', '/search/?q=foo', '/SEARCH', '/Search/results', '/search#top']) {
    assert.equal(isFilterExemptPath(p), true, p);
  }
});

test('isFilterExemptPath: /searching and /searchfoo stay filterable feed paths', () => {
  assert.equal(isFilterExemptPath('/searching'), false);
  assert.equal(isFilterExemptPath('/searchfoo'), false);
  assert.equal(isFilterExemptPath('/'), false);
  assert.equal(isFilterExemptPath('/new'), false);
});

test('isFilterExemptPath: profile and thread paths, mixed case and trailing slash', () => {
  for (const p of ['/u/alice', '/u/alice/', '/U/Alice', '/p/abc123', '/p/abc123/', '/P/ABC123', '/p/abc123/slug']) {
    assert.equal(isFilterExemptPath(p), true, p);
  }
});

test('isFilterExemptPath: null/empty/relative input does not throw', () => {
  assert.equal(isFilterExemptPath(null), false);
  assert.equal(isFilterExemptPath(''), false);
  // A missing leading slash is normalized, so "search" is the search surface.
  assert.equal(isFilterExemptPath('search'), true);
  assert.equal(isFilterExemptPath('new'), false);
});

test('normalizePath: decodes %75/%2F, strips query/hash/trailing slash, lowercases', () => {
  assert.equal(normalizePath('/%75/Alice/?x=1#y'), '/u/alice');
  assert.equal(normalizePath('/u%2Fbob/'), '/u/bob');
  assert.equal(normalizePath('/SEARCH/'), '/search');
  assert.equal(normalizePath('/P/ABC123/'), '/p/abc123');
  assert.equal(isUserProfilePath('/%75/alice/'), true);
  assert.equal(isLivePostPage('/P/xyz/'), true);
  assert.equal(isFilterExemptPath('/%75/alice'), true);
});

test('isUserProfilePath: /u/<name>, /posts, /comments, query, hash, and encoded paths', () => {
  assert.equal(isUserProfilePath('/u/alice'), true);
  assert.equal(isUserProfilePath('/u/alice/'), true);
  assert.equal(isUserProfilePath('/u/alice/posts'), true);
  assert.equal(isUserProfilePath('/u/alice/comments'), true);
  assert.equal(isUserProfilePath('/u/alice/comments/?sort=new#top'), true);
  assert.equal(isUserProfilePath('/U/Alice/Posts/?x=1'), true);
  assert.equal(isUserProfilePath('/%75/alice/comments'), true);
  assert.equal(isUserProfilePath('/'), false);
  assert.equal(isUserProfilePath('/p/uuid0/slug'), false);
});

test('isCommentCountLabel: accepts short comment-count labels and rejects post titles', () => {
  assert.equal(isCommentCountLabel('12 comments'), true);
  assert.equal(isCommentCountLabel('1 comment'), true);
  assert.equal(isCommentCountLabel('• 4 comments'), true);
  assert.equal(isCommentCountLabel('Post 0 title'), false);
  assert.equal(isCommentCountLabel('this is a long comment body that should never count as a hover label because it is not a count'), false);
});

test('shouldAcceptVoteClick: rejects untrusted, non-left, and modified clicks', () => {
  assert.equal(shouldAcceptVoteClick(null), false);
  assert.equal(shouldAcceptVoteClick({ isTrusted: false, button: 0 }), false);
  assert.equal(shouldAcceptVoteClick({ isTrusted: true, button: 1 }), false);
  assert.equal(shouldAcceptVoteClick({ isTrusted: true, button: 0, ctrlKey: true }), false);
  assert.equal(shouldAcceptVoteClick({ isTrusted: true, button: 0, metaKey: true }), false);
  assert.equal(shouldAcceptVoteClick({ isTrusted: true, button: 0, shiftKey: true }), false);
  assert.equal(shouldAcceptVoteClick({ isTrusted: true, button: 0, altKey: true }), false);
  assert.equal(shouldAcceptVoteClick({ isTrusted: true, button: 0 }), true);
});

test('mutationBatchIsOnlyExtensionUi: mixed batches still need a rescan', () => {
  const pe = { nodeType: 1, id: 'pe-status-bar' };
  const post = { nodeType: 1, id: '', closest: () => null };
  assert.equal(mutationBatchIsOnlyExtensionUi([{ addedNodes: [pe], removedNodes: [] }]), true);
  assert.equal(mutationBatchIsOnlyExtensionUi([{ addedNodes: [pe, post], removedNodes: [] }]), false);
  assert.equal(mutationBatchIsOnlyExtensionUi([{ addedNodes: [post], removedNodes: [pe] }]), false);
});

test('sanitizeConfig: blank and very long keywords/blocklist do not throw', () => {
  const long = 'x'.repeat(5000);
  const cfg = sanitizeConfig({ keywords: ['', '  ', long, 'ok'], blocklist: ['', long] });
  assert.deepEqual(cfg.keywords, [long, 'ok']);
  assert.deepEqual(cfg.blocklist, [long]);
  const fromString = sanitizeConfig({ keywords: '  ,  , trump ', blocklist: ',,,' });
  assert.deepEqual(fromString.keywords, ['trump']);
  assert.deepEqual(fromString.blocklist, []);
});

// ─── Vote grace ─────────────────────────────────────────────────────────────

test('upvoteStillInGrace: fresh timestamp stays visible for the full 2 minutes', () => {
  const now = 1_000_000;
  const grace = 2 * 60 * 1000;
  assert.equal(upvoteStillInGrace(now, now, grace), true);
  assert.equal(upvoteStillInGrace(now - grace + 1, now, grace), true);
  assert.equal(upvoteStillInGrace(now - grace, now, grace), false);
  assert.equal(upvoteStillInGrace(now - grace - 1, now, grace), false);
});

test('upvoteStillInGrace: missing, zero, NaN, negative timestamps do not grant grace', () => {
  const now = Date.now();
  const grace = 120000;
  assert.equal(upvoteStillInGrace(undefined, now, grace), false);
  assert.equal(upvoteStillInGrace(null, now, grace), false);
  assert.equal(upvoteStillInGrace(0, now, grace), false);
  assert.equal(upvoteStillInGrace(NaN, now, grace), false);
  assert.equal(upvoteStillInGrace(-5, now, grace), false);
  assert.equal(upvoteStillInGrace('nope', now, grace), false);
});

// ─── Settings sanitization / corruption ─────────────────────────────────────

test('sanitizeConfig: missing keys fall back to defaults', () => {
  const cfg = sanitizeConfig({});
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.maxHours, 8);
  assert.equal(cfg.hideUpvoted, true);
  assert.deepEqual(cfg.keywords, []);
  assert.deepEqual(cfg.blocklist, []);
  assert.equal(cfg.minScore, 0);
  assert.equal(cfg.safeMode, false);
});

test('sanitizeConfig: corrupted types never wipe the Commander to a broken object', () => {
  const cfg = sanitizeConfig({
    enabled: 'false',
    hideUpvoted: 'true',
    maxHours: '12',
    minScore: 'nope',
    keywords: 'trump, maga',
    blocklist: { 0: 'spammer' },
    hoverZoom: 0,
  });
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.hideUpvoted, true);
  assert.equal(cfg.maxHours, 12);
  assert.equal(cfg.minScore, 0);
  assert.deepEqual(cfg.keywords, ['trump', 'maga']);
  assert.deepEqual(cfg.blocklist, []);
  assert.equal(cfg.hoverZoom, false);
});

test('sanitizeConfig: string/array/null stored config becomes defaults, not spread garbage', () => {
  for (const raw of [null, undefined, 'corrupt', 12, ['x'], true]) {
    const cfg = sanitizeConfig(raw);
    assert.equal(cfg.maxHours, 8);
    assert.equal(cfg.enabled, true);
    assert.ok(Array.isArray(cfg.keywords));
  }
});

test('sanitizeConfig: NaN / negative maxHours restore the default rather than disabling the filter silently', () => {
  assert.equal(sanitizeConfig({ maxHours: NaN }).maxHours, 8);
  assert.equal(sanitizeConfig({ maxHours: -3 }).maxHours, 8);
  assert.equal(sanitizeConfig({ maxHours: 0 }).maxHours, 0);
});

test('sanitizeConfig: persisted safeMode is never restored', () => {
  assert.equal(sanitizeConfig({ safeMode: true }).safeMode, false);
});

test('coerceIdSet: null, string, object, and mixed arrays never throw', () => {
  assert.equal(coerceIdSet(null).size, 0);
  assert.equal(coerceIdSet('abc').size, 0);
  assert.deepEqual([...coerceIdSet(['a', 'b', 'a'])], ['a', 'b']);
  assert.deepEqual([...coerceIdSet({ x: 'u1', y: 'u2' })].sort(), ['u1', 'u2']);
  assert.equal(coerceIdSet([null, '', { nope: 1 }, 'ok']).has('ok'), true);
});

test('coerceTimestampMap: rejects non-pairs, NaN, and negative stamps', () => {
  const m = coerceTimestampMap([['a', 10], ['b', '20'], ['c', NaN], ['d', -1], 'nope', ['e']]);
  assert.equal(m.get('a'), 10);
  assert.equal(m.get('b'), 20);
  assert.equal(m.has('c'), false);
  assert.equal(m.has('d'), false);
  const fromObj = coerceTimestampMap({ u1: 99, u2: 'nope' });
  assert.equal(fromObj.get('u1'), 99);
  assert.equal(fromObj.has('u2'), false);
  assert.equal(coerceTimestampMap(null).size, 0);
  assert.equal(coerceTimestampMap('[]').size, 0);
});

// ─── DOM null guards ────────────────────────────────────────────────────────

test('getPostUUID: null post, missing href, and normal /p/ link', () => {
  assert.equal(getPostUUID(null), null);
  assert.equal(getPostUUID({ querySelector: () => null }), null);
  assert.equal(getPostUUID({
    dataset: {},
    querySelector: () => ({ getAttribute: () => null }),
  }), null);
  const post = {
    dataset: {},
    querySelector: () => ({ getAttribute: () => '/p/abc123XYZ/slug' }),
  };
  assert.equal(getPostUUID(post), 'abc123XYZ');
  assert.equal(post.dataset.peUuid, 'abc123XYZ');
});

test('getPostAuthor: null href does not throw', () => {
  assert.equal(getPostAuthor(null), '');
  assert.equal(getPostAuthor({
    getAttribute: () => null,
    querySelector: () => ({ getAttribute: () => null }),
  }), '');
});

test('findVoteButton: null post returns null', () => {
  assert.equal(findVoteButton(null, 'up'), null);
  assert.equal(findVoteButton({}, 'up'), null);
});

test('voteButtonDirection: data-direction and class fallbacks; count is ignored', () => {
  const up = {
    closest: () => ({
      getAttribute: (a) => a === 'data-direction' ? 'up' : 'vote-up',
    }),
  };
  assert.equal(voteButtonDirection(up), 'up');
  const count = {
    closest: () => ({
      getAttribute: (a) => a === 'class' ? 'count' : null,
    }),
  };
  assert.equal(voteButtonDirection(count), null);
  assert.equal(voteButtonDirection(null), null);
});

test('isSticky: null post is not sticky', () => {
  assert.equal(isSticky(null), false);
});

// ─── Hover-preview binary / timeout classification ──────────────────────────

function buf(bytes) {
  return Uint8Array.from(bytes).buffer;
}

test('classifyPreviewResponse: JPEG/PNG/GIF magic is image, never decoded text', () => {
  const jpeg = classifyPreviewResponse(buf([0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0, 0]), '');
  assert.equal(jpeg.kind, 'image');
  assert.equal(jpeg.text, undefined);
  const png = classifyPreviewResponse(buf([0x89, 0x50, 0x4E, 0x47, 0, 0, 0, 0]), 'application/octet-stream');
  assert.equal(png.kind, 'image');
  assert.equal(png.contentType, 'image/png');
  const gif = classifyPreviewResponse(buf([0x47, 0x49, 0x46, 0x38, 0, 0, 0, 0]), '');
  assert.equal(gif.kind, 'image');
});

test('classifyPreviewResponse: PDF and gzip are binary with no text payload', () => {
  const pdf = classifyPreviewResponse(buf([0x25, 0x50, 0x44, 0x46, 0x2D, 0x31]), '');
  assert.equal(pdf.kind, 'binary');
  assert.equal(pdf.text, undefined);
  const gz = classifyPreviewResponse(buf([0x1F, 0x8B, 0x08, 0x00]), '');
  assert.equal(gz.kind, 'binary');
});

test('classifyPreviewResponse: declared image/* never text-decodes', () => {
  const r = classifyPreviewResponse(buf([0x00, 0x01, 0x02, 0x03]), 'image/webp');
  assert.equal(r.kind, 'image');
  assert.equal(r.text, undefined);
});

test('classifyPreviewResponse: HTML is decoded as html', () => {
  const html = '<!doctype html><html><head><title>Hi</title></head><body><p>Hello world paragraph text here.</p></body></html>';
  const bytes = new TextEncoder().encode(html);
  const r = classifyPreviewResponse(bytes.buffer, 'text/html; charset=utf-8');
  assert.equal(r.kind, 'html');
  assert.match(r.text, /Hello world/);
});

test('classifyPreviewResponse: garbage replacement-char soup is not returned as text', () => {
  const junk = '\uFFFD'.repeat(200) + 'x';
  const bytes = new TextEncoder().encode(junk);
  const r = classifyPreviewResponse(bytes.buffer, 'text/plain');
  assert.equal(r.kind, 'garbage');
  assert.equal(r.text, undefined);
});

test('classifyPreviewResponse: null/empty body does not throw', () => {
  const r = classifyPreviewResponse(null, '');
  assert.ok(r.kind);
});

test('isGarbageText: normal prose is not garbage; dense replacement chars are', () => {
  assert.equal(isGarbageText('The quick brown fox jumps over the lazy dog.'), false);
  assert.equal(isGarbageText('\uFFFD'.repeat(50)), true);
});

test('MN-7 cleanupInflightLoader removes the loader and ignores null', () => {
  let removed = 0;
  const loader = { remove: () => { removed++; } };
  assert.equal(cleanupInflightLoader(loader), true);
  assert.equal(removed, 1);
  assert.equal(cleanupInflightLoader(null), false);
  assert.equal(cleanupInflightLoader({ remove: () => { throw new Error('gone'); } }), false);
});

test('MN-7 resetInflightFlag clears page and api loading flags', () => {
  const flags = { loading: true, apiLoading: true };
  assert.equal(resetInflightFlag(flags, 'page'), true);
  assert.equal(flags.loading, false);
  assert.equal(flags.apiLoading, true);
  assert.equal(resetInflightFlag(flags, 'api'), true);
  assert.equal(flags.apiLoading, false);
  assert.equal(resetInflightFlag(null, 'page'), false);
  assert.equal(resetInflightFlag(flags, 'nope'), false);
});

test('VERSION and manifest stay in lockstep at 1.1.10', async () => {
  const manifest = JSON.parse(loadSource('../extension/manifest.json'));
  assert.equal(manifest.version, '1.1.10');
  assert.match(src, /const VERSION = '1.1.10'/);
});
