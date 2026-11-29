// Dashboard page (HTML + JS). All data is rendered with textContent, never as HTML.

export const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Tally dashboard</title>
<style>
  :root { color-scheme: light dark; --fg:#1d2330; --muted:#677084; --bg:#f6f7f9; --card:#fff; --line:#e3e6eb; --accent:#3b6fd8; --bar:rgba(59,111,216,.12); }
  @media (prefers-color-scheme: dark) { :root { --fg:#e7e9ee; --muted:#9aa3b5; --bg:#14171d; --card:#1c2029; --line:#2c323e; --accent:#7aa2ff; --bar:rgba(122,162,255,.16); } }
  * { box-sizing: border-box; }
  body { margin:0; font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif; background:var(--bg); color:var(--fg); }
  header { display:flex; flex-wrap:wrap; gap:12px; align-items:center; padding:14px 20px; border-bottom:1px solid var(--line); background:var(--card); }
  header h1 { font-size:18px; margin:0 12px 0 0; }
  label { font-size:13px; color:var(--muted); display:flex; gap:6px; align-items:center; }
  input, select, button { font:inherit; padding:6px 9px; border:1px solid var(--line); border-radius:6px; background:var(--card); color:var(--fg); }
  button { background:var(--accent); color:#fff; border-color:var(--accent); cursor:pointer; }
  main { max-width:1100px; margin:0 auto; padding:20px; }
  #status { color:var(--muted); min-height:1.4em; margin:0 0 12px; }
  #status.error { color:#d14343; }
  .totals { display:flex; gap:16px; margin-bottom:20px; }
  .tile { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px 18px; min-width:160px; }
  .tile .label { color:var(--muted); font-size:13px; }
  .tile .value { font-size:28px; font-weight:600; font-variant-numeric:tabular-nums; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(320px,1fr)); gap:16px; }
  section.card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px 16px; }
  section.card h2 { font-size:15px; margin:0 0 8px; }
  table { width:100%; border-collapse:collapse; table-layout:fixed; }
  th { text-align:left; font-size:12px; color:var(--muted); font-weight:500; padding:4px 6px; }
  th.num, td.num { text-align:right; width:80px; font-variant-numeric:tabular-nums; }
  td { padding:5px 6px; border-top:1px solid var(--line); }
  td.label { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; background-repeat:no-repeat; background-image:linear-gradient(var(--bar),var(--bar)); }
  .empty { color:var(--muted); font-size:13px; padding:6px; }
  [hidden] { display:none !important; }
</style>
</head>
<body>
<header>
  <h1>Tally</h1>
  <label>Key <input data-testid="dashboard-key" id="key" type="password" autocomplete="off" spellcheck="false"></label>
  <button data-testid="dashboard-open" id="open" type="button">Open dashboard</button>
  <label>Site <select data-testid="site-select" id="site"></select></label>
  <label>From <input data-testid="range-from" id="from" type="date"></label>
  <label>To <input data-testid="range-to" id="to" type="date"></label>
</header>
<main>
  <p id="status" role="status">Enter the dashboard key to open the dashboard.</p>
  <div id="content" hidden>
    <div class="totals">
      <div class="tile"><div class="label">Unique visitors</div><div class="value" data-testid="total-visitors" id="total-visitors">0</div></div>
      <div class="tile"><div class="label">Pageviews</div><div class="value" data-testid="total-pageviews" id="total-pageviews">0</div></div>
    </div>
    <div class="grid">
      <section class="card"><h2>Top pages</h2>
        <table><thead><tr><th>Path</th><th class="num">Visitors</th><th class="num">Pageviews</th></tr></thead><tbody id="pages"></tbody></table>
      </section>
      <section class="card"><h2>Referrer sources</h2>
        <table><thead><tr><th>Source</th><th class="num">Visitors</th></tr></thead><tbody id="referrers"></tbody></table>
      </section>
      <section class="card"><h2>Countries</h2>
        <table><thead><tr><th>Country</th><th class="num">Visitors</th></tr></thead><tbody id="countries"></tbody></table>
      </section>
    </div>
  </div>
</main>
<script src="/dashboard.js"></script>
</body>
</html>
`;

export const DASHBOARD_JS = `(function () {
  'use strict';
  var key = null; // kept in memory only
  var seq = 0;
  function el(id) { return document.getElementById(id); }
  function utcDay(d) { return d.toISOString().slice(0, 10); }
  function setStatus(msg, isError) { var s = el('status'); s.textContent = msg; s.className = isError ? 'error' : ''; }

  var today = new Date();
  el('to').value = utcDay(today);
  el('from').value = utcDay(new Date(today.getTime() - 29 * 86400000));

  function api(path) {
    return fetch(path, { headers: { Authorization: 'Bearer ' + key }, credentials: 'omit', cache: 'no-store' })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (body) {
          if (!r.ok) { var e = new Error(body.error || ('HTTP ' + r.status)); e.status = r.status; throw e; }
          return body;
        });
      });
  }

  function cell(text, cls, testid) {
    var td = document.createElement('td');
    td.textContent = String(text);
    if (cls) td.className = cls;
    if (testid) td.setAttribute('data-testid', testid);
    return td;
  }

  function renderRows(tbodyId, rows, rowTestId, labelKey, withPageviews) {
    var tbody = el(tbodyId);
    tbody.replaceChildren();
    if (!rows.length) {
      var tr = document.createElement('tr');
      var td = cell('No data', 'empty');
      td.colSpan = withPageviews ? 3 : 2;
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }
    var max = 1;
    rows.forEach(function (r) { max = Math.max(max, withPageviews ? r.pageviews : r.visitors); });
    rows.forEach(function (r) {
      var tr = document.createElement('tr');
      tr.setAttribute('data-testid', rowTestId);
      var label = cell(r[labelKey], 'label', 'row-label');
      label.title = String(r[labelKey]);
      label.style.backgroundSize = Math.round(100 * (withPageviews ? r.pageviews : r.visitors) / max) + '% 100%';
      tr.appendChild(label);
      tr.appendChild(cell(r.visitors, 'num', 'row-visitors'));
      if (withPageviews) tr.appendChild(cell(r.pageviews, 'num', 'row-pageviews'));
      tbody.appendChild(tr);
    });
  }

  function load() {
    if (key === null) return;
    var site = el('site').value, from = el('from').value, to = el('to').value;
    if (!site) return;
    if (!from || !to || from > to) { setStatus('Choose a valid date range.', true); return; }
    var mine = ++seq;
    setStatus('Loading…');
    var q = '?site=' + encodeURIComponent(site) + '&from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to);
    api('/api/stats' + q).then(function (s) {
      if (mine !== seq) return;
      el('total-pageviews').textContent = String(s.pageviews);
      el('total-visitors').textContent = String(s.visitors);
      renderRows('pages', s.pages, 'page-row', 'path', true);
      renderRows('referrers', s.referrers, 'referrer-row', 'source', false);
      renderRows('countries', s.countries, 'country-row', 'country', false);
      el('content').hidden = false;
      setStatus(s.site + ' · ' + s.from + ' to ' + s.to);
    }).catch(function (e) {
      if (mine !== seq) return;
      setStatus('Could not load stats: ' + e.message, true);
    });
  }

  function open() {
    key = el('key').value;
    setStatus('Opening…');
    api('/api/sites').then(function (body) {
      var select = el('site'), prev = select.value;
      select.replaceChildren();
      body.sites.forEach(function (s) {
        var o = document.createElement('option');
        o.value = s; o.textContent = s;
        select.appendChild(o);
      });
      if (prev && body.sites.indexOf(prev) >= 0) select.value = prev;
      if (!body.sites.length) { setStatus('No sites configured (set the SITES variable).', true); return; }
      load();
    }).catch(function (e) {
      key = null;
      el('content').hidden = true;
      setStatus(e.status === 401 ? 'Wrong dashboard key.' : 'Error: ' + e.message, true);
    });
  }

  el('open').addEventListener('click', open);
  el('key').addEventListener('keydown', function (e) { if (e.key === 'Enter') open(); });
  el('site').addEventListener('change', load);
  el('from').addEventListener('change', load);
  el('to').addEventListener('change', load);
})();
`;
