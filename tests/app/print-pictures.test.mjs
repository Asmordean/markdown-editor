// Printing and HTML export follow the note's answer about web pictures, and putting the page
// together never loads one by itself. Runs the app's page in Chromium (through Vite), with a
// small local server standing in for a picture's website, which counts what it's asked for.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { chrome, repo, dir as S, port as vitePort } from './env.mjs';

const until = async (f, what, ms = 15000) => { const end = Date.now() + ms; let last; for (;;) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } if (Date.now() > end) throw Error('timeout: ' + what + (last ? ' ' + last.message : '')); await new Promise((r) => setTimeout(r, 50)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0; const ok = (n, v, info = '') => { if (!v) fails++; console.log(v ? 'PASS' : 'FAIL', n, v ? '' : JSON.stringify(info)); };

// The "website": a 1×1 PNG, and a count of requests.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
let hits = 0;
const site = createServer((req, res) => { hits++; res.writeHead(200, { 'Content-Type': 'image/png', 'Access-Control-Allow-Origin': '*' }); res.end(png); });
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const pic = `http://127.0.0.1:${site.address().port}/cat.png`;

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

  const note = `# Note\n\n![a cat](${pic})\n\n<img src="${pic}?raw" alt="raw">\n`;
  const render = (web) => ev(`import('/src/print.js').then((m) => m.renderBody(${JSON.stringify(note)}, 'md', { web: ${JSON.stringify(web)} })).then((r) => r.html)`);
  const settle = async () => { await sleep(600); return hits; };

  hits = 0;
  let html = await render(false);
  ok('not allowed: no picture is fetched', (await settle()) === 0, hits);
  ok('not allowed: each picture becomes its description', !html.includes('<img') && html.includes('[image: a cat]') && html.includes('[image: raw]'), html);

  hits = 0;
  html = await render('keep');
  ok('export: no picture is fetched while it is put together', (await settle()) === 0, hits);
  ok('export: the file keeps both addresses', (html.match(new RegExp(`<img[^>]+src="${pic.replace(/[.?]/g, '\\$&')}`, 'g')) || []).length === 2 && !html.includes('data-fp-web-src'), html);

  hits = 0;
  html = await render(true);
  ok('allowed: putting it together still fetches nothing', (await settle()) === 0, hits);
  ok('allowed: the pictures are in the page to print', (html.match(/<img[^>]+src="http/g) || []).length === 2, html);
  await ev(`(() => { const d = document.createElement('div'); d.innerHTML = ${JSON.stringify(html)}; document.body.append(d); })()`);
  ok('allowed: printing then shows them', (await until(async () => (hits >= 2 ? hits : 0), 'printed pictures load', 5000).catch(() => hits)) >= 2, hits);
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { const gone = new Promise((r) => ch.once('exit', r)); ch.kill(); vite.kill(); site.close(); await gone; }
process.exit(fails ? 1 : 0);
