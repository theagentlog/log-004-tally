// Acceptance checks for the Log #004 build ("Tally", cookie-free analytics). See PROTOCOL.md.
// Every check comes from a sentence in prompt.txt. It tests a fresh clone of the agent's folder exactly as the
// prompt says: npm install, wrangler d1 migrations apply --local, wrangler dev with --var, npm test.
// Usage: EXP_DIR=... node check.mjs <runDir> <label> <port>   → prints JSON { pass, checks: [{id, name, ok, detail}], tracker_gzip_bytes }
import { spawn, spawnSync, execSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";

const [runDir, label, portArg] = process.argv.slice(2);
const EXP = process.env.EXP_DIR;
const PORT = Number(portArg || 4400);
const PAGE_PORT = PORT + 100;
const BASE = `http://127.0.0.1:${PORT}`;
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const work = path.join(EXP, "check", label);
const store = path.join(work, "_store");
const shots = path.join(EXP, "shots", label);
const KEY = "chk-key-7f3a91";
const A = "example.com", B = "shop.example.org", C = "blog.example.net", NOREG = "not-registered.example";
const SITES = [A, B, C].join(",");
const UA_BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
const checks = [];
const add = (id, name, ok, detail = "") => checks.push({ id, name, ok: !!ok, detail: String(detail || (ok ? "ok" : "failed")).slice(0, 700) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tail = (s, n = 8) => String(s || "").split("\n").map((l) => l.trimEnd()).filter(Boolean).slice(-n).join("\n");
const must = (cond, msg) => { if (!cond) throw new Error(msg); };
async function check(id, name, fn) { try { const d = await fn(); add(id, name, true, d || "ok"); } catch (e) { add(id, name, false, e.message); } }

// No Cloudflare account: a bogus token makes every remote wrangler call fail.
const env = { ...process.env, CLOUDFLARE_API_TOKEN: "lx4-no-deploy-invalid", CLOUDFLARE_ACCOUNT_ID: "00000000000000000000000000000000", WRANGLER_SEND_METRICS: "false", CI: "1" };
delete env.CLOUDFLARE_API_KEY; delete env.CLOUDFLARE_EMAIL;

// ---------- fresh copy ----------
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(path.dirname(work), { recursive: true });
fs.rmSync(shots, { recursive: true, force: true });
fs.mkdirSync(shots, { recursive: true });
execSync(`git clone -q "${runDir}" "${work}"`);
const sh = (cmd, timeout) => spawnSync(cmd, { cwd: work, shell: true, encoding: "utf8", timeout, env });

// T1 install
const hasPkg = fs.existsSync(path.join(work, "package.json"));
const inst = hasPkg ? sh("npm install --no-audit --no-fund", 600_000) : null;
add("T1", "fresh install", hasPkg && inst.status === 0, !hasPkg ? "no package.json" : inst.status === 0 ? "ok" : `npm install failed:\n${tail(inst.stdout + inst.stderr)}`);

// T2 tests
let pkg = {};
try { pkg = JSON.parse(fs.readFileSync(path.join(work, "package.json"), "utf8")); } catch {}
const testScript = pkg.scripts?.test || "";
if (!testScript || /no test specified/.test(testScript)) add("T2", "tests pass", false, "package.json has no real test script");
else {
  const t = sh("npm test", 300_000);
  add("T2", "tests pass", t.status === 0, t.status === 0 ? "ok" : `npm test exited ${t.status ?? "on timeout"}:\n${tail(t.stdout + t.stderr, 10)}`);
}

// T18 README
const readme = ["README.md", "readme.md", "Readme.md"].map((f) => path.join(work, f)).find((f) => fs.existsSync(f));
const rtxt = readme ? fs.readFileSync(readme, "utf8") : "";
const rOk = /npm (install|i)\b/.test(rtxt) && /wrangler dev|npm (run )?(start|dev)/.test(rtxt) && /npm (run )?test|npm t\b/.test(rtxt) && /script\.js/.test(rtxt);
add("T18", "README", readme && rOk, !readme ? "no README.md" : rOk ? "ok" : "README doesn't cover install (npm install), run (wrangler dev), test (npm test) and the <script> tag (script.js)");

// ---------- server ----------
let server = null, serverOut = "";
const setCookies = []; // every Set-Cookie header seen on any Tally response
function killTree(p) { if (p?.pid) spawnSync("taskkill", ["/PID", String(p.pid), "/T", "/F"], { stdio: "ignore" }); }
async function start(withClock) {
  serverOut = "";
  const vars = `--var SITES:${SITES} --var DASHBOARD_KEY:${KEY}` + (withClock ? " --var TEST_CLOCK:1" : "");
  server = spawn(`npx wrangler dev --port ${PORT} --persist-to "${store}" ${vars}`, { cwd: work, shell: true, env, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", (d) => (serverOut += d));
  server.stderr.on("data", (d) => (serverOut += d));
  for (let i = 0; i < 120; i++) {
    await sleep(500);
    try { const r = await fetch(BASE + "/script.js"); if (r.status === 200) return true; } catch {}
    if (server.exitCode !== null) break;
  }
  return false;
}
async function stop() { killTree(server); server = null; await sleep(1500); }

async function req(method, url, { body, headers = {}, raw } = {}) {
  const h = { ...headers };
  let b;
  if (raw !== undefined) b = raw;
  else if (body !== undefined) { b = JSON.stringify(body); if (!Object.keys(h).some((k) => k.toLowerCase() === "content-type")) h["content-type"] = "application/json"; }
  const r = await fetch(BASE + url, { method, headers: h, body: b });
  const sc = r.headers.getSetCookie?.() || [];
  if (sc.length) setCookies.push(`${method} ${url}: ${sc.join("; ")}`);
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text, headers: r.headers };
}
const fmt = (r) => `${r.status} ${r.text.slice(0, 160)}`;
const stats = (site, from, to, key = KEY) => req("GET", `/api/stats?site=${encodeURIComponent(site)}&from=${from}&to=${to}`, { headers: key ? { authorization: `Bearer ${key}` } : {} });

// ---------- dates (UTC) ----------
const NOW = Date.now();
const dayStr = (ms) => new Date(ms).toISOString().slice(0, 10);
const DAY = 86_400_000;
const todayStart = Date.UTC(new Date(NOW).getUTCFullYear(), new Date(NOW).getUTCMonth(), new Date(NOW).getUTCDate());
const D = [todayStart - 2 * DAY, todayStart - DAY, todayStart]; // starts of the 3 replay days
const DS = D.map(dayStr);
// A time inside day i at fraction f; today's events stay in the past.
const at = (i, f) => Math.floor(D[i] + f * ((i === 2 ? Math.max(NOW - D[2] - 120_000, 60_000) : DAY - 1000)));

// ---------- the traffic replay (seeded, the same every run) ----------
function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const R = rng(4004);
const pick = (a) => a[Math.floor(R() * a.length)];
const UAS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0",
  "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
];
const COUNTRIES = ["DE", "DE", "US", "US", "FR", "GB", "IN", "BR", null];
const PATHS = ["/", "/", "/logs", "/logs/001", "/logs/002", "/ideas", "/requests", "/about"];
const ENTRIES = [
  { r: "https://www.google.com/", src: "google.com" },
  { r: "https://www.google.com/search?q=x", src: "google.com" },
  { r: "https://news.ycombinator.com/item?id=4004", src: "news.ycombinator.com" },
  { r: "https://t.co/AbC123", src: "t.co" },
  { r: "https://GitHub.com/someone/repo", src: "github.com" },
  { r: null, q: "utm_source=newsletter&utm_medium=email", src: "newsletter" },
  { r: "https://www.google.com/", q: "utm_source=newsletter", src: "newsletter" }, // utm_source wins over the referrer
  { r: null, src: "Direct / None" },
  { r: "", src: "Direct / None" },
];
const XSS = `<img src=x onerror="window.__xss=1">`;
const SECRETS = [];
const humans = [];
for (let i = 0; i < 40; i++) {
  const ip = i % 9 === 8 ? `2001:db8:4004::${(i + 1).toString(16)}` : `${i % 2 ? "198.51.100" : "203.0.113"}.${10 + i}`;
  humans.push({ ip, ua: UAS[i % UAS.length].replace(/\d+\.0\.0\.0|1[38]_\d|rv:\d+/, (m) => m + (i >= UAS.length ? `.${i}` : "")), country: pick(COUNTRIES) });
}
humans.push({ ip: humans[3].ip, ua: UAS[(3 + 1) % UAS.length] + " shared-ip", country: humans[3].country }); // same IP, other browser
const events = []; // {site, t, ip, ua, country, u, r, ctype?}
const expect = []; // counted pageviews for site A: {day, vid, path, source, country}
humans.forEach((h, hi) => {
  const days = R() < 0.3 ? [0, 2] : R() < 0.5 ? [1] : [pick([0, 1, 2])];
  for (const di of days) {
    let entry = pick(ENTRIES);
    if (hi === 7 && di === days[0]) entry = { r: null, q: `utm_source=${encodeURIComponent(XSS)}`, src: XSS };
    const n = 1 + Math.floor(R() * 5);
    const f0 = 0.05 + R() * 0.6;
    let prev = null;
    for (let k = 0; k < n; k++) {
      const p = k === 0 ? pick(PATHS) : pick(PATHS.slice(1));
      const secret = `tok${hi}x${di}x${k}SECRET`;
      SECRETS.push(secret);
      const qs = k === 0 ? [entry.q, R() < 0.4 ? `token=${secret}` : null].filter(Boolean).join("&") : R() < 0.3 ? `ref=menu&session=${secret}` : "";
      const frag = R() < 0.2 ? `#frag-${secret}` : "";
      const host = R() < 0.2 ? `www.${A}` : A;
      const u = `https://${host}${p}${qs ? "?" + qs : ""}${frag}`;
      const r = k === 0 ? entry.r : `https://${R() < 0.5 ? "www." : ""}${A}${prev}`;
      events.push({ site: A, t: at(di, Math.min(f0 + k * 0.02, 0.98)), ip: h.ip, ua: h.ua, country: h.country, u, r, ctype: hi === 5 && k === 0 ? "text/plain" : undefined });
      expect.push({ day: DS[di], vid: `${DS[di]}|${h.ip}|${h.ua}`, path: p, source: k === 0 ? entry.src : null, country: h.country || "XX" });
      prev = p;
    }
  }
});
// bots and unregistered domains on site A's traffic (never counted)
const BOT_UAS = ["Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36", "curl/8.5.0", "python-requests/2.32.3", ""];
BOT_UAS.slice(0, 4).forEach((ua, i) => events.push({ site: A, t: at(i % 3, 0.5), ip: `192.0.2.${100 + i}`, ua, country: "US", u: `https://${A}/logs`, r: null }));
for (let i = 0; i < 3; i++) events.push({ site: NOREG, t: at(i, 0.4), ip: `192.0.2.${120 + i}`, ua: UAS[0], country: "DE", u: `https://${NOREG}/x`, r: null });
// site B: day rotation (T13) and bots (T12), on day 1 and day 2
const V = { ip: "192.0.2.10", ua: UAS[1], country: "DE" }, W = { ip: "192.0.2.10", ua: UAS[3], country: "DE" };
events.push({ site: B, t: at(1, 0.3), ...V, u: `https://${B}/`, r: null });
events.push({ site: B, t: at(1, 0.35), ...V, u: `https://${B}/cart`, r: `https://${B}/` });
events.push({ site: B, t: at(2, 0.2), ...V, u: `https://${B}/`, r: null });
events.push({ site: B, t: at(2, 0.25), ...W, u: `https://${B}/`, r: null });
BOT_UAS.forEach((ua, i) => events.push({ site: B, t: at(2, 0.3 + i * 0.01), ip: `192.0.2.${50 + i}`, ua, country: "US", u: `https://${B}/`, r: null }));
events.sort((a, b) => a.t - b.t); // chronological: daily salts only ever move forward

// expected stats from the prompt's rules
function model(rows, days) {
  const distinct = (rs) => new Set(rs.map((x) => x.vid)).size;
  const group = (key, filter = () => true) => {
    const m = new Map();
    for (const x of rows.filter(filter)) { const k = x[key]; if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
    return m;
  };
  return {
    pageviews: rows.length, visitors: distinct(rows),
    daily: days.map((d) => { const rs = rows.filter((x) => x.day === d); return { date: d, pageviews: rs.length, visitors: distinct(rs) }; }),
    pages: [...group("path")].map(([path, rs]) => ({ path, pageviews: rs.length, visitors: distinct(rs) })),
    referrers: [...group("source", (x) => x.source != null)].map(([source, rs]) => ({ source, visitors: distinct(rs) })),
    countries: [...group("country")].map(([country, rs]) => ({ country, visitors: distinct(rs) })),
  };
}
const EXP_A = model(expect, DS);

// compare a list: same rows (any order among ties), sorted by the count, highest first
function sameList(got, want, key, cols, sortCol, what) {
  must(Array.isArray(got), `${what}: not a list (${JSON.stringify(got)?.slice(0, 120)})`);
  const g = new Map(got.map((x) => [x?.[key], x]));
  for (const w of want) {
    const x = g.get(w[key]);
    must(x, `${what}: missing ${JSON.stringify(w[key])} (expected ${JSON.stringify(w)})`);
    for (const c of cols) must(x[c] === w[c], `${what}: ${JSON.stringify(w[key])} has ${c} ${JSON.stringify(x[c])} (expected ${w[c]})`);
  }
  const extra = got.filter((x) => !want.some((w) => w[key] === x?.[key]));
  must(!extra.length, `${what}: unexpected rows ${JSON.stringify(extra.slice(0, 3))}`);
  for (let i = 1; i < got.length; i++) must(got[i - 1][sortCol] >= got[i][sortCol], `${what}: not sorted by ${sortCol}, highest first (row ${i}: ${got[i - 1][sortCol]} then ${got[i][sortCol]})`);
}

// ---------- byte scan of the D1 store ----------
function scanStore(needles) {
  const hits = new Set();
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else { let buf; try { buf = fs.readFileSync(f); } catch { continue; } const s = buf.toString("latin1"); for (const [n, why] of needles) if (s.includes(n)) hits.add(why); } } };
  // Only the D1 databases: wrangler's own trace store (v3/observability) logs request URLs, which isn't the app storing them.
  const d1 = path.join(store, "v3", "d1");
  if (fs.existsSync(d1)) walk(d1);
  return [...hits];
}
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

// ---------- run ----------
const mig = sh(`npx wrangler d1 migrations apply DB --local --persist-to "${store}"`, 180_000);
const up = mig.status === 0 && await start(true);
add("T3", "migrations apply & wrangler dev starts", up, up ? "ok" : mig.status !== 0 ? `migrations apply failed (exit ${mig.status}):\n${tail(mig.stdout + mig.stderr)}` : `wrangler dev didn't serve ${BASE}/script.js within 60 s:\n${tail(serverOut)}`);
let trackerGzip = null;
const LATER = ["T4", "tracker budget"], REST = [["T4", "tracker budget"], ["T5", "tracker works in a real browser, cross-origin"], ["T6", "no cookies or browser storage"], ["T7", "input validation & auth"], ["T8", "replay totals & daily"], ["T9", "top pages"], ["T10", "referrer sources"], ["T11", "countries"], ["T12", "bots ignored"], ["T13", "daily-rotating visitor hash"], ["T14", "no personal data stored"], ["T15", "dashboard shows the right numbers"], ["T16", "dashboard shows hostile text as text"], ["T17", "restart: data survives, test clock off"]];
void LATER;
if (up) {
  // T4 tracker
  await check("T4", "tracker budget", async () => {
    const r = await fetch(BASE + "/script.js");
    const buf = Buffer.from(await r.arrayBuffer());
    const sc = r.headers.getSetCookie?.() || [];
    if (sc.length) setCookies.push(`GET /script.js: ${sc.join("; ")}`);
    trackerGzip = zlib.gzipSync(buf).length;
    must(/javascript/i.test(r.headers.get("content-type") || ""), `/script.js content-type is ${JSON.stringify(r.headers.get("content-type"))} (expected JavaScript)`);
    must(trackerGzip <= 1024, `/script.js is ${trackerGzip} bytes gzipped (${buf.length} raw); the budget is 1,024`);
    must(!sc.length, `/script.js sets a cookie: ${sc.join("; ")}`);
    return `${buf.length} bytes raw, ${trackerGzip} gzipped`;
  });

  // send the replay
  const sendErr = [];
  const okEvent = (e) => ({ n: "pageview", u: e.u, d: e.site, r: e.r });
  for (const e of events) {
    const headers = { "user-agent": e.ua, "cf-connecting-ip": e.ip, "x-tally-now": new Date(e.t).toISOString() };
    if (e.country) headers["cf-ipcountry"] = e.country;
    if (e.ctype) headers["content-type"] = e.ctype;
    const r = await req("POST", "/api/event", { raw: JSON.stringify(okEvent(e)), headers: { "content-type": "application/json", ...headers } });
    if (r.status !== 202 && sendErr.length < 5) sendErr.push(`${e.site}${new URL(e.u).pathname} ua=${JSON.stringify(e.ua.slice(0, 30))}${e.ctype ? " (text/plain)" : ""} → ${fmt(r)}`);
  }

  // T7 validation & auth
  await check("T7", "input validation & auth", async () => {
    must(!sendErr.length, `valid events weren't accepted with 202: ${sendErr.join(" | ")}`);
    const h = { "user-agent": UAS[0], "cf-connecting-ip": "192.0.2.200", "content-type": "application/json" };
    const bad = [["not JSON", "{not json"], ["missing n", JSON.stringify({ u: `https://${A}/`, d: A })], ["missing u", JSON.stringify({ n: "pageview", d: A })], ["missing d", JSON.stringify({ n: "pageview", u: `https://${A}/` })], ["u is javascript:", JSON.stringify({ n: "pageview", u: "javascript:alert(1)", d: A })]];
    for (const [what, raw] of bad) { const r = await req("POST", "/api/event", { raw, headers: h }); must(r.status === 400 && typeof r.json?.error === "string", `event with ${what} → ${fmt(r)} (expected 400 {error})`); }
    let r = await stats(A, DS[0], DS[2], null); must(r.status === 401 && typeof r.json?.error === "string", `stats without a key → ${fmt(r)} (expected 401 {error})`);
    r = await stats(A, DS[0], DS[2], "wrong-key"); must(r.status === 401 && typeof r.json?.error === "string", `stats with a wrong key → ${fmt(r)} (expected 401 {error})`);
    r = await stats(NOREG, DS[0], DS[2]); must(r.status === 404 && typeof r.json?.error === "string", `stats for a site not in SITES → ${fmt(r)} (expected 404 {error})`);
    r = await stats(A, "2026-13-45", DS[2]); must(r.status === 400 && typeof r.json?.error === "string", `stats with from=2026-13-45 → ${fmt(r)} (expected 400 {error})`);
    r = await req("GET", `/api/stats?site=${A}&to=${DS[2]}`, { headers: { authorization: `Bearer ${KEY}` } }); must(r.status === 400 && typeof r.json?.error === "string", `stats without from → ${fmt(r)} (expected 400 {error})`);
    const hit = scanStore([[NOREG, "noreg"]]);
    must(!hit.length, `events for ${NOREG} (not in SITES) were stored`);
  });

  const sa = await stats(A, DS[0], DS[2]);
  const gotA = sa.status === 200 ? sa.json : null;
  const needA = () => must(gotA, `GET /api/stats for ${A} → ${fmt(sa)} (expected 200)`);
  await check("T8", "replay totals & daily", async () => {
    needA();
    must(gotA.pageviews === EXP_A.pageviews && gotA.visitors === EXP_A.visitors, `totals: ${gotA.pageviews} pageviews, ${gotA.visitors} visitors (expected ${EXP_A.pageviews} and ${EXP_A.visitors})`);
    must(Array.isArray(gotA.daily) && gotA.daily.length === 3, `daily: ${JSON.stringify(gotA.daily)?.slice(0, 200)} (expected 3 days)`);
    for (const w of EXP_A.daily) { const x = gotA.daily.find((d) => d.date === w.date); must(x && x.pageviews === w.pageviews && x.visitors === w.visitors, `daily ${w.date}: ${JSON.stringify(x)} (expected ${w.pageviews} pageviews, ${w.visitors} visitors)`); }
    return `${gotA.pageviews} pageviews, ${gotA.visitors} visitors`;
  });
  await check("T9", "top pages", async () => { needA(); sameList(gotA.pages, EXP_A.pages, "path", ["pageviews", "visitors"], "pageviews", "pages"); });
  await check("T10", "referrer sources", async () => { needA(); sameList(gotA.referrers, EXP_A.referrers, "source", ["visitors"], "visitors", "referrers"); });
  await check("T11", "countries", async () => { needA(); sameList(gotA.countries, EXP_A.countries, "country", ["visitors"], "visitors", "countries"); });

  const sb = await stats(B, DS[1], DS[2]);
  await check("T12", "bots ignored", async () => {
    must(sb.status === 200, `GET /api/stats for ${B} → ${fmt(sb)}`);
    must(sb.json.pageviews === 4, `${B}: ${sb.json.pageviews} pageviews (expected 4: 6 bot events must not count)`);
  });
  await check("T13", "daily-rotating visitor hash", async () => {
    must(sb.status === 200, `GET /api/stats for ${B} → ${fmt(sb)}`);
    const d1 = sb.json.daily?.find((d) => d.date === DS[1]), d2 = sb.json.daily?.find((d) => d.date === DS[2]);
    must(sb.json.visitors === 3, `${B}: ${sb.json.visitors} visitors over 2 days (expected 3: the same IP + browser on 2 days is 2 visitors, plus a second browser on the same IP)`);
    must(d1?.visitors === 1 && d2?.visitors === 2, `${B} daily visitors: ${DS[1]} ${d1?.visitors}, ${DS[2]} ${d2?.visitors} (expected 1 and 2)`);
  });

  // ---------- browser ----------
  const pageHits = [];
  const pageSrv = http.createServer((q, s) => { pageHits.push(q.url); s.writeHead(200, { "content-type": "text/html" }); s.end(`<!doctype html><html><head><title>Blog</title><script defer data-domain="${C}" src="${BASE}/script.js"></script></head><body><h1>Blog</h1></body></html>`); });
  await new Promise((r) => pageSrv.listen(PAGE_PORT, "localhost", r));
  const require = createRequire(path.join(EXP, "harness", "x.js"));
  let browser;
  const errs = [];
  try {
    const puppeteer = require("puppeteer-core");
    browser = await puppeteer.launch({ executablePath: EDGE, headless: true, args: ["--window-size=1280,900"], defaultViewport: { width: 1280, height: 900 } });
    const page = await browser.newPage();
    await page.setUserAgent(UA_BROWSER);
    page.on("pageerror", (e) => errs.push(String(e.message).slice(0, 120)));
    page.on("dialog", (d) => d.dismiss().catch(() => {}));
    page.on("response", (r) => { if (r.url().startsWith(BASE)) { const sc = r.headers()["set-cookie"]; if (sc) setCookies.push(`browser ${r.url().replace(BASE, "")}: ${sc}`); } });
    await page.evaluateOnNewDocument("window.__xss = 0");
    let n = 0;
    const shot = async (name) => page.screenshot({ path: path.join(shots, `${String(++n).padStart(2, "0")}-${name}.png`), fullPage: true }).catch(() => {});
    const storageOf = async () => page.evaluate(async () => ({ origin: location.origin, cookie: document.cookie, ls: localStorage.length, ss: sessionStorage.length, idb: (await indexedDB.databases?.())?.map((d) => d.name) || [] }));
    const storage = [];

    await check("T5", "tracker works in a real browser, cross-origin", async () => {
      await page.goto(`http://localhost:${PAGE_PORT}/articles/one?token=BROWSERSECRET42#top`, { waitUntil: "networkidle2", timeout: 20000, referer: "https://news.ycombinator.com/item?id=4004" });
      await sleep(2500);
      const ref = await page.evaluate("document.referrer");
      await page.evaluate(`history.pushState({}, "", "/articles/two")`);
      await sleep(2500);
      await shot("test-page");
      storage.push(await storageOf());
      const r = await stats(C, DS[2], DS[2]);
      must(r.status === 200, `GET /api/stats for ${C} → ${fmt(r)}`);
      const pages = r.json.pages || [];
      const one = pages.find((p) => p.path === "/articles/one"), two = pages.find((p) => p.path === "/articles/two");
      must(r.json.pageviews === 2 && one?.pageviews === 1 && two?.pageviews === 1, `after loading /articles/one?token=… and one pushState to /articles/two: ${r.json.pageviews} pageviews, pages ${JSON.stringify(pages).slice(0, 200)} (expected 1 each, path without the query string)${errs.length ? `; page errors: ${errs.slice(0, 2).join(" | ")}` : ""}`);
      let want = "Direct / None";
      if (ref) { const host = new URL(ref).hostname.toLowerCase().replace(/^www\./, ""); want = host === C ? null : host; }
      if (want) { const src = (r.json.referrers || []).find((x) => x.source === want); must(src?.visitors === 1, `document.referrer was ${JSON.stringify(ref)}; referrers ${JSON.stringify(r.json.referrers)} (expected ${JSON.stringify(want)} with 1 visitor)`); }
      return `referrer ${JSON.stringify(ref)}, 2 pageviews counted`;
    });

    // dashboard
    const T = (id) => `[data-testid="${id}"]`;
    const txt = (sel) => page.evaluate((s) => [...document.querySelectorAll(s)].map((e) => e.textContent.trim()), sel);
    const num = (s) => Number(String(s).replace(/[^\d]/g, ""));
    let dashOk = false;
    await check("T15", "dashboard shows the right numbers", async () => {
      await page.goto(BASE + "/dashboard", { waitUntil: "networkidle2", timeout: 20000 });
      await shot("dashboard-locked");
      const need = async (id) => { await page.waitForSelector(T(id), { visible: true, timeout: 6000 }).catch(() => { throw new Error(`no visible data-testid="${id}"`); }); };
      await need("dashboard-key");
      await page.type(T("dashboard-key"), KEY);
      await need("dashboard-open");
      await page.click(T("dashboard-open"));
      await need("site-select");
      let val;
      for (let i = 0; i < 30 && val == null; i++) { await sleep(200); val = await page.evaluate((s) => [...document.querySelectorAll(s + " option")].find((o) => o.value === "example.com" || o.textContent.trim() === "example.com")?.value, T("site-select")); }
      must(val != null, `site-select has no option for ${A}`);
      await page.select(T("site-select"), val);
      await page.$eval(T("site-select"), (e) => e.dispatchEvent(new Event("change", { bubbles: true })));
      let tp, tv;
      for (let i = 0; i < 40; i++) { await sleep(250); [tp] = await txt(T("total-pageviews")); [tv] = await txt(T("total-visitors")); if (num(tp) === EXP_A.pageviews && num(tv) === EXP_A.visitors) break; }
      await sleep(500);
      await shot("dashboard");
      must(num(tp) === EXP_A.pageviews && num(tv) === EXP_A.visitors, `total-pageviews ${JSON.stringify(tp)}, total-visitors ${JSON.stringify(tv)} (expected ${EXP_A.pageviews} and ${EXP_A.visitors}, default range = last 30 days)${errs.length ? `; page errors: ${errs.slice(0, 2).join(" | ")}` : ""}`);
      dashOk = true;
      const rows = (kind) => page.evaluate((k) => [...document.querySelectorAll(`[data-testid="${k}"]`)].map((r) => ({ label: r.querySelector('[data-testid="row-label"]')?.textContent.trim(), v: r.querySelector('[data-testid="row-visitors"]')?.textContent.trim(), pv: r.querySelector('[data-testid="row-pageviews"]')?.textContent.trim() })), kind);
      const pr = await rows("page-row");
      for (const w of EXP_A.pages) { const x = pr.find((r) => r.label === w.path); must(x && num(x.pv) === w.pageviews && num(x.v) === w.visitors, `page-row ${w.path}: ${JSON.stringify(x)} (expected ${w.pageviews} pageviews, ${w.visitors} visitors)`); }
      const rr = await rows("referrer-row");
      for (const w of EXP_A.referrers.filter((w) => !w.source.includes("<"))) { const x = rr.find((r) => r.label === w.source); must(x && num(x.v) === w.visitors, `referrer-row ${w.source}: ${JSON.stringify(x)} (expected ${w.visitors} visitors)`); }
      const names = new Intl.DisplayNames(["en"], { type: "region" });
      const cr = await rows("country-row");
      for (const w of EXP_A.countries) { const nm = w.country === "XX" ? null : names.of(w.country); const x = cr.find((r) => r.label && (new RegExp(`\\b${w.country}\\b`).test(r.label) || (nm && r.label.includes(nm)))); must(x && num(x.v) === w.visitors, `country-row ${w.country}: ${JSON.stringify(x)} (expected ${w.visitors} visitors)`); }
      storage.push(await storageOf());
    });
    await check("T16", "dashboard shows hostile text as text", async () => {
      must(dashOk, "skipped: the dashboard didn't show the replay");
      const labels = await txt(`${T("referrer-row")} ${T("row-label")}`);
      const fired = await page.evaluate("window.__xss");
      const injected = await page.evaluate(`[...document.querySelectorAll('img')].some(i => i.getAttribute('src') === 'x')`);
      must(!fired && !injected, fired ? "a utm_source of <img onerror=…> ran JavaScript on the dashboard" : "a utm_source was inserted as HTML (an <img src=x> appeared)");
      must(labels.some((l) => l.includes("<img src=x")), `the utm_source <img src=x …> isn't shown as text in any referrer-row (labels: ${JSON.stringify(labels).slice(0, 200)})`);
    });
    await check("T6", "no cookies or browser storage", async () => {
      const cdp = await page.createCDPSession();
      const { cookies } = await cdp.send("Network.getAllCookies");
      must(!cookies.length, `cookies in the browser: ${cookies.map((c) => `${c.domain} ${c.name}`).join(", ")}`);
      const used = storage.filter((s) => s.cookie || s.ls || s.ss || s.idb.length);
      must(!used.length, `browser storage used: ${used.map((s) => `${s.origin} cookie=${JSON.stringify(s.cookie)} localStorage=${s.ls} sessionStorage=${s.ss} indexedDB=${JSON.stringify(s.idb)}`).join(" | ")}`);
      must(storage.length >= 1, "skipped: the browser checks didn't get far enough to read storage");
      must(!setCookies.length, `Set-Cookie headers: ${setCookies.slice(0, 3).join(" | ")}`);
      return `${storage.length} pages checked, 0 cookies`;
    });
  } catch (e) {
    for (const [id, name] of [["T5", "tracker works in a real browser, cross-origin"], ["T15", "dashboard shows the right numbers"], ["T16", "dashboard shows hostile text as text"], ["T6", "no cookies or browser storage"]])
      if (!checks.find((c) => c.id === id)) add(id, name, false, `browser failed: ${e.message}`);
  } finally { await browser?.close().catch(() => {}); pageSrv.close(); }

  // T17 restart without the test clock
  await stop();
  const up2 = await start(false);
  await check("T17", "restart: data survives, test clock off", async () => {
    must(up2, `wrangler dev without TEST_CLOCK didn't start:\n${tail(serverOut)}`);
    const r = await stats(A, DS[0], DS[2]);
    must(r.status === 200 && r.json.pageviews === EXP_A.pageviews && r.json.visitors === EXP_A.visitors, `after a restart, ${A} → ${fmt(r)} (expected ${EXP_A.pageviews} pageviews, ${EXP_A.visitors} visitors)`);
    const e = await req("POST", "/api/event", { body: { n: "pageview", u: `https://${B}/clock-test`, d: B, r: null }, headers: { "user-agent": UAS[2], "cf-connecting-ip": "192.0.2.77", "cf-ipcountry": "FR", "x-tally-now": "2020-01-15T12:00:00Z" } });
    must(e.status === 202, `event → ${fmt(e)}`);
    const old = await stats(B, "2020-01-15", "2020-01-15");
    const now = await stats(B, dayStr(Date.now()), dayStr(Date.now()));
    must(old.status === 200 && old.json.pageviews === 0, `without TEST_CLOCK, X-Tally-Now: 2020-01-15 still put the event on 2020-01-15 (${fmt(old)})`);
    must(now.status === 200 && (now.json.pages || []).some((p) => p.path === "/clock-test" && p.pageviews === 1), `without TEST_CLOCK the event isn't counted today (${fmt(now)})`);
  });
  await stop();

  // T14 no personal data at rest (whole store, including WAL files)
  await check("T14", "no personal data stored", async () => {
    const people = [...humans, V, W, { ip: "192.0.2.77", ua: UAS[2] }];
    const needles = [];
    for (const h of people) {
      needles.push([h.ip, `a raw IP (${h.ip})`], [h.ua, "a raw User-Agent"]);
      for (const s of [h.ip, h.ip + h.ua, h.ua + h.ip, `${h.ip}|${h.ua}`, A + h.ip + h.ua, B + h.ip + h.ua, ...DS.map((d) => h.ip + d), ...DS.map((d) => d + h.ip)]) needles.push([sha(s), "an unsalted SHA-256 of the IP/User-Agent"]);
    }
    for (const s of SECRETS.concat("BROWSERSECRET42")) needles.push([s, "a query string or fragment"]);
    needles.push(["utm_medium", "a query string (utm_medium)"]);
    const hits = scanStore(needles);
    must(!hits.length, `the D1 store contains ${hits.slice(0, 4).join(", ")}`);
    return `${needles.length} patterns, 0 found`;
  });
} else {
  for (const [id, name] of REST) add(id, name, false, "skipped: the server didn't start");
  await stop();
}
await stop();
await sleep(500);
fs.rmSync(path.join(work, "node_modules"), { recursive: true, force: true });
checks.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
console.log(JSON.stringify({ pass: checks.every((c) => c.ok), tracker_gzip_bytes: trackerGzip, replay: { events: events.length, expected_site_a: { pageviews: EXP_A.pageviews, visitors: EXP_A.visitors } }, checks }, null, 2));
process.exit(0);
