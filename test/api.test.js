import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { startServer } from './helpers.js';

const KEY = 'test-secret-key';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130 Safari/537.36';
let srv;

before(async () => {
  srv = await startServer({ sites: 'example.com,shop.example.org', key: KEY });
});
after(async () => { await srv?.close(); });

function send(body, { ip = '1.1.1.1', ua = UA, country, now, contentType = 'text/plain', raw } = {}) {
  const headers = { 'Content-Type': contentType, 'CF-Connecting-IP': ip };
  if (ua !== null) headers['User-Agent'] = ua;
  if (country) headers['CF-IPCountry'] = country;
  if (now) headers['X-Tally-Now'] = now;
  return fetch(srv.base + '/api/event', { method: 'POST', headers, body: raw ?? JSON.stringify(body) });
}
const pv = (u, r = null, d = 'example.com') => ({ n: 'pageview', u, d, r });

async function stats(qs, key = KEY) {
  const headers = key === null ? {} : { Authorization: `Bearer ${key}` };
  const r = await fetch(`${srv.base}/api/stats?${qs}`, { headers });
  return { status: r.status, body: await r.json() };
}

function assertNoCookie(res) {
  assert.equal(res.headers.get('set-cookie'), null);
}

test('serves the tracker', async () => {
  const r = await fetch(srv.base + '/script.js');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /javascript/);
  assertNoCookie(r);
  const js = await r.text();
  assert.ok(gzipSync(js).length <= 1024);
});

test('event validation', async () => {
  for (const raw of ['not json', '', '[]', '42', JSON.stringify({ u: 'https://example.com/', d: 'example.com' }),
    JSON.stringify({ n: 'pageview', d: 'example.com' }), JSON.stringify({ n: 'pageview', u: 'https://example.com/' }),
    JSON.stringify(pv('mailto:x@example.com')), JSON.stringify(pv('/relative'))]) {
    const r = await send(null, { raw });
    assert.equal(r.status, 400, raw);
    assert.equal(typeof (await r.json()).error, 'string');
  }
  const ok = await send(pv('https://example.com/'), { contentType: 'application/json', now: '2025-12-31T12:00:00Z' });
  assert.equal(ok.status, 202);
  assert.equal(ok.headers.get('access-control-allow-origin'), '*');
  assertNoCookie(ok);
  const pre = await fetch(srv.base + '/api/event', {
    method: 'OPTIONS',
    headers: { Origin: 'https://example.com', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
  });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), '*');
});

