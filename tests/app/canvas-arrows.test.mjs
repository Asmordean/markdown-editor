import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { bin, dir as S, port } from './env.mjs';

const home = mkdtempSync(S + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev';
mkdirSync(vault); mkdirSync(conf, { recursive: true });
writeFileSync(conf + '/settings.json', JSON.stringify({ vault, floatWindows: false, defaultMode: 'source', checkUpdates: false, historyEnabled: false }));
const card = (id, x, y) => ({ id, type: 'text', text: 'Card ' + id, x, y, width: 200, height: 120 });
writeFileSync(vault + '/board.canvas', JSON.stringify({ nodes: [card('a', 0, 0), card('b', 500, 0), card('c', 500, 320), card('d', 0, 320)], edges: [
  { id: 'e1', fromNode: 'a', fromSide: 'right', toNode: 'b', toSide: 'left' }, { id: 'e2', fromNode: 'd', toNode: 'c', color: '4' }] }));
const drv = spawn('WebKitWebDriver', ['--port=' + port], { env: { ...process.env, TAURI_WEBVIEW_AUTOMATION: 'true', XDG_CONFIG_HOME: home + '/config', XDG_DATA_HOME: home + '/data', XDG_CACHE_HOME: home + '/cache' }, stdio: 'ignore' });
const until = async (f, what, ms = 20000) => { const end = Date.now() + ms; let last; for (;;) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } if (Date.now() > end) throw Error('timeout: ' + what + ' ' + (last?.message ?? '')); await new Promise(r => setTimeout(r, 50)); } };
const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000) }); const j = await r.json(); if (!r.ok) throw Error(JSON.stringify(j.value).slice(0, 400)); return j.value; };
let sid, fails = 0; const ok = (n, v, i = '') => { if (!v) fails++; console.log(v ? 'PASS' : 'FAIL', n, v ? '' : JSON.stringify(i)); };
try {
  await until(() => call('GET', '/status'), 'driver');
  sid = (await call('POST', '/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: bin, args: [] } } } })).sessionId;
  const ev = (script, ...args) => call('POST', `/session/${sid}/execute/sync`, { script, args });
  await until(() => ev(`return !!window.forgePad && !!document.querySelector('.tab')`), 'app ready');
  if (await ev(`return window.forgePad.settings.vault`) !== vault) throw Error('not using the temporary vault');
  const open = (paths) => ev(`void window.forgePad.openPaths(arguments[0])`, paths);
  const canvas = () => until(() => ev(`const c=document.querySelector('.cv');return !!c&&!c.hidden&&/board/.test(document.querySelector('.tab.active').textContent)`), 'canvas shown');
  await open([vault + '/board.canvas']); await canvas();
  const doc = async () => JSON.parse(await ev(`return window.forgePad.view.state.doc.toString()`));
  const edge = async (id) => (await doc()).edges.find((e) => e.id === id);
  const mid = (q) => ev(`const r=document.querySelector(arguments[0]).getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2,r.width,r.height]`, q);
  const R = (v) => v.slice(0, 2).map(Math.round);
  const act = (actions) => call('POST', `/session/${sid}/actions`, { actions: [{ type: 'pointer', id: 'm', parameters: { pointerType: 'mouse' }, actions }] });
  const to = ([x, y]) => ({ type: 'pointerMove', duration: 0, x: Math.round(x), y: Math.round(y) }), down = { type: 'pointerDown', button: 0 }, up = { type: 'pointerUp', button: 0 };
  const drag = (a, b) => act([to(a), down, to([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]), to(b), up]);
  const dbl = (p) => act([to(p), down, up, down, up]);
  const keys = (...k) => call('POST', `/session/${sid}/actions`, { actions: [{ type: 'key', id: 'k', actions: [...k.map((value) => ({ type: 'keyDown', value })), ...k.reverse().map((value) => ({ type: 'keyUp', value }))] }] });
  const painted = () => call('POST', `/session/${sid}/execute/async`, { script: 'const d=arguments[0];requestAnimationFrame(()=>requestAnimationFrame(()=>d(true)))', args: [] });
  const shot = async (n) => { await painted(); writeFileSync(`${S}/${n}.png`, Buffer.from(await call('GET', `/session/${sid}/screenshot`), 'base64')); };
  const node = (id) => `.cv-node[data-id="${id}"]`, head = (id) => `.cv-eend[data-edge="${id}"][data-end="to"] .cv-egrab`, tail = (id) => `.cv-eend[data-edge="${id}"][data-end="from"] .cv-egrab`;
  // a point on an arrow's line, halfway
  // (the first point from the middle out that nothing covers: a card or the edge of a small window can)
  const onLine = (id) => ev(`const p=document.querySelector('.cv-ehit[data-edge="'+arguments[0]+'"]'),L=p.getTotalLength();
    // From the board's own transform: older WebKitGTK (Ubuntu 22.04) gets getScreenCTM wrong here.
    const w=document.querySelector('.cv-world'),t=new DOMMatrix(getComputedStyle(w).transform),b=w.parentElement.getBoundingClientRect();
    const at=(f)=>{const q=p.getPointAtLength(L*f);return [b.left+w.offsetLeft+t.e+q.x*t.a, b.top+w.offsetTop+t.f+q.y*t.d]};
    for (const f of [.5,.45,.55,.4,.6,.35,.65,.3,.7,.25,.75]) { const [x,y]=at(f); if (document.elementFromPoint(x,y)?.closest?.('.cv-e[data-edge="'+arguments[0]+'"]')) return [x,y]; }
    const [x,y]=at(.5), e=document.elementFromPoint(x,y);
    throw Error('nothing of the arrow is free to click; at its middle ('+Math.round(x)+','+Math.round(y)+') is '+(e?e.tagName+'.'+e.getAttribute('class'):'nothing')+' in a '+innerWidth+'x'+innerHeight+' window');`, id);
  const a = await mid(node('a')), b = await mid(node('b')), c = await mid(node('c')), d = await mid(node('d'));
  const blank = [(a[0] + b[0]) / 2, (a[1] + d[1]) / 2];
  await shot('arrows-plain');

  await dbl(blank); await painted();
  ok('double-click on empty board does nothing', (await doc()).nodes.length === 4 && !(await ev(`return !!document.querySelector('.cv-edit')`)), (await doc()).nodes.length);
  await dbl(a); await until(() => ev(`return !!document.querySelector('.cv-node[data-id="a"] .cv-edit')`), 'card editor'); ok('double-click on a card still edits it', true);
  await act([to(blank), down, up]); await until(() => ev(`return !document.querySelector('.cv-edit')`), 'editor closed');

  const st = await ev(`const h=document.querySelector('.cv-e[data-edge=e1] .cv-ahead'),s=getComputedStyle(h);return [s.fill,s.stroke]`);
  ok('arrowhead border matches its fill', st[0] === st[1], st);
  await act([to(await onLine('e1')), down, up]); await until(() => ev(`return document.querySelector('.cv-e[data-edge=e1]').classList.contains('sel')`), 'arrow selected');
  ok('a selected arrow is not dashed', await ev(`return getComputedStyle(document.querySelector('.cv-e.sel .cv-edge')).strokeDasharray`) === 'none'); await shot('arrows-selected');

  await drag(await mid(head('e1')), [c[0], c[1] - c[3] / 2 + 12]);
  ok('dragging a head moves it to another card', (await edge('e1')).toNode === 'c' && (await edge('e1')).toSide === 'top', await edge('e1'));
  await keys('\uE009', 'z'); await until(async () => (await edge('e1')).toNode === 'b', 'undo', 5000); ok('one undo puts it back', (await edge('e1')).toSide === 'left', await edge('e1'));
  await drag(await mid(head('e1')), blank); ok('dropping on empty board changes nothing', (await edge('e1')).toNode === 'b' && (await doc()).edges.length === 2, await edge('e1'));
  ok('and the arrow is visible again', !(await ev(`return !!document.querySelector('.cv-e.moving, .cv-e.temp')`)));
  await drag(await mid(head('e1')), [b[0], b[1] + b[3] / 2 + 10]); ok('dropping just beside another side of the same card works', (await edge('e1')).toNode === 'b' && (await edge('e1')).toSide === 'bottom', await edge('e1'));
  await drag(await mid(head('e2')), [b[0] + b[2] / 2 - 8, b[1]]); ok('works for an arrow without saved sides, keeping its colour', (await edge('e2')).toNode === 'b' && (await edge('e2')).toSide === 'right' && (await edge('e2')).color === '4', await edge('e2'));

  await act([to(await onLine('e1')), down, up]); await until(() => ev(`return document.querySelector('.cv-eend.plain.sel')?.dataset.edge==='e1'`), 'tail grip'); await shot('arrows-moved');
  await drag(await mid(tail('e1')), [d[0], d[1] - d[3] / 2 + 10]); ok('the other end of a selected arrow moves too', (await edge('e1')).fromNode === 'd' && (await edge('e1')).fromSide === 'top', await edge('e1'));

  const h = await mid(node('b') + ' .cv-handle.right'); // an arrowhead sits here: the half of the dot on the card still starts a new arrow
  await drag([h[0] - 3, h[1]], [c[0] + c[2] / 2 - 8, c[1]]); const es = (await doc()).edges;
  ok('a card dot still makes a new arrow', es.length === 3 && es[2].fromNode === 'b' && es[2].toNode === 'c' && es[2].toSide === 'right', es);
  for (const [what, at] of [['line', await onLine('e1')], ['head', await mid(head('e1'))]]) {
    await dbl(at); await until(() => ev(`return document.querySelector('.modal h2')?.textContent==='Arrow label'`), 'label prompt from the ' + what, 5000); ok(`double-click on the ${what} edits the label`, true);
    await ev(`document.querySelector('.dlg-x').click()`); await until(() => ev(`return !document.querySelector('.modal')`), 'prompt closed');
  }
  ok('nothing else changed', (await doc()).nodes.length === 4 && (await doc()).edges.length === 3);
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise(r => drv.once('exit', r)); drv.kill(); await gone; }
process.exit(fails ? 1 : 0);
