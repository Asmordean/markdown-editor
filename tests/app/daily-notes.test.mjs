import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, symlinkSync } from 'node:fs';
import { bin, dir as S, port } from './env.mjs';

const home = mkdtempSync(S + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev';
const outside = home + '/outside', T = vault + '/.template';
for (const d of [vault, conf, outside, T, vault + '/Journal']) mkdirSync(d, { recursive: true });
const p2 = (n) => String(n).padStart(2, '0'), day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return { y: String(d.getFullYear()), m: p2(d.getMonth() + 1), name: `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}` }; };
const at = (d) => `${vault}/Journal/${d.y}/${d.m}/${d.name}.md`, today = day(0), tomorrow = day(1), yesterday = day(-1);
// the owner's situation: the setting still says Daily, the folder was renamed, the template has no settings block
writeFileSync(conf + '/settings.json', JSON.stringify({ vault, floatWindows: false, defaultMode: 'source', checkUpdates: false, historyEnabled: false, dailyFolder: 'Daily', dailyFormat: 'YYYY-MM-DD', dailyTemplate: 'Daily note', templatesSetup: { [vault]: true } }));
writeFileSync(T + '/Daily note.md', '# {{date:dddd, MMMM D, YYYY}}\n\n[[{{yesterday}}]] [[{{tomorrow}}]]\n\n- {{cursor}}\n');
writeFileSync(T + '/Client note.md', '# {{title}}\r\nmy own client text\r\n');
writeFileSync(T + '/Mine.md', 'custom\n');
writeFileSync(T + '/Meeting.md', '---\nfolder: Meetings/{{date:YYYY}}\nfilename: {{date:YYYY-MM-DD}} {{title}}\ntags: work\n---\n# {{title}}\n');
writeFileSync(`${vault}/Journal/${yesterday.name}.md`, '# old flat note\n');
symlinkSync(outside, vault + '/Out');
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
  const run = (c) => ev(`void window.forgePad.run(arguments[0])`, c);
  const wiki = (target) => ev(`window.dispatchEvent(new CustomEvent('fp-wiki',{detail:{target:arguments[0]}}))`, target);
  const tab = () => ev(`const t=window.forgePad.tabs.find((t,i)=>document.querySelectorAll('.tab')[i].classList.contains('active'));return t?.path||t?.name`);
  const onTab = async (p, w) => { try { await until(async () => (await tab()) === p, w, 6000); } catch (e) { throw Error(`${e.message}: on ${await tab()}, dialog: ${await dialog()}`); } };
  const dialog = () => ev(`return [...document.querySelectorAll('.modal')].at(-1)?.textContent||''`);
  const close = async () => { await ev(`[...document.querySelectorAll('.dlg-x')].at(-1)?.click()`); await until(async () => !(await dialog()), 'dialog closed'); };
  const bar = () => ev(`const b=document.getElementById('banner');return b.hidden?'':(b.classList.contains('bad')?'BAD ':'')+b.textContent`);
  const painted = () => call('POST', `/session/${sid}/execute/async`, { script: 'const d=arguments[0];requestAnimationFrame(()=>requestAnimationFrame(()=>d(true)))', args: [] });
  const shot = async (n) => { await painted(); writeFileSync(`${S}/${n}.png`, Buffer.from(await call('GET', `/session/${sid}/screenshot`), 'base64')); };
  const daily = T + '/Daily note.md', read = (f) => readFileSync(f, 'utf8');
  const tree = (d) => readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.parentPath + '/' + e.name).sort();

  await until(async () => /Update your templates/.test(await dialog()), 'the offer', 8000); await shot('tpl-offer');
  const offer = await dialog(); ok('offers only the ready-made templates without the lines', /Daily note/.test(offer) && /Client note/.test(offer) && !/Meetings/.test(offer) && !/Mine/.test(offer), offer);
  ok('nothing changed before answering', !read(daily).startsWith('---'));
  await ev(`document.querySelector('#tu-ok').click()`); await until(() => read(T + '/Client note.md').startsWith('---') && read(daily).startsWith('---'), 'updated');
  ok('own text and line endings are kept', read(T + '/Client note.md') === '---\r\nfolder: Clients\r\nfilename: {{title}} {{date:YYYY-MM-DD}}\r\n---\r\n# {{title}}\r\nmy own client text\r\n', read(T + '/Client note.md'));
  ok('a custom template is untouched', read(T + '/Mine.md') === 'custom\n');
  await run('note.today'); await onTab(at(today), "today's note");
  ok('today goes to Journal/year/month', existsSync(at(today)) && !existsSync(vault + '/Daily'));
  ok('the settings lines stay out of the note', read(at(today)).startsWith('# ') && read(at(today)).includes(`[[${yesterday.name}]] [[${tomorrow.name}]]`), read(at(today)));
  ok('the old template got the lines, with Journal', read(daily).startsWith('---\nfolder: Journal/{{date:YYYY}}/{{date:MM}}\nfilename: {{date:YYYY-MM-DD}}\n---\n# {{date:dddd'), read(daily));
  await wiki(tomorrow.name); await onTab(at(tomorrow), 'tomorrow'); ok("a link to tomorrow makes tomorrow's daily note", read(at(tomorrow)).includes(`[[${today.name}]]`), read(at(tomorrow)));
  await wiki('2027-01-01'); await onTab(vault + '/Journal/2027/01/2027-01-01.md', 'new year'); ok('it crosses into a new year, whose link back is right', read(vault + '/Journal/2027/01/2027-01-01.md').includes('[[2026-12-31]]'));
  await run('note.prevDay'); await onTab(vault + '/Journal/2026/12/2026-12-31.md', 'day before'); ok('previous day crosses back', true);
  await wiki(yesterday.name); await onTab(`${vault}/Journal/${yesterday.name}.md`, 'old note'); ok('an old note in the plain folder is found, not duplicated', !existsSync(at(yesterday)));
  await open([at(today)]); await onTab(at(today), 'today again'); await run('note.prevDay'); await onTab(`${vault}/Journal/${yesterday.name}.md`, 'old note by day'); ok('previous day finds the old note too', !existsSync(at(yesterday)));
  await wiki('Some idea'); await until(() => existsSync(vault + '/Journal/Some idea.md'), 'plain link'); ok('other links still make plain notes', true);

  // editing the template
  await open([daily]); await onTab(daily, 'template');
  const outline = () => ev(`return [...document.querySelectorAll('#outline-list button, #outline-list .ol')].map(e=>e.textContent).join('|')`);
  await until(async () => /dddd/.test(await outline()), 'outline'); ok('the lines are not a heading in the Outline', !/folder|filename/.test(await outline()), await outline());
  ok('the bar shows where notes go', (await bar()).includes(`New notes are saved as Journal/${today.y}/${today.m}/${today.name}.md.`), await bar()); await shot('tpl-good');
  const good = read(daily), setLines = (folder, filename) => ev(`const v=window.forgePad.view,d=v.state.doc,n='---\\nfolder: '+arguments[0]+'\\nfilename: '+arguments[1]+'\\n---\\n# x\\n';
    v.dispatch({changes:{from:0,to:d.length,insert:n},selection:{anchor:10}});`, folder, filename);
  const leave = (n) => ev(`const v=window.forgePad.view;v.dispatch({selection:{anchor:v.state.doc.line(arguments[0]).from}})`, n);
  const F = 'Journal', N = '{{date:YYYY-MM-DD}}';
  const bad = [['../out', N], ['Journal/../../out', N], ['/etc', N], ['~/x', N], ['C:/x', N], ['a\\b', N], ['.template', N], ['.versionhistory/x', N], ['CON', N], ['a//b', N], ['x ', '..'], ['{{nope}}', N], ['{{cursor}}', N],
    ['{{date:[..]}}/x', N], ['{{date:[..]/[..]}}', N], ['{{date:[/etc]}}', N], [F, 'a/b'], [F, '{{date:HH:mm}}'], [F, ''], [F, '{{date:[../../x]}}'], [F, '.hidden']];
  const missed = [];
  for (const [f, n] of bad) { await leave(5); await setLines(f, n); await leave(5); if (!(await bar()).startsWith('BAD ')) missed.push([f, n, await bar()]); }
  ok(`${bad.length} bad paths are all refused in the bar`, !missed.length, missed);
  await leave(5); await setLines('Journal', N); await leave(2);
  // type on the folder line without leaving it
  await ev(`const v=window.forgePad.view,l=v.state.doc.line(2);v.dispatch({changes:{from:l.from,to:l.to,insert:'folder: ../../outside'},selection:{anchor:l.from+21}})`); await painted();
  ok('no complaint while still typing on the line', !(await bar()).startsWith('BAD'), await bar()); await leave(3); ok('checked when the caret leaves the line', (await bar()).startsWith('BAD'), await bar()); ok('with a clear message', /isn’t allowed, as notes have to stay inside the vault/.test(await bar()), await bar()); await shot('tpl-bad');
  await run('file.save'); await until(async () => /wasn’t saved/.test(await dialog()), 'refusal', 5000); ok('saving is refused, with the reason', /inside the vault/.test(await dialog()), await dialog()); await close(); ok('the file on disk is unchanged', read(daily) === good);

  // a link in the vault that leads out
  await setLines('Out/{{date:YYYY}}', '{{date:YYYY-MM-DD}} linked'); await run('file.save'); await until(() => read(daily).includes('Out/'), 'template saved');
  await run('note.today'); await until(async () => /outside your vault/.test(await dialog()), 'refused', 5000); await close(); ok('a folder that is a link out of the vault is refused when the note is made', tree(outside).length === 0, tree(outside));
  await wiki('../outside/x'); await until(async () => /can’t be used as a note name/.test(await dialog()), 'link refused', 5000); await close();
  await wiki('Out/evil'); await until(async () => /outside your vault/.test(await dialog()), 'link through symlink refused', 5000); await close(); ok('[[links]] can’t create notes outside either', tree(outside).length === 0, tree(outside));

  // another template, with a title
  const pick = async () => { await run('note.fromTemplate'); await until(() => ev(`return !!document.querySelector('.palette-in')`), 'picker'); await ev(`const i=document.querySelector('.palette-in');i.value='Meeting';i.dispatchEvent(new Event('input',{bubbles:true}))`); await until(() => ev(`return /Meeting/.test(document.querySelector('.pi.on')?.textContent||'')`), 'Meeting listed'); await ev(`document.querySelector('.palette-in').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`); await until(() => ev(`return !!document.querySelector('#an-name')`), 'title prompt'); };
  const name = async (v) => { await ev(`document.querySelector('#an-name').value=arguments[0];document.querySelector('#an-ok').click()`, v); };
  await pick(); await name('../../outside/pwn'); await until(async () => /title can’t contain/.test(await dialog()), 'title refused', 5000); await close(); ok('a title can’t lead out of the vault', tree(outside).length === 0 && !existsSync(vault + '/Meetings'));
  const mt = `${vault}/Meetings/${today.y}/${today.name} Budget.md`;
  await pick(); await name('Budget'); await onTab(mt, 'meeting'); ok('other templates use their folder and name, and keep other properties', read(mt) === '---\ntags: work\n---\n# Budget\n', read(mt));

  await run('settings.prefs'); await until(async () => /Preferences/.test(await dialog()), 'preferences'); ok('folder and name are gone from Preferences', !(await ev(`return !!document.querySelector('[data-k=dailyFolder],[data-k=dailyFormat]')`)));
  await until(() => ev(`return document.querySelectorAll('.pf-page[data-page=templates] .tp-list .th-item').length > 0`), 'templates listed');
  const tp = await ev(`return {daily:document.querySelector('[data-k=dailyTemplate]')?.value,list:[...document.querySelectorAll('.pf-page[data-page=templates] .tp-list .th-item')].map(e=>e.textContent).join('|')}`);
  ok('Preferences › Templates lists the templates, with the daily note template below', !!tp.daily && tp.list.includes(tp.daily), tp);
  await ev(`document.getElementById('pref-cancel').click()`);
  await ev(`window.forgePad.settings.vault`); console.log('files made:', tree(vault).map((f) => f.slice(vault.length + 1)).filter((f) => !f.startsWith('.temp/')).join(', '));
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise(r => drv.once('exit', r)); drv.kill(); await gone; }
process.exit(fails ? 1 : 0);
