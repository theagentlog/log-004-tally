// Starts a local `wrangler dev` (Miniflare, no Cloudflare account) against a fresh
// temporary D1 database and returns its base URL plus a stop() function.
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wranglerBin = join(dirname(createRequire(import.meta.url).resolve('wrangler/package.json')), 'bin', 'wrangler.js');
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1', NO_COLOR: '1' };

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

export async function startServer({ sites, key, testClock = true }) {
  const dir = mkdtempSync(join(tmpdir(), 'tally-test-'));
  const mig = spawnSync(process.execPath, [wranglerBin, 'd1', 'migrations', 'apply', 'DB', '--local', '--persist-to', dir], {
    cwd: root, env, encoding: 'utf8',
  });
  if (mig.status !== 0) throw new Error('migrations failed:\n' + mig.stdout + mig.stderr);

  const port = await freePort();
  const args = [wranglerBin, 'dev', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', dir,
    '--var', `SITES:${sites}`, '--var', `DASHBOARD_KEY:${key}`];
  if (testClock) args.push('--var', 'TEST_CLOCK:1');
  const child = spawn(process.execPath, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });

  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 90_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error('wrangler dev exited:\n' + log);
    try {
      const r = await fetch(base + '/script.js');
      if (r.ok) break;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) { stop(); throw new Error('wrangler dev did not start:\n' + log); }
    await new Promise((r) => setTimeout(r, 300));
  }

  function stop() {
    if (child.exitCode === null) {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        child.kill('SIGTERM');
      }
    }
  }
  async function close() {
    stop();
    await new Promise((r) => (child.exitCode !== null ? r() : child.once('exit', r)));
    for (let i = 0; i < 10; i++) {
      try { rmSync(dir, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 300)); }
    }
  }
  return { base, close, logs: () => log };
}
