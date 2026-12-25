// Runs the app tests: each tests/app/*.test.mjs starts the debug build under WebKitWebDriver
// (the dialogs test uses Chromium and the Vite dev server) and prints PASS or FAIL lines.
//
//   npm run test:app                 all of them
//   npm run test:app -- paste tables only those whose names contain "paste" or "tables"
//
// Build the app first:
//   npm run tauri -- build --debug --no-bundle --config '{"identifier":"ca.forgepad.dev"}'
// Linux only: needs WebKitWebDriver (webkit2gtk-driver) and, for the dialogs test, Chromium.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { bin, repo } from './app/env.mjs';

const TIMEOUT = 240_000;
const only = process.argv.slice(2);
const files = readdirSync(join(repo, 'tests/app')).filter((f) => f.endsWith('.test.mjs') && (!only.length || only.some((o) => f.includes(o)))).sort();
if (!files.length) { console.error('No tests match.'); process.exit(1); }
if (!existsSync(bin)) {
  console.error(`No debug build at ${bin}. Build it first:\n  npm run tauri -- build --debug --no-bundle --config '{"identifier":"ca.forgepad.dev"}'`);
  process.exit(1);
}

const root = mkdtempSync(join(tmpdir(), 'forgepad-tests-'));
const parallel = Math.max(1, Math.min(+(process.env.FORGEPAD_TEST_JOBS || 0) || Math.floor(cpus().length / 4), 6));
const results = [];

// The files that take longest (8 to 18 s each in CI), slowest first. They start first, so a long
// one isn't left running by itself at the end. A file missing here still runs, after these.
const SLOWEST = ['windows', 'code-blocks', 'dialogs', 'paste', 'tables', 'export-pdf-dark', 'minimap-position', 'minimap-drawing', 'daily-notes', 'picture-questions', 'tabs', 'canvas-arrows'];
const rank = (f) => { const i = SLOWEST.indexOf(f.replace('.test.mjs', '')); return i < 0 ? SLOWEST.length : i; };

/**
 * A D-Bus session bus of the test's own. ForgePad lets only one copy run per bus (the
 * single-instance plugin): a second copy hands its files to the first and quits, so tests
 * sharing a bus took each other's place and timed out. The bus starts no desktop services
 * (tests/session-bus.conf): a portal or keyring started on it would outlive the test. Without
 * dbus-daemon, tests share the usual bus.
 */
function privateBus() {
  return new Promise((resolve) => {
    let bus;
    try { bus = spawn('dbus-daemon', [`--config-file=${join(repo, 'tests/session-bus.conf')}`, '--nofork', '--print-address=1'], { stdio: ['ignore', 'pipe', 'ignore'] }); }
    catch { return resolve(null); }
    let out = '';
    const give = (address) => { clearTimeout(timer); resolve(address ? { address, stop: () => bus.kill() } : null); };
    const timer = setTimeout(() => { bus.kill(); give(null); }, 5000);
    bus.on('error', () => give(null));
    bus.stdout.on('data', (d) => { out += d; if (out.includes('\n')) give(out.trim()); });
  });
}

// With xvfb-run each test also gets a virtual screen of its own: windows can't take the keyboard
// or the mouse from each other, and none open on your desktop. FORGEPAD_TEST_SCREEN=1 shows them.
const ownScreen = !process.env.FORGEPAD_TEST_SCREEN && spawnSync('which', ['xvfb-run']).status === 0;
if (!ownScreen && parallel > 1) console.log('Test windows share the screen and can take the focus from each other; xvfb-run (Arch: xorg-server-xvfb, Debian and Ubuntu: xvfb) gives each its own.');

let warned = false;
async function runOne(file, i) {
  const bus = await privateBus();
  if (!bus && !warned) { warned = true; console.log('No dbus-daemon: tests share one D-Bus session and may start each other’s app.'); }
  return new Promise((done) => {
    const dir = mkdtempSync(join(root, file.replace('.test.mjs', '') + '-'));
    const env = { ...process.env, FORGEPAD_BIN: bin, FORGEPAD_TEST_DIR: dir, FORGEPAD_TEST_PORT: String(14300 + i * 2) };
    if (bus) env.DBUS_SESSION_BUS_ADDRESS = bus.address;
    const cmd = [process.execPath, join(repo, 'tests/app', file)];
    if (ownScreen) {
      // A display number per file (xvfb-run -a can pick the same one for two at once), and X11
      // rather than a Wayland desktop.
      cmd.unshift('xvfb-run', '-n', String(100 + i), '-s', '-screen 0 1920x1080x24');
      env.GDK_BACKEND = 'x11';
      delete env.WAYLAND_DISPLAY;
    }
    const child = spawn(cmd[0], cmd.slice(1), { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => { out += `\nFAIL took longer than ${TIMEOUT / 1000} s`; child.kill('SIGKILL'); }, TIMEOUT);
    child.on('close', (code) => {
      clearTimeout(timer);
      bus?.stop();
      const pass = (out.match(/^PASS/gm) || []).length, fail = (out.match(/^FAIL/gm) || []).length;
      const ok = code === 0 && !fail && pass > 0;
      results.push({ file, ok, pass, fail, out });
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${file.replace('.test.mjs', '').padEnd(20)} ${pass} passed${fail ? `, ${fail} failed` : ''}${code && !fail ? ` (exit ${code})` : ''}`);
      done();
    });
  });
}

const queue = files.map((f, i) => [f, i]).sort((a, b) => rank(a[0]) - rank(b[0]));
await Promise.all(Array.from({ length: parallel }, async () => { while (queue.length) await runOne(...queue.shift()); }));

// Several app windows at once can take the keyboard focus from each other: a file that failed
// gets one more run by itself before it counts as failed.
for (const r of results.filter((x) => !x.ok)) {
  console.log(`again ${r.file.replace('.test.mjs', '')} by itself, after:\n${r.out.split('\n').filter((l) => l.startsWith('FAIL')).map((l) => '  ' + l).join('\n')}`);
  results.splice(results.indexOf(r), 1);
  await runOne(r.file, files.indexOf(r.file));
  // On GitHub, a warning on the run's page: otherwise only the log shows that a test is unreliable.
  if (process.env.GITHUB_ACTIONS && results.at(-1).ok) {
    const why = r.out.split('\n').filter((l) => l.startsWith('FAIL')).join('\n') || 'It stopped without a FAIL line.';
    const esc = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
    console.log(`::warning file=tests/app/${r.file},title=Passed only on the second try::${esc(why)}`);
  }
}
const bad = results.filter((r) => !r.ok);
for (const r of bad) console.log(`\n---- ${r.file}\n${r.out.trim()}`);
const total = results.reduce((n, r) => n + r.pass, 0);
console.log(`\n${total} checks passed in ${results.length} files${bad.length ? `; ${bad.length} file(s) failed` : ''}.`);
if (!bad.length) rmSync(root, { recursive: true, force: true });
else console.log(`Their folders are kept in ${root}`);
process.exit(bad.length ? 1 : 0);
