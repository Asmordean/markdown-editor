import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { bin, dir as S, port } from './env.mjs';

const home = mkdtempSync(S + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev';
for (const d of [vault, conf]) mkdirSync(d, { recursive: true });
writeFileSync(conf + '/settings.json', JSON.stringify({ vault, floatWindows: false, defaultMode: 'source', checkUpdates: false, historyEnabled: false, templatesSetup: { [vault]: true }, minimapWarn: false }));
const part = (i) => `## Section ${i}\n\nSome **bold** and *italic* text, \`code\` and a [link](https://example.org/${i}).\n\n\`\`\`js\nfunction f${i}() {\n  return ${i};\n}\n\`\`\`\n\n`;
writeFileSync(vault + '/long.md', '# Long\n\n' + Array.from({ length: 400 }, (_, i) => part(i)).join(''));
const drv = spawn('WebKitWebDriver', ['--port=' + port], { env: { ...process.env, TAURI_WEBVIEW_AUTOMATION: 'true', XDG_CONFIG_HOME: home + '/config', XDG_DATA_HOME: home + '/data', XDG_CACHE_HOME: home + '/cache' }, stdio: 'ignore' });
const until = async (f, what, ms = 20000) => { const end = Date.now() + ms; let last; for (;;) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } if (Date.now() > end) throw Error('timeout: ' + what + ' ' + (last?.message ?? '')); await new Promise(r => setTimeout(r, 50)); } };
const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000) }); const j = await r.json(); if (!r.ok) throw Error(JSON.stringify(j.value).slice(0, 400)); return j.value; };
let sid, fails = 0; const ok = (n, v, i = '') => { if (!v) fails++; console.log(v ? 'PASS' : 'FAIL', n, v ? '' : JSON.stringify(i)); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
try {
  await until(() => call('GET', '/status'), 'driver');
  sid = (await call('POST', '/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: bin, args: [] } } } })).sessionId;
  const ev = (script, ...args) => call('POST', `/session/${sid}/execute/sync`, { script, args });
  const frames = () => call('POST', `/session/${sid}/execute/async`, { script: 'const d=arguments[0];let n=4;const f=()=>n--?requestAnimationFrame(f):d(true);f()', args: [] });
  await until(() => ev(`return !!window.forgePad && !!document.querySelector('.tab')`), 'app ready');
  await ev(`void window.forgePad.openPaths([arguments[0]])`, vault + '/long.md');
  await until(() => ev(`return window.forgePad.view.state.doc.lines > 4000`), 'open');
  await sleep(500); await frames();
  // a fingerprint of what's drawn: inked pixels, per tenth of the canvas height, and the colours used
  const pic = () => ev(`const c=document.querySelector('.cm-minimap-gutter canvas');if(!c)return null;const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let ink=0;const bands=Array(10).fill(0),cols=new Set();for(let i=3;i<d.length;i+=4)if(d[i]>0){ink++;bands[Math.floor((i/4/c.width)/c.height*10)]++;cols.add(d[i-3]+','+d[i-2]+','+d[i-1])}return {ink,bands:bands.join(','),colors:cols.size,w:c.width,h:c.height}`);
  const one = () => ev(`return document.querySelectorAll(".cm-minimap-gutter").length+","+document.querySelectorAll(".cm-minimap-overlay").length`);
  const top = () => ev(`return parseFloat(document.querySelector('.cm-minimap-overlay').style.top)||0`);
  const scroll = () => ev(`return window.forgePad.view.scrollDOM.scrollTop`);

  let p0 = await pic();
  ok('the minimap draws the note, in several colours', p0 && p0.ink > 2000 && p0.colors >= 4, p0);
  ok('one minimap, one position box', (await one()) === '1,1', await one());
  await ev(`const v=window.forgePad.view;v.dispatch({changes:{from:0,insert:'NEW LINE WITH LOTS OF TEXT TO SEE\\n'.repeat(6)}})`); await frames();
  let p1 = await pic();
  ok('typing redraws it', p1.ink !== p0.ink || p1.bands !== p0.bands, [p0, p1]);
  await ev(`window.forgePad.view.scrollDOM.scrollTop=40000`); await sleep(200); await frames();
  let p2 = await pic(), t2 = await top();
  ok('scrolling moves the box and the picture', t2 > 0 && p2.bands !== p1.bands, [t2, p1, p2]);
  // click near the top of the minimap
  await ev(`const g=document.querySelector('.cm-minimap-overlay-container'),r=g.getBoundingClientRect();g.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0,clientX:r.x+5,clientY:r.y+3}));window.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}))`); await sleep(200);
  ok('a click on the minimap scrolls there', (await scroll()) < 40000, await scroll());
  // drag the box down
  const s0 = await scroll();
  await ev(`const o=document.querySelector('.cm-minimap-overlay'),r=o.getBoundingClientRect();o.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0,clientX:r.x+3,clientY:r.y+3}));for(let k=1;k<=10;k++)window.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,clientX:r.x+3,clientY:r.y+3+k*8}));window.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}))`); await sleep(200);
  ok('dragging the box scrolls the note', (await scroll()) > s0 + 100, [s0, await scroll()]);
  // a selection shows
  await ev(`window.forgePad.view.scrollDOM.scrollTop=0`); await sleep(100); await frames();
  const p3 = await pic();
  await ev(`window.forgePad.view.dispatch({selection:{anchor:0,head:4000}})`); await frames();
  const p4 = await pic();
  ok('a selection shows in it', p4.bands !== p3.bands || p4.colors !== p3.colors, [p3, p4]);
  await ev(`window.forgePad.view.dispatch({selection:{anchor:0}})`); await frames();
  // fold the first code block from its gutter marker
  const p5 = await pic(), lines5 = await ev(`return document.querySelectorAll('.cm-foldGutter .cm-gutterElement span[title]').length`);
  await ev(`const m=[...document.querySelectorAll('.cm-foldGutter .cm-gutterElement span')].find(s=>s.title);m.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));m.dispatchEvent(new MouseEvent('click',{bubbles:true,button:0}))`); await frames();
  const p6 = await pic();
  ok('folding redraws it with the fold shut', p6.bands !== p5.bands, [lines5, p5, p6]);
  // theme change
  const p7 = await pic();
  await ev(`void window.forgePad.run('view.theme')`).catch(() => {});
  await ev(`document.documentElement.style.setProperty('--tx','#ff0000');document.documentElement.style.setProperty('--h','#00ff00');window.forgePad.view.dispatch({})`);
  await ev(`window.forgePad.view.dispatch({changes:{from:0,insert:'x'}})`); await frames();
  const p8 = await pic();
  ok('a new theme is picked up', p8.colors !== p7.colors || p8.bands !== p7.bands, [p7, p8]);
  // off and on
  for (let k = 0; k < 6; k++) { await ev(`void window.forgePad.run('view.minimap')`); await frames(); }
  ok('turned off and on again: still one of each', (await one()) === '1,1' && (await pic()).ink > 2000, [await one(), await pic()]);
  await ev(`void window.forgePad.run('view.minimap')`); await frames();
  ok('off: gone', (await one()) === '0,0', await one());
  await ev(`void window.forgePad.run('view.minimap')`); await frames();
  await ev(`void window.forgePad.run('view.rendered')`); await sleep(300); await frames();
  ok('Rendered mode has it too', (await pic())?.ink > 2000, await pic());
  writeFileSync(S + '/mm-draw.png', Buffer.from(await call('GET', `/session/${sid}/screenshot`), 'base64'));
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise(r => drv.once('exit', r)); drv.kill(); await gone; }
process.exit(fails ? 1 : 0);
