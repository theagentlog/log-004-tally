import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import vm from 'node:vm';
import {
  computeSource, daysBetween, isBot, isValidDay, normalizeCountry, nowMs, parseSites, validateEvent,
} from '../src/lib.js';
import { TRACKER_JS } from '../src/tracker.js';

test('bot detection', () => {
  assert.equal(isBot(''), true);
  assert.equal(isBot('   '), true);
  assert.equal(isBot(undefined), true);
  for (const ua of ['Googlebot/2.1', 'curl/8.0', 'Wget/1.21', 'python-requests/2.31', 'HeadlessChrome/120',
    'Mozilla/5.0 (compatible; Yahoo! Slurp)', 'Chrome-Lighthouse', 'SomeCrawler', 'Spider']) {
    assert.equal(isBot(ua), true, ua);
  }
  assert.equal(isBot('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130 Safari/537.36'), false);
});

test('sites and countries', () => {
  assert.deepEqual(parseSites(' Example.com, shop.example.org ,,'), ['example.com', 'shop.example.org']);
  assert.deepEqual(parseSites(undefined), []);
  assert.equal(normalizeCountry('de'), 'DE');
  assert.equal(normalizeCountry(null), 'XX');
  assert.equal(normalizeCountry(''), 'XX');
});

test('event validation', () => {
  assert.ok(validateEvent(null).error);
  assert.ok(validateEvent([]).error);
  assert.ok(validateEvent({ u: 'https://a.com/', d: 'a.com' }).error);
  assert.ok(validateEvent({ n: 'pageview', d: 'a.com' }).error);
  assert.ok(validateEvent({ n: 'pageview', u: 'https://a.com/' }).error);
  assert.ok(validateEvent({ n: 'pageview', u: 'ftp://a.com/', d: 'a.com' }).error);
  assert.ok(validateEvent({ n: 'pageview', u: 'javascript:alert(1)', d: 'a.com' }).error);
  assert.ok(validateEvent({ n: 'pageview', u: 'not a url', d: 'a.com' }).error);
  const ok = validateEvent({ n: 'pageview', u: 'https://a.com/x?y=1#z', d: 'A.com', r: null });
  assert.equal(ok.error, undefined);
  assert.equal(ok.url.pathname, '/x');
  assert.equal(ok.domain, 'a.com');
  assert.equal(ok.referrer, null);
});

test('referrer source', () => {
  const u = (s) => new URL(s);
  assert.equal(computeSource(u('https://a.com/'), null, 'a.com'), 'Direct / None');
  assert.equal(computeSource(u('https://a.com/'), 'https://www.Google.com/search?q=x', 'a.com'), 'google.com');
  assert.equal(computeSource(u('https://a.com/'), 'https://news.ycombinator.com/', 'a.com'), 'news.ycombinator.com');
  assert.equal(computeSource(u('https://a.com/'), 'https://a.com/other', 'a.com'), null);
  assert.equal(computeSource(u('https://a.com/'), 'https://www.a.com/other', 'a.com'), null);
  assert.equal(computeSource(u('https://a.com/'), 'https://blog.a.com/', 'a.com'), 'blog.a.com');
  assert.equal(computeSource(u('https://a.com/?utm_source=%20Newsletter%20'), 'https://google.com/', 'a.com'), 'Newsletter');
  assert.equal(computeSource(u('https://a.com/?utm_source='), 'https://google.com/', 'a.com'), 'google.com');
});

test('dates', () => {
  assert.equal(isValidDay('2026-02-28'), true);
  assert.equal(isValidDay('2026-02-30'), false);
  assert.equal(isValidDay('2026-2-3'), false);
  assert.equal(isValidDay(null), false);
  assert.deepEqual(daysBetween('2026-02-27', '2026-03-01'), ['2026-02-27', '2026-02-28', '2026-03-01']);
});

test('X-Tally-Now only honoured when TEST_CLOCK is exactly "1"', () => {
  const req = new Request('http://x/', { headers: { 'X-Tally-Now': '2020-01-02T03:04:05Z' } });
  const fixed = Date.parse('2020-01-02T03:04:05Z');
  assert.equal(nowMs(req, { TEST_CLOCK: '1' }), fixed);
  assert.notEqual(nowMs(req, {}), fixed);
  assert.notEqual(nowMs(req, { TEST_CLOCK: 'true' }), fixed);
  assert.notEqual(nowMs(req, { TEST_CLOCK: '0' }), fixed);
});

test('tracker is small and uses no storage or cookies', () => {
  const size = gzipSync(TRACKER_JS).length;
  assert.ok(size <= 1024, `gzipped size ${size}`);
  assert.doesNotMatch(TRACKER_JS, /cookie|localStorage|sessionStorage|indexedDB|caches/i);
});

test('tracker sends pageviews on load, pushState and popstate to its own origin', () => {
  const sent = [];
  const listeners = {};
  const location = { href: 'https://example.com/start?x=1' };
  const history = {
    pushState(state, title, url) { location.href = new URL(url, location.href).href; },
  };
  const ctx = {
    document: {
      currentScript: {
        src: 'https://tally.example.net/script.js',
        getAttribute: (n) => (n === 'data-domain' ? 'example.com' : null),
      },
      referrer: 'https://google.com/',
    },
    location,
    history,
    URL,
    JSON,
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    fetch: (url, opts) => { sent.push({ url, opts, body: JSON.parse(opts.body) }); return Promise.resolve(); },
  };
  vm.runInNewContext(TRACKER_JS, ctx);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://tally.example.net/api/event');
  assert.equal(sent[0].opts.method, 'POST');
  assert.equal(sent[0].opts.credentials, 'omit');
  assert.equal(sent[0].opts.headers, undefined, 'no custom headers, so no CORS preflight');
  assert.deepEqual(sent[0].body, { n: 'pageview', u: 'https://example.com/start?x=1', d: 'example.com', r: 'https://google.com/' });

  history.pushState({}, '', '/next');
  assert.equal(sent.length, 2);
  assert.equal(sent[1].body.u, 'https://example.com/next');

  location.href = 'https://example.com/start?x=1';
  listeners.popstate.forEach((fn) => fn());
  assert.equal(sent.length, 3);
  assert.equal(sent[2].body.u, 'https://example.com/start?x=1');
});
