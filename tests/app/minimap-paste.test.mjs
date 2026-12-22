// A huge paste keeps the minimap: a line count per line was once passed as one argument each, which
// the engine WebView2 uses (V8) refuses past about 120,000 lines. WebKitGTK takes them, so this
// runs the app's page in Chromium (through Vite).
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { chrome, repo, dir as S, port as vitePort } from './env.mjs';

const until = async (f, what, ms = 15000) => { const end = Date.now() + ms; let last; for (;;) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } if (Date.now() > end) throw Error('timeout: ' + what + (last ? ' ' + last.message : '')); await new Promise((r) => setTimeout(r, 50)); } };
let fails = 0; const ok = (n, v, info = '') => { if (!v) fails++; console.log(v ? 'PASS' : 'FAIL', n, v ? '' : JSON.stringify(info)); };

const vite = spawn(repo + '/node_modules/.bin/vite', ['--port', String(vitePort), '--strictPort', '--host', '127.0.0.1'], { cwd: repo, stdio: 'ignore', env: { ...process.env, FORGEPAD_VITE_CACHE: S + '/vite' } });
const ch = spawn(chrome, ['--headless=new', '--no-sandbox', '--remote-debugging-port=0', '--user-data-dir=' + mkdtempSync(S + '/chrome-'), 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
let err = ''; ch.stderr.on('data', (d) => { err += d; });
try {
  const port = await until(() => err.match(/127\.0\.0\.1:(\d+)/)?.[1], 'chromium', 60000);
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
  await ev(`void window.forgePad.run('file.new')`);
  await ev(`void window.forgePad.run('view.source')`);
  const has = () => ev(`!!document.querySelector('.cm-minimap-gutter canvas')`);
  await until(has, 'minimap');
  await ev(`{ const v = window.forgePad.view; v.dispatch({ changes: { from: 0, insert: 'one\\ntwo\\nthree\\n' } }); }`);
  const frames = () => ev(`new Promise((d) => { let n = 6; const f = () => (n-- ? requestAnimationFrame(f) : d(true)); f(); })`);
  await frames();
  await ev(`window.forgePad.view.dispatch({ changes: { from: 4, insert: 'pasted line\\n'.repeat(200000) }, userEvent: 'input.paste' })`);
  await frames();
  ok('200,000 lines go in', (await ev(`window.forgePad.view.state.doc.lines`)) === 200004, await ev(`window.forgePad.view.state.doc.lines`));
  ok('the minimap is still there', await has());
  const at = () => ev(`document.querySelector('.cm-minimap-gutter canvas')?.fpRows ?? 0`);
  ok('and covers the new lines', (await at()) > 199000, await at());
  await ev(`window.forgePad.view.dispatch({ changes: { from: 4, to: 4 + 12 * 200000 } })`);
  await frames();
  ok('taking them out again leaves the few lines there were', (await has()) && (await at()) <= 10, await at());
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { const gone = new Promise((r) => ch.once('exit', r)); ch.kill(); vite.kill(); await gone; }
process.exit(fails ? 1 : 0);