test('counting rules end to end', async () => {
  const D1 = '2026-03-01T10:00:00Z';
  const D2 = '2026-03-02T23:59:59Z';
  const results = await Promise.all([
    // Visitor A (1.1.1.1), DE: three pageviews on day 1.
    send(pv('https://example.com/?utm_source=%20Newsletter%20', 'https://google.com/'), { now: D1, country: 'de' }),
    send(pv('https://example.com/pricing?secret=1#frag', 'https://example.com/'), { now: D1, country: 'DE' }),
    send(pv('https://example.com/pricing', 'https://www.example.com/'), { now: D1, country: 'DE' }),
    // Visitor B (2.2.2.2), no country header: from Google.
    send(pv('https://example.com/pricing', 'https://www.Google.com/search?q=a'), { ip: '2.2.2.2', now: D1 }),
    // Visitor C: same IP as A but different UA -> different visitor. Direct.
    send(pv('https://example.com/about'), { ua: UA + ' Edg/130', now: D1, country: 'US' }),
    // Bots and unknown sites: accepted but not counted.
    send(pv('https://example.com/'), { ua: 'Googlebot/2.1', now: D1 }),
    send(pv('https://example.com/'), { ua: 'curl/8.4', now: D1 }),
    send(pv('https://example.com/'), { ua: '', now: D1 }),
    send(pv('https://other.com/', null, 'other.com'), { now: D1 }),
    send({ n: 'signup', u: 'https://example.com/', d: 'example.com' }, { now: D1 }),
    // Other site.
    send(pv('https://shop.example.org/cart', null, 'shop.example.org'), { now: D1 }),
  ]);
  for (const r of results) assert.equal(r.status, 202);
  // Visitor A again on day 2: a new daily salt makes it a new visitor.
  assert.equal((await send(pv('https://example.com/pricing', 'https://news.ycombinator.com/'), { now: D2, country: 'DE' })).status, 202);

  const { status, body } = await stats('site=example.com&from=2026-02-28&to=2026-03-03');
  assert.equal(status, 200);
  assert.equal(body.site, 'example.com');
  assert.equal(body.from, '2026-02-28');
  assert.equal(body.to, '2026-03-03');
  assert.equal(body.pageviews, 6);
  assert.equal(body.visitors, 4);
  assert.deepEqual(body.daily, [
    { date: '2026-02-28', pageviews: 0, visitors: 0 },
    { date: '2026-03-01', pageviews: 5, visitors: 3 },
    { date: '2026-03-02', pageviews: 1, visitors: 1 },
    { date: '2026-03-03', pageviews: 0, visitors: 0 },
  ]);
  assert.deepEqual(body.pages, [
    { path: '/pricing', pageviews: 4, visitors: 3 },
    { path: '/', pageviews: 1, visitors: 1 },
    { path: '/about', pageviews: 1, visitors: 1 },
  ]);
  assert.deepEqual(body.referrers, [
    { source: 'Direct / None', visitors: 1 },
    { source: 'Newsletter', visitors: 1 },
    { source: 'google.com', visitors: 1 },
    { source: 'news.ycombinator.com', visitors: 1 },
  ]);
  assert.deepEqual(body.countries, [
    { country: 'DE', visitors: 2 },
    { country: 'US', visitors: 1 },
    { country: 'XX', visitors: 1 },
  ]);

  const day1 = await stats('site=example.com&from=2026-03-01&to=2026-03-01');
  assert.equal(day1.body.visitors, 3);
  assert.equal(day1.body.daily.length, 1);

  const shop = await stats('site=shop.example.org&from=2026-03-01&to=2026-03-01');
  assert.equal(shop.body.pageviews, 1);
  assert.deepEqual(shop.body.pages, [{ path: '/cart', pageviews: 1, visitors: 1 }]);
});

test('stats API errors', async () => {
  const qs = 'site=example.com&from=2026-03-01&to=2026-03-02';
  for (const key of [null, 'wrong']) {
    const r = await stats(qs, key);
    assert.equal(r.status, 401);
    assert.equal(typeof r.body.error, 'string');
  }
  const r404 = await stats('site=other.com&from=2026-03-01&to=2026-03-02');
  assert.equal(r404.status, 404);
  assert.equal(typeof r404.body.error, 'string');
  for (const q of ['site=example.com&to=2026-03-02', 'site=example.com&from=2026-03-01',
    'site=example.com&from=2026-13-01&to=2026-03-02', 'site=example.com&from=yesterday&to=2026-03-02',
    'site=example.com&from=2026-03-05&to=2026-03-02']) {
    const r = await stats(q);
    assert.equal(r.status, 400, q);
    assert.equal(typeof r.body.error, 'string');
  }
});

test('lists are capped at 50 rows', async () => {
  const now = '2026-04-01T12:00:00Z';
  await Promise.all(Array.from({ length: 60 }, (_, i) =>
    send(pv(`https://example.com/p${String(i).padStart(2, '0')}`, `https://ref${i}.test/`), { now, ip: `10.0.0.${i}` })));
  const { body } = await stats('site=example.com&from=2026-04-01&to=2026-04-01');
  assert.equal(body.pageviews, 60);
  assert.equal(body.pages.length, 50);
  assert.equal(body.referrers.length, 50);
  assert.equal(body.pages[0].path, '/p00');
});

test('dashboard is served without cookies and with the test ids', async () => {
  const r = await fetch(srv.base + '/dashboard');
  assert.equal(r.status, 200);
  assertNoCookie(r);
  const html = await r.text();
  for (const id of ['dashboard-key', 'dashboard-open', 'site-select', 'range-from', 'range-to', 'total-pageviews', 'total-visitors']) {
    assert.ok(html.includes(`data-testid="${id}"`), id);
  }
  const js = await (await fetch(srv.base + '/dashboard.js')).text();
  assert.doesNotMatch(js, /innerHTML|cookie|localStorage|sessionStorage|indexedDB/);
  const sites = await fetch(srv.base + '/api/sites', { headers: { Authorization: `Bearer ${KEY}` } });
  assert.deepEqual(await sites.json(), { sites: ['example.com', 'shop.example.org'] });
  assert.equal((await fetch(srv.base + '/api/sites')).status, 401);
});
