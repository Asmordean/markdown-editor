// Word export: code lines up with the list item or quote it's in, and pictures from the web are
// downloaded, but only when the note may show them.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { bin, dir as S, port, repo } from './env.mjs';

const home = mkdtempSync(S + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev';
for (const d of [vault, conf]) mkdirSync(d, { recursive: true });
writeFileSync(conf + '/settings.json', JSON.stringify({ vault, floatWindows: false, defaultMode: 'source', checkUpdates: false, historyEnabled: false, remoteImages: 'ask', templatePlacesAsked: { [vault]: true } }));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
let asked = [];
const site = createServer((q, r) => {
  asked.push(q.url);
  if (q.url === '/moved.png') { r.writeHead(302, { Location: '/a.png' }); r.end(); }
  else if (q.url === '/page.png') { r.writeHead(200, { 'Content-Type': 'image/png' }); r.end('<!doctype html><p>not a picture</p>'); }
  else if (q.url === '/a.png' || q.url === '/s.svg') { r.writeHead(200); r.end(q.url === '/a.png' ? png : '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10"/></svg>'); }
  else { r.writeHead(404); r.end(); }
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const web = `http://127.0.0.1:${site.address().port}`;
const drv = spawn('WebKitWebDriver', ['--port=' + port], { env: { ...process.env, TAURI_WEBVIEW_AUTOMATION: 'true', XDG_CONFIG_HOME: home + '/config', XDG_DATA_HOME: home + '/data', XDG_CACHE_HOME: home + '/cache' }, stdio: 'ignore' });
const until = async (f, what, ms = 15000) => { const end = Date.now() + ms; let last; for (;;) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } if (Date.now() > end) throw Error('timeout: ' + what + ' ' + (last?.message ?? '')); await new Promise((r) => setTimeout(r, 50)); } };
const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body), signal: AbortSignal.timeout(60000) }); const j = await r.json(); if (!r.ok) throw Error(JSON.stringify(j.value).slice(0, 400)); return j.value; };
let sid, fails = 0; const ok = (n, v, i = '') => { if (!v) fails++; console.log(v ? 'PASS' : 'FAIL', n, v ? '' : JSON.stringify(i)); };
try {
  await until(() => call('GET', '/status'), 'driver');
  sid = (await call('POST', '/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: bin, args: [] } } } })).sessionId;
  const ev = (script, ...args) => call('POST', `/session/${sid}/execute/sync`, { script, args });
  await until(() => ev(`return !!window.forgePad && !!document.querySelector('.tab')`), 'app ready');
  if (await ev(`return window.forgePad.settings.vault`) !== vault) throw Error('not using the temporary vault');
  const chunks = readdirSync(repo + '/dist/assets').filter((x) => /^docx.*\.js$/.test(x));
  // The parts of the .docx made from a note's text.
  const word = async (md) => {
    const b64 = await call('POST', `/session/${sid}/execute/async`, { script: `const d = arguments[3]; (async () => { for (const c of arguments[2]) { const m = await import('/assets/' + c); if (m.markdownToDocx) return m.markdownToDocx(arguments[0], { title: 'n', path: arguments[1] }); } throw Error('no Word export in the build'); })().then(d, (e) => d('error: ' + e))`, args: [md, vault + '/n.md', chunks] });
    const zip = Buffer.from(b64, 'base64'), files = {};
    for (let at = zip.indexOf('PK\x01\x02', 0, 'latin1'); at >= 0 && zip.readUInt32LE(at) === 0x02014b50;) {
      const size = zip.readUInt32LE(at + 20), nl = zip.readUInt16LE(at + 28), from = zip.readUInt32LE(at + 42);
      const start = from + 30 + zip.readUInt16LE(from + 26) + zip.readUInt16LE(from + 28), raw = zip.subarray(start, start + size);
      files[zip.toString('utf8', at + 46, at + 46 + nl)] = zip.readUInt16LE(at + 10) ? inflateRawSync(raw) : raw;
      at += 46 + nl + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    }
    const doc = files['word/document.xml']?.toString() || '';
    const paras = [...doc.matchAll(/<w:p>.*?<\/w:p>/gs)].map((m) => ({ text: [...m[0].matchAll(/<w:t[^>]*>([^<]*)/g)].map((t) => t[1]).join(''), left: +(/<w:ind [^>]*w:left="(\d+)"/.exec(m[0])?.[1] ?? 0), item: m[0].includes('<w:numPr>') }));
    return { doc, para: (t) => paras.find((p) => p.text === t) || {}, media: Object.keys(files).filter((f) => f.startsWith('word/media/')).length, b64: String(b64).slice(0, 200) };
  };

  // ---- code in lists and quotes
  const w = await word('```js\ntop\n```\n\n1. step\n\n   ```sh\n   one\n   ```\n\n   - inner\n\n     ```sh\n     two\n     ```\n\n2. ```sh\n   three\n   ```\n3. last\n\n> quoted\n>\n> ```sh\n> four\n> ```\n');
  ok('code outside a list stays at the margin', w.para('top').left === 120, w.para('top'));
  ok('code in a list item starts under its text', w.para('one').left === 840, [w.para('one'), w.b64]);
  ok('and in a list inside it, further in', w.para('two').left === 1560, w.para('two'));
  ok('an item that starts with code keeps its number', !w.para('three').item && [...w.doc.matchAll(/<w:numPr>/g)].length === 4, w.para('three'));
  ok('code in a quote lines up with the quote', w.para('four').left === 520, w.para('four'));

  // ---- pictures from the web
  const note = `![one](${web}/a.png)\n\n![again](${web}/a.png)\n\n![moved](${web}/moved.png)\n\n![svg](${web}/s.svg)\n\n![gone](${web}/none.png)\n\n![fake](${web}/page.png)\n`;
  const choose = (v) => ev(`window.forgePad.settings.pictureChoices = arguments[0]`, v === null ? {} : { [vault + '/n.md']: { web: v } });
  for (const [answer, name] of [[null, 'not answered yet'], [false, 'answered no']]) {
    await choose(answer); asked = [];
    const d = (await word(note)).doc;
    ok(`${name}: nothing is asked of the website`, asked.length === 0 && !d.includes('<w:drawing>') && d.includes('[image: one]'), asked);
  }
  await choose(true); asked = [];
  const p = await word(note);
  ok('answered yes: the pictures are in the document', (p.doc.match(/<w:drawing>/g) || []).length === 4 && p.media > 0, [p.media, p.b64]);
  ok('one that’s missing or isn’t a picture is described', p.doc.includes('[image: gone]') && p.doc.includes('[image: fake]') && !p.doc.includes('[image: one]'));
  ok('the same picture is downloaded once', asked.filter((u) => u === '/a.png').length === 2, asked); // itself, and where moved.png leads
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise((r) => drv.once('exit', r)); drv.kill(); await gone; site.close(); }
process.exit(fails ? 1 : 0);
