// JPEG XL pictures: shown in Rendered mode through ForgePad's own decoder (the fpimg scheme),
// and turned into JPEG copies for an HTML export.
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, existsSync } from 'node:fs';
import { bin, dir as S, port, repo } from './env.mjs';

const home = mkdtempSync(S + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev';
for (const d of [vault, conf]) mkdirSync(d, { recursive: true });
writeFileSync(conf + '/settings.json', JSON.stringify({ vault, floatWindows: false, defaultMode: 'source', checkUpdates: false, historyEnabled: false, remoteImages: false, templatePlacesAsked: { [vault]: true } }));
copyFileSync(repo + '/src-tauri/tests/fixtures/alpha.jxl', vault + '/cat.jxl');
writeFileSync(vault + '/fake.jxl', 'not a picture');
const note = vault + '/note.md', TEXT = '# Pictures\n\n![a cat](cat.jxl)\n\nafter\n';
writeFileSync(note, TEXT);
const drv = spawn('WebKitWebDriver', ['--port=' + port], { env: { ...process.env, TAURI_WEBVIEW_AUTOMATION: 'true', XDG_CONFIG_HOME: home + '/config', XDG_DATA_HOME: home + '/data', XDG_CACHE_HOME: home + '/cache' }, stdio: 'ignore' });
const until = async (f, what, ms = 15000) => { const end = Date.now() + ms; let last; for (;;) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } if (Date.now() > end) throw Error('timeout: ' + what + ' ' + (last?.message ?? '')); await new Promise((r) => setTimeout(r, 50)); } };
const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000) }); const j = await r.json(); if (!r.ok) throw Error(JSON.stringify(j.value).slice(0, 400)); return j.value; };
let sid, fails = 0; const ok = (n, v, i = '') => { if (!v) fails++; console.log(v ? 'PASS' : 'FAIL', n, v ? '' : JSON.stringify(i)); };
try {
  await until(() => call('GET', '/status'), 'driver');
  sid = (await call('POST', '/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: bin, args: [] } } } })).sessionId;
  const ev = (script, ...args) => call('POST', `/session/${sid}/execute/sync`, { script, args });
  const evAsync = (script, ...args) => call('POST', `/session/${sid}/execute/async`, { script, args });
  await until(() => ev(`return !!window.forgePad && !!document.querySelector('.tab')`), 'app ready');
  if (await ev(`return window.forgePad.settings.vault`) !== vault) throw Error('not using the temporary vault');
  const run = (x) => ev(`void window.forgePad.run(arguments[0])`, x);

  await ev(`void window.forgePad.openPaths([arguments[0]])`, note);
  await until(async () => (await ev(`return window.forgePad.view.state.doc.toString()`)) === TEXT, 'note open');
  await run('view.rendered');
  const img = await until(() => ev(`const i=document.querySelector('.cm-lp-img');return i&&i.naturalWidth>0&&{w:i.naturalWidth,h:i.naturalHeight,src:i.src}`), 'picture drawn');
  ok('a .jxl picture is drawn at its size', img.w === 320 && img.h === 200, img);
  ok('through ForgePad\'s decoder', /^(fpimg:|http:\/\/fpimg\.localhost\/)/.test(img.src), img.src);
  const px = await evAsync(`const d=arguments[arguments.length-1];const i=new Image();i.crossOrigin='anonymous';i.onload=()=>{const c=document.createElement('canvas');c.width=i.naturalWidth;c.height=i.naturalHeight;const g=c.getContext('2d');g.drawImage(i,0,0);d([...g.getImageData(0,0,1,1).data,...g.getImageData(60,100,1,1).data])};i.onerror=()=>d('error');i.src=arguments[0]`, img.src);
  ok('its colours and transparency come through, and a page can read it', Array.isArray(px) && px[3] === 0 && px[4] > 200 && px[7] === 255, px);

  const status = (p) => evAsync(`const d=arguments[arguments.length-1];fetch(arguments[0]).then(r=>d(r.status),()=>d('refused'))`, img.src.replace(/cat\.jxl$/, p));
  ok('only .jxl files are served', [403, 'refused'].includes(await status('note.md')), await status('note.md'));
  ok('a broken .jxl is an error, not a crash', [404, 'refused'].includes(await status('fake.jxl')), await status('fake.jxl'));

  // HTML export: a JPEG copy next to the page
  const out = home + '/export/note.html';
  mkdirSync(home + '/export');
  const html = await evAsync(`const d=arguments[arguments.length-1];window.forgePad.standaloneHtml(arguments[0],'md','Pictures',{path:arguments[1],out:arguments[2]}).then(d,(e)=>d('ERR '+e))`, TEXT, note, out);
  const jpg = home + '/export/note_files/cat.jpg';
  ok('HTML export links a JPEG copy', html.includes('src="note_files/cat.jpg"'), html.match(/<img[^>]*>/)?.[0] || html.slice(0, 300));
  const bytes = existsSync(jpg) ? readFileSync(jpg) : Buffer.alloc(0);
  ok('the copy is a JPEG', bytes[0] === 0xff && bytes[1] === 0xd8, bytes.subarray(0, 4));
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise((r) => drv.once('exit', r)); drv.kill(); await gone; }
process.exit(fails ? 1 : 0);
