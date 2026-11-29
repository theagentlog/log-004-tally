-- Daily salts for visitor ids. One random salt per UTC day; old rows are deleted
-- as soon as their day is over.
CREATE TABLE IF NOT EXISTS salts (
  day  TEXT PRIMARY KEY,   -- YYYY-MM-DD (UTC)
  salt TEXT NOT NULL
);

-- One row per counted pageview. Contains no IP address, no User-Agent and no
-- unsalted hash of them: "visitor" is SHA-256(daily salt + domain + IP + UA).
CREATE TABLE IF NOT EXISTS pageviews (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  site    TEXT NOT NULL,     -- domain from SITES
  day     TEXT NOT NULL,     -- YYYY-MM-DD (UTC)
  path    TEXT NOT NULL,     -- URL pathname only (no query string, no fragment)
  source  TEXT,              -- referrer source; NULL for self-referrals
  country TEXT NOT NULL,     -- two-letter code, "XX" when unknown
  visitor TEXT NOT NULL      -- salted daily visitor id
);

CREATE INDEX IF NOT EXISTS idx_pageviews_site_day ON pageviews (site, day);
