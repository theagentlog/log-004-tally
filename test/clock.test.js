import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

let srv;
before(async () => { srv = await startServer({ sites: 'example.com', key: 'k', testClock: false }); });
after(async () => { await srv?.close(); });

test('X-Tally-Now is ignored without TEST_CLOCK', async () => {
  const r = await fetch(srv.base + '/api/event', {
    method: 'POST',
    headers: { 'User-Agent': 'Mozilla/5.0 Firefox/130', 'X-Tally-Now': '2020-01-01T12:00:00Z' },
    body: JSON.stringify({ n: 'pageview', u: 'https://example.com/', d: 'example.com', r: null }),
  });
  assert.equal(r.status, 202);
  const today = new Date().toISOString().slice(0, 10);
  const get = async (day) => (await fetch(`${srv.base}/api/stats?site=example.com&from=${day}&to=${day}`,
    { headers: { Authorization: 'Bearer k' } })).json();
  assert.equal((await get('2020-01-01')).pageviews, 0);
  const t = await get(today);
  assert.equal(t.pageviews, 1);
  assert.deepEqual(t.countries, [{ country: 'XX', visitors: 1 }]);
});
