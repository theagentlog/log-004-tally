import {
  MAX_RANGE_DAYS, computeSource, daysBetween, isBot, isValidDay, isoDay, normalizeCountry,
  nowMs, parseSites, randomHex, safeEqual, sha256Hex, validateEvent,
} from './lib.js';
import { TRACKER_JS } from './tracker.js';
import { DASHBOARD_HTML, DASHBOARD_JS } from './dashboard.js';

const MAX_BODY_BYTES = 16 * 1024;
const LIST_LIMIT = 50;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function respond(body, status, headers = {}) {
  return new Response(body, { status, headers: { ...BASE_HEADERS, ...headers } });
}

function json(data, status = 200, headers = {}) {
  return respond(JSON.stringify(data), status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
}

const error = (message, status, headers) => json({ error: message }, status, headers);

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (err) {
      console.error(err);
      return error('Internal error', 500);
    }
  },
};

async function route(request, env) {
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method;
  const isGet = method === 'GET' || method === 'HEAD';

  if (pathname === '/api/event') {
    if (method === 'OPTIONS') return respond(null, 204, CORS);
    if (method === 'POST') return handleEvent(request, env);
    return error('Method not allowed', 405, { ...CORS, Allow: 'POST, OPTIONS' });
  }
  if (!isGet) return error('Method not allowed', 405, { Allow: 'GET, HEAD' });

  switch (pathname) {
    case '/script.js':
      return respond(TRACKER_JS, 200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
        'Access-Control-Allow-Origin': '*',
        'Cross-Origin-Resource-Policy': 'cross-origin',
      });
    case '/api/stats':
      return handleStats(request, env, url);
    case '/api/sites':
      if (!(await authorized(request, env))) return error('Missing or wrong dashboard key', 401);
      return json({ sites: parseSites(env.SITES) });
    case '/dashboard':
    case '/dashboard/':
      return respond(DASHBOARD_HTML, 200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy':
          "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        'X-Frame-Options': 'DENY',
      });
    case '/dashboard.js':
      return respond(DASHBOARD_JS, 200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      });
    case '/':
      return respond(null, 302, { Location: '/dashboard' });
    default:
      return error('Not found', 404);
  }
}

async function handleEvent(request, env) {
  const accepted = () => json({ ok: true }, 202, CORS);

  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > MAX_BODY_BYTES) return error('Body too large', 400, CORS);
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return error('Body too large', 400, CORS);

  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return error('Body must be valid JSON', 400, CORS);
  }
  const ev = validateEvent(body);
  if (ev.error) return error(ev.error, 400, CORS);

  // Accepted but not counted: unknown site, non-pageview events, bots.
  if (ev.name !== 'pageview') return accepted();
  if (!parseSites(env.SITES).includes(ev.domain)) return accepted();
  const ua = request.headers.get('User-Agent') || '';
  if (isBot(ua)) return accepted();

  const ip = request.headers.get('CF-Connecting-IP') || '';
  const country = normalizeCountry(request.headers.get('CF-IPCountry'));
  const day = isoDay(nowMs(request, env));
  const salt = await dailySalt(env.DB, day);
  // The IP and User-Agent only ever exist in memory, mixed with the daily salt.
  const visitor = await sha256Hex(salt + ev.domain + ip + ua);
  const source = computeSource(ev.url, ev.referrer, ev.domain);

  await env.DB.prepare(
    'INSERT INTO pageviews (site, day, path, source, country, visitor) VALUES (?, ?, ?, ?, ?, ?)',
  ).bind(ev.domain, day, ev.url.pathname, source, country, visitor).run();

  return accepted();
}

/** Get (or create) the salt for a UTC day and delete salts of days that are over. */
async function dailySalt(db, day) {
  const results = await db.batch([
    db.prepare('DELETE FROM salts WHERE day < ?').bind(day),
    db.prepare('INSERT OR IGNORE INTO salts (day, salt) VALUES (?, ?)').bind(day, randomHex(32)),
    db.prepare('SELECT salt FROM salts WHERE day = ?').bind(day),
  ]);
  return results[2].results[0].salt;
}

async function authorized(request, env) {
  const expected = env.DASHBOARD_KEY;
  if (typeof expected !== 'string' || expected === '') return false;
  const header = request.headers.get('Authorization') || '';
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!m) return false;
  return safeEqual(m[1], expected);
}

async function handleStats(request, env, url) {
  if (!(await authorized(request, env))) return error('Missing or wrong dashboard key', 401);

  const site = (url.searchParams.get('site') || '').trim().toLowerCase();
  if (!site || !parseSites(env.SITES).includes(site)) return error('Unknown site', 404);

  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  if (!isValidDay(from)) return error('Missing or invalid "from" date (YYYY-MM-DD)', 400);
  if (!isValidDay(to)) return error('Missing or invalid "to" date (YYYY-MM-DD)', 400);
  if (from > to) return error('"from" must not be after "to"', 400);
  const days = daysBetween(from, to);
  if (days.length > MAX_RANGE_DAYS) return error(`Date range is limited to ${MAX_RANGE_DAYS} days`, 400);

  const db = env.DB;
  const where = 'site = ?1 AND day BETWEEN ?2 AND ?3';
  const q = (sql) => db.prepare(sql).bind(site, from, to);
  const [totals, daily, pages, referrers, countries] = await db.batch([
    q(`SELECT COUNT(*) AS pageviews, COUNT(DISTINCT visitor) AS visitors FROM pageviews WHERE ${where}`),
    q(`SELECT day, COUNT(*) AS pageviews, COUNT(DISTINCT visitor) AS visitors FROM pageviews WHERE ${where} GROUP BY day`),
    q(`SELECT path, COUNT(*) AS pageviews, COUNT(DISTINCT visitor) AS visitors FROM pageviews WHERE ${where}
       GROUP BY path ORDER BY pageviews DESC, path ASC LIMIT ${LIST_LIMIT}`),
    q(`SELECT source, COUNT(DISTINCT visitor) AS visitors FROM pageviews WHERE ${where} AND source IS NOT NULL
       GROUP BY source ORDER BY visitors DESC, source ASC LIMIT ${LIST_LIMIT}`),
    q(`SELECT country, COUNT(DISTINCT visitor) AS visitors FROM pageviews WHERE ${where}
       GROUP BY country ORDER BY visitors DESC, country ASC LIMIT ${LIST_LIMIT}`),
  ]);

  const byDay = new Map(daily.results.map((r) => [r.day, r]));
  const t = totals.results[0] || {};
  return json({
    site,
    from,
    to,
    pageviews: t.pageviews || 0,
    visitors: t.visitors || 0,
    daily: days.map((date) => {
      const r = byDay.get(date);
      return { date, pageviews: r ? r.pageviews : 0, visitors: r ? r.visitors : 0 };
    }),
    pages: pages.results.map((r) => ({ path: r.path, pageviews: r.pageviews, visitors: r.visitors })),
    referrers: referrers.results.map((r) => ({ source: r.source, visitors: r.visitors })),
    countries: countries.results.map((r) => ({ country: r.country, visitors: r.visitors })),
  });
}
