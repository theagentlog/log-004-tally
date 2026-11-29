# Tally: cookie-free analytics, built by an AI agent

> **The Agent Log · Log #004.** Six AI coding agents got the same prompt: rebuild a Plausible-style,
> cookie-free analytics tool from its public features. This repo is the winning build, unchanged
> from what the agent wrote (Claude Opus 5.5 in Claude Code, no human edits to the code).
>
> 📺 Video: [The Agent Log on YouTube](https://www.youtube.com/@theagentlog) · 📓 Setup and prompts: [theagentlog.dev](https://theagentlog.dev)

## The experiment

Each build had to pass the same 18 automated checks: tracker size, no cookies or browser
storage, no raw IPs stored, bot filtering, correct counts for a scripted traffic replay, and
the dashboard. All six passed on the first try, so the winner was picked by the rule set in
advance: every privacy check passed, then the smallest tracker, then the least agent time.

| Build | Model | Checks | Tracker (gzip) | Agent time | Cost |
|---|---|---|---|---|---|
| **opus-build-3 (this repo)** | Claude Opus 5.5 | 18/18 | **325 B** | 8.0 min | $1.37 |
| sonnet-build-1 | Claude Sonnet 5.5 | 18/18 | 335 B | 18.9 min | $1.15 |
| sonnet-build-2 | Claude Sonnet 5.5 | 18/18 | 358 B | 6.4 min | $0.62 |
| opus-build-2 | Claude Opus 5.5 | 18/18 | 372 B | 10.8 min | $1.81 |
| opus-build-1 | Claude Opus 5.5 | 18/18 | 383 B | 13.1 min | $1.84 |
| sonnet-build-3 | Claude Sonnet 5.5 | 18/18 | 444 B | 13.2 min | $1.06 |

- [`the-log/prompt.txt`](the-log/prompt.txt): the exact prompt every agent got.
- [`the-log/check.mjs`](the-log/check.mjs): the 18 acceptance checks, as used in the video.

Tally is an independent project, not affiliated with Plausible Analytics. It recreates the idea
from public features only.

---

# Tally

Tally is a small, cookie-free website analytics tool that runs as a Cloudflare Worker with a D1
database. A website adds one script tag. Tally then counts page views, unique visitors, top pages,
referrer sources and countries, and shows them on one dashboard.

- **No cookies and no browser storage.** The tracker and the dashboard never use cookies,
  localStorage, sessionStorage or IndexedDB, and no response sets a cookie.
- **No personal data.** IP addresses and User-Agents are never stored. A visitor id is
  `SHA-256(daily salt + domain + IP + User-Agent)`. There is a new random salt for every UTC day,
  and old salts are deleted once their day is over, so ids can't be linked across days. Pages are
  stored as their path only, without the query string or fragment.
- **Tiny tracker:** `/script.js` is about 330 bytes gzipped. It counts single-page-app navigations
  (`history.pushState` and back/forward).

Everything runs locally with Wrangler/Miniflare. You don't need a Cloudflare account.

## Install

Requires Node 22.

```sh
npm install
```

## Run locally

```sh
# 1. Create the local D1 database (the schema is in migrations/)
npx wrangler d1 migrations apply DB --local --persist-to .tally-data

# 2. Start the Worker
npx wrangler dev --port 8787 --persist-to .tally-data \
  --var SITES:example.com,shop.example.org \
  --var DASHBOARD_KEY:change-me
```

Then open <http://localhost:8787/dashboard>, enter the key and click **Open dashboard**.

### Variables

| Variable        | Meaning |
|-----------------|---------|
| `SITES`         | Comma-separated domains to count, e.g. `example.com,shop.example.org`. Events for any other domain are accepted (202) but not counted. |
| `DASHBOARD_KEY` | Secret for the dashboard and the stats API. If it is empty, every stats request returns 401. |
| `TEST_CLOCK`    | Only when it is exactly `1`, a request header `X-Tally-Now: <ISO 8601 timestamp>` replaces the current time for that request. Use this for tests only. |

## Add Tally to a website

Put this in the page `<head>` (or anywhere in the page):

```html
<script defer data-domain="example.com" src="https://<tally-host>/script.js"></script>
```

`data-domain` must be one of the domains in `SITES`. The script sends events to the origin it was
loaded from (`https://<tally-host>/api/event`). It uses a CORS "simple request" (a `text/plain`
body with no credentials), so it works cross-origin without a preflight. You can set an optional
`data-api="https://…/api/event"` attribute to send events to a different endpoint.

## Test

```sh
npm test
```

This runs Node's built-in test runner. The unit tests cover source attribution, validation, bot
filtering, date handling, the tracker's size and behaviour in a simulated DOM, and the test clock.
The integration tests apply the migrations to a temporary local D1 database, start a real
`wrangler dev` (with and without `TEST_CLOCK`) on a free port, run the event and stats API end to
end, and then stop the server.

## HTTP API

### `POST /api/event` → 202

```json
{"n": "pageview", "u": "https://example.com/pricing?x=1", "d": "example.com", "r": "https://google.com/"}
```

- The body is read as JSON whatever the `Content-Type` is, so `text/plain` from
  `navigator.sendBeacon` works too.
- An invalid body returns `400 {"error": "..."}`: the body isn't JSON, `n`, `u` or `d` is missing,
  or `u` isn't an http(s) URL.
- These events are accepted but not counted:
  - domains that aren't in `SITES`
  - event names other than `pageview`
  - bots: a missing or empty User-Agent, or one matching
    `/bot|crawl|spider|slurp|headless|lighthouse|curl|wget|python-requests/i`
- The IP comes from `CF-Connecting-IP` (an empty string if it's missing). The country comes from
  `CF-IPCountry` (`XX` if it's missing).
- How the source is chosen:
  1. If the page URL has a `utm_source`, its trimmed value is the source.
  2. Otherwise the source is the referrer's hostname in lower case, without a leading `www.`.
  3. With no referrer, the source is `Direct / None`.
  4. A referrer that is the site itself (`domain` or `www.domain`) gives no source. The pageview
     still counts, but not for any source.

### `GET /api/stats?site=<domain>&from=YYYY-MM-DD&to=YYYY-MM-DD`

Requires the header `Authorization: Bearer <DASHBOARD_KEY>`. Both days are included, and days are
calendar days in UTC.

| Status | When |
|--------|------|
| 401 | The key is missing or wrong. |
| 404 | The site isn't in `SITES`. |
| 400 | A date is missing or invalid, `from` is after `to`, or the range is longer than 3660 days. |

Every error has a JSON body `{error}`. A successful request returns:

```json
{
  "site": "example.com", "from": "2026-03-01", "to": "2026-03-02",
  "pageviews": 6, "visitors": 4,
  "daily":     [{"date": "2026-03-01", "pageviews": 5, "visitors": 3}, ...],
  "pages":     [{"path": "/pricing", "pageviews": 4, "visitors": 3}, ...],
  "referrers": [{"source": "google.com", "visitors": 1}, ...],
  "countries": [{"country": "DE", "visitors": 2}, ...]
}
```

- `daily` has one entry for every day in the range, including days with 0.
- `pages` are sorted by pageviews, then path. `referrers` and `countries` are sorted by visitors,
  then by name.
- Each list has at most 50 rows.

### Other routes

- `GET /script.js`: the tracker.
- `GET /dashboard`: the dashboard. The key is kept only in a JavaScript variable.
- `GET /api/sites`: the configured sites, for the dashboard. Requires the same Bearer key.

## Project layout

```
wrangler.jsonc        Worker config, D1 binding "DB"
migrations/           D1 schema (salts, pageviews)
src/index.js          router, event ingestion, stats queries
src/lib.js            pure helpers (validation, sources, dates, hashing)
src/tracker.js        the /script.js tracker
src/dashboard.js      the dashboard HTML + JS
test/                 node:test unit + integration tests
```
