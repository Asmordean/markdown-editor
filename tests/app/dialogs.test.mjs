import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { chrome, repo, dir as S, port as vitePort } from './env.mjs';

const until = async (f, what, ms = 10000) => { const end = Date.now() + ms; let last; for (;;) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } if (Date.now() > end) throw Error('timeout: ' + what + (last ? ' ' + last.message : '')); await new Promise(r => setTimeout(r, 20)); } };
const vite = spawn(repo + '/node_modules/.bin/vite', ['--port', String(vitePort), '--strictPort', '--host', '127.0.0.1'], { cwd: repo, stdio: 'ignore', env: { ...process.env, FORGEPAD_VITE_CACHE: S + '/vite' } });
const ch = spawn(chrome, ['--headless=new', '--no-sandbox', '--remote-debugging-port=0', '--user-data-dir=' + mkdtempSync(S + '/chrome-'), '--window-size=1280,820', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
let err = ''; ch.stderr.on('data', d => err += d);
let fails = 0; const ok = (n, v, info = '') => { if (!v) fails++; console.log(v ? 'PASS' : 'FAIL', n, v ? '' : info); };
let shot;
try {
  const port = await until(() => err.match(/127\.0\.0\.1:(\d+)/)?.[1], 'chromium', 20000);
  await until(async () => (await fetch(`http://127.0.0.1:${vitePort}/`)).ok, 'vite', 20000);
  const pg = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page');
  const ws = new WebSocket(pg.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
  let id = 0; const wait = new Map(), exc = [];
  ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id) wait.get(d.id)(d.result ?? d); else if (d.method === 'Runtime.exceptionThrown') exc.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text); };
  const cmd = (method, params = {}) => new Promise(r => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async e => { const r = await cmd('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description); return r.result?.value; };
  const q = s => JSON.stringify(s);
  const top = `[...document.querySelectorAll('.modal-wrap')].at(-1)`;
  const title = () => ev(`${top}?.querySelector('h2').textContent||''`);
  const rect = async s => JSON.parse(await ev(`(()=>{const r=${top}.querySelector(${q(s)}).getBoundingClientRect();return JSON.stringify({x:r.x,y:r.y,w:r.width,h:r.height})})()`));
  const mouse = (type, x, y, b = 'left') => cmd('Input.dispatchMouseEvent', { type, x, y, button: b, buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  const click = async s => { await until(() => ev(`!!${top}?.querySelector(${q(s)})`), 'button ' + s); await ev(`${top}.querySelector(${q(s)}).scrollIntoView({block:'nearest'})`); const r = await rect(s); await mouse('mousePressed', r.x + r.w / 2, r.y + r.h / 2); await mouse('mouseReleased', r.x + r.w / 2, r.y + r.h / 2); };
  const drag = async (dx, dy) => { const r = await rect('.dlg-bar'); const x = r.x + 60, y = r.y + r.h / 2; await mouse('mousePressed', x, y); await mouse('mouseMoved', x + dx / 2, y + dy / 2); await mouse('mouseMoved', x + dx, y + dy); await mouse('mouseReleased', x + dx, y + dy); };
  const esc = async () => { for (const type of ['keyDown', 'keyUp']) await cmd('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); };
  const run = async (c, t) => { await ev(`void window.forgePad.run(${q(c)})`); await until(async () => (await title()) === t, t + ' window'); };
  const vis = s => ev(`(()=>{const e=${top}?.querySelector(${q(s)});return !!e&&e.getClientRects().length>0})()`);
  const items = async () => JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('.tp-list .th-name')].map(e=>e.textContent))`));
  const closed = () => until(async () => !(await title()), 'all windows closed');
  const labels = {}; const note = async n => { labels[n] = JSON.parse(await ev(`JSON.stringify([...${top}.querySelectorAll('.bt')].map(b=>b.textContent.trim()))`)); };
  shot = async n => writeFileSync(`${S}/${n}.png`, Buffer.from((await cmd('Page.captureScreenshot')).data, 'base64'));
  await cmd('Runtime.enable'); await cmd('Page.navigate', { url: `http://127.0.0.1:${vitePort}/` });

  await until(async () => (await title()) === 'Welcome to ForgePad', 'first run', 20000);
  ok('first run has no X (a vault is required)', !(await vis('.dlg-x'))); await note('first run');
  await click('#fr-ok'); await until(() => ev(`!!document.querySelector('.tab')`), 'app');

  await run('settings.templates', 'Templates');
  ok('first use offers a choice', await vis('.tp-setup') && !(await vis('.dlg-tools'))); await note('setup'); await shot('1-setup');
  await click('[data-t=none]'); await until(() => vis('.tp-empty'), 'empty list');
  await click('.dlg-x'); await closed();
  await run('settings.templates', 'Templates');
  ok('choice is remembered', !(await vis('.tp-setup')) && await vis('.dlg-tools'));
  await click('.tp-empty [data-t=defaults]'); await until(async () => (await items()).length === 3, 'defaults');
  ok('defaults listed', (await items()).join() === 'Client note,Daily note,Meeting', (await items()).join());
  await note('templates');
  const tb = await ev(`[...${top}.querySelectorAll('.dlg-tools .bt')].map(b=>b.textContent).join()`); ok('toolbar buttons', tb === 'New,Import,Rename,Delete,Help', tb);
  ok('help hidden at first', !(await vis('.help'))); await click('[data-help]'); ok('Help shows it', await vis('.help')); await shot('2-templates-help'); await click('[data-help]'); ok('Help hides it', !(await vis('.help')));
  ok('buttons are above the list', (await rect('.dlg-tools')).y < (await rect('.tp-list')).y);

  let a = await rect('.modal'); await drag(-200, 90); let b = await rect('.modal');
  ok('dragging moves the window', Math.abs(b.x - a.x + 200) < 1 && Math.abs(b.y - a.y - 90) < 1 && Math.abs(a.w - b.w) < 1, JSON.stringify([a, b]));
  await drag(3000, 3000); b = await rect('.dlg-bar'); ok('stays reachable at the edge', b.x <= 1280 - 119 && b.y + b.h <= 821, JSON.stringify(b));
  await drag(-700, -600);

  await click('[data-t=rename]'); ok('rename asks which', /rename/.test(await ev(`${top}.querySelector('.tp-note').textContent`)) && await vis('.tp-note')); await shot('3-rename');
  await esc(); ok('Esc cancels only the rename', (await title()) === 'Templates' && !(await vis('.tp-note')));
  await click('[data-t=rename]'); await click('[data-p$="Meeting.md"]'); await until(async () => (await title()) === 'Rename template', 'rename prompt');
  await ev(`document.querySelector('#an-name').value='Team meeting'`); await click('#an-ok'); await until(async () => (await items()).includes('Team meeting'), 'renamed');
  ok('rename works', (await items()).join() === 'Client note,Daily note,Team meeting');
  await click('[data-t=delete]'); await click('[data-p$="Client note.md"]'); await until(async () => (await title()) === 'ForgePad', 'confirm'); await note('confirm');
  await click('.dlg-x'); await until(async () => (await title()) === 'Templates', 'back'); ok('X on the question cancels', (await items()).length === 3);
  await until(async () => !(await vis('.tp-note')), 'mode off');
  await click('[data-t=delete]'); await click('[data-p$="Client note.md"]'); await until(async () => (await title()) === 'ForgePad', 'confirm'); await click('.primary');
  await until(async () => (await items()).length === 2, 'deleted'); ok('delete works', true);
  await click('[data-t=new]'); await until(async () => (await title()) === 'New template', 'new prompt'); await click('.dlg-x'); await until(async () => (await title()) === 'Templates', 'back');
  ok('X on the name prompt cancels', (await items()).length === 2);

  const banner = () => ev(`(()=>{const b=document.getElementById('banner');return b.hidden?'':b.textContent+'|'+b.classList.contains('alert')+'|'+getComputedStyle(b).backgroundColor})()`);
  ok('no bar on a normal tab', !(await banner()));
  await click('[data-p$="Team meeting.md"]'); await closed(); await until(banner, 'template bar');
  ok('click opens it with the coloured bar', /^You are editing the template “Team meeting”\. New notes are saved as Meetings\/\d{4}\/\d{4}-\d\d-\d\d Title\.md\.\|true\|rgb\(74, 58, 18\)$/.test(await banner()), await banner());
  ok('the template is in the editor', (await ev(`window.forgePad.view.state.doc.toString()`)).includes('---\n# {{title}}')); await shot('4-bar');

  await run('settings.theme', 'Theme'); await note('theme');
  ok('theme buttons are above the list', (await rect('.dlg-tools')).y < (await rect('.th-list')).y);
  await click('[data-id=light]'); const alert = () => ev(`getComputedStyle(document.documentElement).getPropertyValue('--alertBackground').trim()`);
  ok('theme sets alertBackground', (await alert()) === '#ffe9b0', await alert()); await shot('5-theme-light');
  await click('.dlg-x'); await closed(); ok('X puts the old theme back', (await alert()) === '#4a3a12', await alert());
  await run('settings.theme', 'Theme'); await click('[data-id=forest]');
  for (const type of ['keyDown', 'keyUp']) await cmd('Input.dispatchKeyEvent', { type, key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
  ok('arrow keys still work after a click', (await alert()) === '#ffe9b0', await alert());
  await esc(); await closed(); ok('Esc puts the old theme back', (await alert()) === '#4a3a12');

  await run('settings.theme', 'Theme'); await click('[data-t=edit]'); await closed(); await until(async () => /theme/.test(await banner()), 'theme bar');
  ok('theme bar', (await banner()).startsWith('You are editing the theme “Dark”. Save to apply your changes.|true|rgb(74, 58, 18)'), await banner());
  await ev(`(()=>{const v=window.forgePad.view,d=v.state.doc.toString();v.dispatch({changes:{from:0,to:d.length,insert:d.replace('"name": "Dark"','"name": "Night"').replace('#4a3a12','#102030')}});window.forgePad.save()})()`);
  await until(async () => /Night.*rgb\(16, 32, 48\)/.test(await banner()), 'saved theme updates the bar'); ok('saving updates its name and colour', true); await shot('8-theme-bar');
  await run('settings.theme', 'Theme'); await click('[data-t=md]'); await closed(); await until(async () => /Markdown appearance/.test(await banner()), 'markdown bar'); ok('Markdown appearance bar', true);
  await ev(`window.forgePad.run('file.new')`); await until(async () => !(await banner()), 'bar gone'); ok('bar goes away on a normal tab', true);
  await run('settings.prefs', 'Preferences'); await note('preferences'); ok('preferences help hidden', !(await vis('.help'))); await shot('6-prefs'); await click('[data-help]'); ok('preferences help shown', await vis('.help'));
  const pr = () => rect('.dlg-help'), mr = () => rect('.modal'), near = (a, b) => Math.abs(a - b) < 1.5;
  let h = await pr(), d = await mr(); ok('help is on the right', near(h.x, d.x + d.w + 10) && h.x + h.w <= 1270.5, JSON.stringify([h, d]));
  console.log(await ev(`[...${top}.querySelector('.dlg-help').children].map(e=>e.tagName+': '+e.textContent.slice(0,60)).join('\\n')`));
  await shot('9-prefs-help');
  await drag(-150, 5); h = await pr(); d = await mr(); ok('help moves with the dialog', near(h.x, d.x + d.w + 10), JSON.stringify([h, d]));
  // Preferences is wide (like KDE's settings), so after the drag the help may fit on neither side: then it goes inside.
  await drag(600, 0); h = await pr(); d = await mr();
  const W = await ev(`innerWidth`), side = d.x + d.w + 320 <= W ? 'right' : d.x - 320 >= 0 ? 'left' : 'inside';
  const inside = await ev(`!!${top}.querySelector('.modal .dlg-help.inside')`);
  ok('help goes to the side with room (else inside)', side === 'right' ? near(h.x, d.x + d.w + 10) : side === 'left' ? near(h.x + h.w, d.x - 10) : inside, JSON.stringify([side, h, d]));
  await drag(-600, 0);
  await cmd('Emulation.setDeviceMetricsOverride', { width: 640, height: 500, deviceScaleFactor: 1, mobile: false });
  await until(() => ev(`!!${top}.querySelector('.modal .dlg-help.inside')`), 'help inside'); ok('help goes inside in a small window', await vis('.help')); await shot('10-small');
  await cmd('Emulation.clearDeviceMetricsOverride'); await until(() => ev(`!!${top}.querySelector(':scope > .dlg-help:not(.inside)')`), 'help beside again');
  await click('[data-help]'); ok('Help closes the panel', !(await vis('.dlg-help')));
  await click('.dlg-x'); await closed();
  await run('file.backupSettings', 'Remote Vault Sync'); await note('sync'); await click('[data-help]'); await shot('11-sync-help'); ok('sync buttons on top', (await rect('#bk-now')).y < (await rect('.prefs')).y); await shot('7-sync'); await click('#bk-done'); await closed();
  const long = Object.entries(labels).flatMap(([n, l]) => l.filter(x => x.replace('…', '').length > 12).map(x => n + ': ' + x));
  ok('button names are 12 characters or fewer', !long.length, long.join(', '));
  ok('no exceptions', !exc.length, exc.join('\n'));
} catch (e) { fails++; console.log('FAIL', e.message); await shot?.('fail'); }
finally { const gone = new Promise(r => ch.once('exit', r)); ch.kill(); vite.kill(); await gone; }
process.exit(fails ? 1 : 0);
