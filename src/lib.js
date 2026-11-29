// Pure helpers (no Worker bindings) so they can be unit-tested in plain Node.

export const BOT_RE = /bot|crawl|spider|slurp|headless|lighthouse|curl|wget|python-requests/i;
export const DIRECT = 'Direct / None';
export const MAX_RANGE_DAYS = 3660;

export function isBot(ua) {
  return typeof ua !== 'string' || ua.trim() === '' || BOT_RE.test(ua);
}

export function parseSites(value) {
  return String(value ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function normalizeCountry(value) {
  const c = String(value ?? '').trim().toUpperCase();
  return /^[A-Z0-9]{2}$/.test(c) ? c : 'XX';
}

/** Validate a decoded event body. Returns {error} or {name, url, domain, referrer}. */
export function validateEvent(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Body must be a JSON object' };
  }
  for (const k of ['n', 'u', 'd']) {
    if (typeof body[k] !== 'string' || body[k].trim() === '') {
      return { error: `Missing or invalid field "${k}"` };
    }
  }
  let url;
  try {
    url = new URL(body.u);
  } catch {
    return { error: 'Field "u" must be an http(s) URL' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { error: 'Field "u" must be an http(s) URL' };
  }
  const referrer = typeof body.r === 'string' && body.r.trim() !== '' ? body.r.trim() : null;
  return { name: body.n.trim(), url, domain: body.d.trim().toLowerCase(), referrer };
}

/**
 * Referrer source for a pageview. Returns a string, or null when the referrer is
 * the site itself (counted as a pageview but not for any source).
 */
export function computeSource(url, referrer, domain) {
  const utm = url.searchParams.get('utm_source');
  if (utm !== null && utm.trim() !== '') return utm.trim();
  if (!referrer) return DIRECT;
  let host;
  try {
    host = new URL(referrer).hostname.toLowerCase();
  } catch {
    return DIRECT;
  }
  if (!host) return DIRECT;
  if (host === domain || host === 'www.' + domain) return null;
  return host.startsWith('www.') ? host.slice(4) : host;
}

export function isoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function isValidDay(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(s + 'T00:00:00Z');
  return !Number.isNaN(t) && isoDay(t) === s;
}

/** All days from..to inclusive (both YYYY-MM-DD). */
export function daysBetween(from, to) {
  const out = [];
  for (let t = Date.parse(from + 'T00:00:00Z'), end = Date.parse(to + 'T00:00:00Z'); t <= end; t += 86400000) {
    out.push(isoDay(t));
  }
  return out;
}

/** Current time in ms; X-Tally-Now overrides it only when TEST_CLOCK is exactly "1". */
export function nowMs(request, env) {
  if (env && env.TEST_CLOCK === '1') {
    const h = request.headers.get('X-Tally-Now');
    if (h) {
      const t = Date.parse(h.trim());
      if (!Number.isNaN(t)) return t;
    }
  }
  return Date.now();
}

export function toHex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(text) {
  return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

export function randomHex(bytes = 32) {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** Constant-time comparison of two strings (via their SHA-256 digests). */
export async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const ux = new Uint8Array(x), uy = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < ux.length; i++) diff |= ux[i] ^ uy[i];
  return diff === 0;
}
