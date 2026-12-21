// The minimap's position box covers the lines on screen, also when lines wrap or are taller
// than others (it drifted further the further down the note, by the extra height above).
// Clicking and dragging in the minimap go to the lines under the pointer.
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { bin, dir as S, port } from './env.mjs';

const home = mkdtempSync(S + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev';
for (const d of [vault, conf]) mkdirSync(d, { recursive: true });
writeFileSync(conf + '/settings.json', JSON.stringify({ vault, checkUpdates: false, historyEnabled: false, templatePlacesAsked: { [vault]: true }, wrap: true, defaultMode: 'source', minimap: true }));
// every third line is a long paragraph that wraps over several screen lines
const long = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. '.repeat(5);
writeFileSync(vault + '/wrap.md', '# Wrap\n' + Array.from({ length: 900 }, (_, i) => (i % 3 ? `Line ${i + 2}` : `Line ${i + 2} ${long}`)).join('\n') + '\n');
const sect = (i) => `## Part ${i}\n\nText for part ${i}.\n\n| A | B |\n| --- | --- |\n| ${i} | x |\n| y | z |\n\n> quote ${i}\n\n`;
writeFileSync(vault + '/mixed.md', 'Mixed\n\n' + Array.from({ length: 120 }, (_, i) => sect(i)).join(''));
const drv = spawn('WebKitWebDriver', ['--port=' + port], { env: { ...process.env, TAURI_WEBVIEW_AUTOMATION: 'true', XDG_CONFIG_HOME: home + '/config', XDG_DATA_HOME: home + '/data', XDG_CACHE_HOME: home + '/cache' }, stdio: 'ignore' });
const until = async (f, what, ms = 20000) => { const end = Date.now() + ms; let last; for (;;) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } if (Date.now() > end) throw Error('timeout: ' + what + ' ' + (last?.message ?? '')); await new Promise((r) => setTimeout(r, 50)); } };
const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000) }); const j = await r.json(); if (!r.ok) throw Error(JSON.stringify(j.value).slice(0, 400)); return j.value; };
let sid, fails = 0; const ok = (n, v, i = '') => { if (!v) fails++; console.log(v ? 'PASS' : 'FAIL', n, v ? '' : JSON.stringify(i)); };
try {
  await until(() => call('GET', '/status'), 'driver');
  sid = (await call('POST', '/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: bin, args: [] } } } })).sessionId;
  const ev = (script, ...args) => call('POST', `/session/${sid}/execute/sync`, { script, args });
  const frames = () => call('POST', `/session/${sid}/execute/async`, { script: 'const d=arguments[0];let n=6;const f=()=>n--?requestAnimationFrame(f):d(true);f()', args: [] });
  await until(() => ev(`return !!window.forgePad && !!document.querySelector('.tab')`), 'app ready');
  if (await ev(`return window.forgePad.settings.vault`) !== vault) throw Error('not using the temporary vault');
  await ev(`void window.forgePad.openPaths([arguments[0]])`, vault + '/wrap.md');
  await until(() => ev(`return window.forgePad.view.state.doc.lines > 900 && !!document.querySelector('.cm-minimap-gutter canvas')?.fpRowAt`), 'open');
  // first and last line on screen, and the lines the box covers (by the minimap's rows; no folds here)
  const where = () => ev(`const v=window.forgePad.view,s=v.scrollDOM.getBoundingClientRect(),top=s.top-v.documentTop;
    const line=(h)=>v.state.doc.lineAt(v.lineBlockAtHeight(h).from).number,lineEnd=(h)=>v.state.doc.lineAt(v.lineBlockAtHeight(h).to).number;
    const o=document.querySelector('.cm-minimap-overlay'),c=document.querySelector('.cm-minimap-gutter canvas'),ot=parseFloat(o.style.top)||0,oh=o.getBoundingClientRect().height;
    return {first:line(top+2),last:line(top+v.scrollDOM.clientHeight-2),lastEnd:lineEnd(top+v.scrollDOM.clientHeight-2),boxFirst:Math.floor(c.fpRowAt(ot))+1,boxLast:Math.ceil(c.fpRowAt(ot+oh)),ot,oh}`);
  // (the last line on screen can be part of a block, such as a table: the box ends somewhere in it)
  const near = (w) => Math.abs(w.boxFirst - w.first) <= 2 && w.boxLast >= w.last - 2 && w.boxLast <= w.lastEnd + 2;
  const wrapped = await ev(`return window.forgePad.view.lineBlockAt(window.forgePad.view.state.doc.line(2).from).height > 2*window.forgePad.view.defaultLineHeight`);
  ok('the long lines wrap', wrapped);
  for (const f of [0, 0.25, 0.5, 0.75, 1]) {
    await ev(`const s=window.forgePad.view.scrollDOM;s.scrollTop=(s.scrollHeight-s.clientHeight)*arguments[0]`, f); await frames(); await frames();
    const w = await where();
    ok(`scrolled ${f * 100}%: the box covers the lines on screen`, near(w), w);
  }
  // a click in the minimap goes to the line under the pointer
  await ev(`const s=window.forgePad.view.scrollDOM;s.scrollTop=(s.scrollHeight-s.clientHeight)*0.4`); await frames(); await frames();
  const aim = await ev(`const g=document.querySelector('.cm-minimap-overlay-container'),r=g.getBoundingClientRect(),c=document.querySelector('.cm-minimap-gutter canvas');
    const y=r.height*0.85;g.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0,clientX:r.x+5,clientY:r.y+y}));window.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));return Math.floor(c.fpRowAt(y))+1`);
  await frames(); await frames();
  let w = await where();
  ok('a click in the minimap brings that line on screen', aim >= w.first && aim <= w.last, [aim, w]);
  ok('and the box follows', near(w), w);
  // dragging the box down by a third of the minimap
  const drag = await ev(`const o=document.querySelector('.cm-minimap-overlay'),r=o.getBoundingClientRect(),g=o.parentElement.getBoundingClientRect(),x=r.x+5,y=r.y+5,dy=g.height/3;
    o.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0,clientX:x,clientY:y}));
    for (let i=1;i<=6;i++) window.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,clientX:x,clientY:y+dy*i/6}));
    window.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));return [r.y-g.y, dy]`);
  await frames(); await frames();
  w = await where();
  ok('dragging the box moves the note with it', near(w) && w.first > aim, [drag, aim, w]);

  // Rendered mode: tables are one block for several lines, headings are taller
  await ev(`void window.forgePad.openPaths([arguments[0]])`, vault + '/mixed.md');
  await until(() => ev(`return window.forgePad.view.state.doc.toString().startsWith('Mixed')`), 'mixed');
  await ev(`void window.forgePad.run('view.rendered')`); await frames(); await frames();
  ok('Rendered mode draws the tables', await ev(`return document.querySelectorAll('.cm-content table').length > 0`));
  for (const f of [0.3, 0.6, 1]) {
    await ev(`const s=window.forgePad.view.scrollDOM;s.scrollTop=(s.scrollHeight-s.clientHeight)*arguments[0]`, f); await frames(); await frames();
    const w = await where();
    ok(`Rendered, scrolled ${f * 100}%: the box covers the lines on screen`, near(w), w);
  }
  // a fold: the minimap draws the folded lines as one row, and the box still lines up
  await ev(`const v=window.forgePad.view;v.dispatch({selection:{anchor:v.state.doc.line(3).from}});window.forgePad.run('view.source')`); await frames();
  await ev(`window.forgePad.view.focus()`);
  await call('POST', `/session/${sid}/actions`, { actions: [{ type: 'key', id: 'k', actions: [{ type: 'keyDown', value: '\uE009' }, { type: 'keyDown', value: '\uE00A' }, { type: 'keyDown', value: '[' }, { type: 'keyUp', value: '[' }, { type: 'keyUp', value: '\uE00A' }, { type: 'keyUp', value: '\uE009' }] }] });
  await frames(); await frames();
  const folded = await ev(`return document.querySelectorAll('.cm-foldPlaceholder').length`);
  if (folded) {
    await ev(`const s=window.forgePad.view.scrollDOM;s.scrollTop=(s.scrollHeight-s.clientHeight)*0.5`); await frames(); await frames();
    const w = await ev(`const v=window.forgePad.view,s=v.scrollDOM.getBoundingClientRect(),o=document.querySelector('.cm-minimap-overlay'),c=document.querySelector('.cm-minimap-gutter canvas');
      const b=v.lineBlockAtHeight(s.top-v.documentTop+2);return {line:v.state.doc.lineAt(b.from).number,row:Math.floor(c.fpRowAt(parseFloat(o.style.top))),top:parseFloat(o.style.top)}`);
    ok('with folds, the box sits on the rows on screen, not the line numbers', w.row < w.line - 100, w);
  } else ok('Ctrl+Alt+[ folds the sections', false);
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise((r) => drv.once('exit', r)); drv.kill(); await gone; }
process.exit(fails ? 1 : 0);
