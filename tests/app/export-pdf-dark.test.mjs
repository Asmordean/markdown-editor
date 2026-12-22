// A PDF made while the app is dark has white margins. WebView2 prints page backgrounds, margins
// included, so this prints the app's page the same way in Chromium (through Vite), with the
// first-run dialog left open: it mustn't be printed either.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { chrome, repo, dir as S, port as vitePort } from './env.mjs';

const until = async (f, what, ms = 15000) => { const end = Date.now() + ms; let last; for (;;) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } if (Date.now() > end) throw Error('timeout: ' + what + (last ? ' ' + last.message : '')); await new Promise((r) => setTimeout(r, 50)); } };
let fails = 0; const ok = (n, v, info = '') => { if (!v) fails++; console.log(v ? 'PASS' : 'FAIL', n, v ? '' : JSON.stringify(info)); };

const vite = spawn(repo + '/node_modules/.bin/vite', ['--port', String(vitePort), '--strictPort', '--host', '127.0.0.1'], { cwd: repo, stdio: 'ignore', env: { ...process.env, FORGEPAD_VITE_CACHE: S + '/vite' } });
const ch = spawn(chrome, ['--headless=new', '--no-sandbox', '--remote-debugging-port=0', '--user-data-dir=' + mkdtempSync(S + '/chrome-'), 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
let err = ''; ch.stderr.on('data', (d) => { err += d; });
try {
  const port = await until(() => err.match(/127\.0\.0\.1:(\d+)/)?.[1], 'chromium', 20000);
  await until(async () => (await fetch(`http://127.0.0.1:${vitePort}/`)).ok, 'vite', 60000);
  const pg = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
  const ws = new WebSocket(pg.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
  let id = 0; const wait = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) wait.get(d.id)(d.result ?? d); };
  const cmd = (method, params = {}) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async (e) => { const r = await cmd('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description); return r.result?.value; };
  await cmd('Runtime.enable'); await cmd('Page.navigate', { url: `http://127.0.0.1:${vitePort}/` });
  await until(() => ev(`!!document.querySelector('h2')`), 'page');

  await until(() => ev(`!!window.forgePad?.view`), 'app');
  await cmd('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await until(() => ev(`document.documentElement.style.colorScheme === 'dark'`), 'dark theme');
  ok('a dialog is open', await ev(`!!document.querySelector('h2')`));
  // What printDocument puts there.
  await ev(`(() => { const r = document.getElementById('print-root'); r.className = 'print-root'; r.innerHTML = '<article class="paper"><h1>Title</h1><p>Text</p><pre><code>code</code></pre></article>'; })()`);
  const { data } = await cmd('Page.printToPDF', { printBackground: true, displayHeaderFooter: false, paperWidth: 8.5, paperHeight: 11, marginTop: 0.75, marginBottom: 0.75, marginLeft: 0.75, marginRight: 0.75 });
  writeFileSync(S + '/dark.pdf', Buffer.from(data, 'base64'));
  // 20 dots an inch, grey: 170 x 220.
  const r = spawnSync('pdftoppm', ['-r', '20', '-gray', '-l', '1', S + '/dark.pdf']);
  if (r.error) throw Error('pdftoppm is needed for this test (poppler)');
  const px = r.stdout.subarray(r.stdout.length - 170 * 220), at = (x, y) => px[Math.round(y * 20) * 170 + Math.round(x * 20)];
  const spots = { left: at(0.3, 5), right: at(8.2, 5), top: at(4, 0.3), bottom: at(4, 10.7), page: at(4, 8) };
  ok('the margins and the page are white, with no dialog', Object.values(spots).every((v) => v === 255), spots);
  ok('and the text is there', px.some((v) => v < 120));
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { const gone = new Promise((r) => ch.once('exit', r)); ch.kill(); vite.kill(); await gone; }
process.exit(fails ? 1 : 0);
