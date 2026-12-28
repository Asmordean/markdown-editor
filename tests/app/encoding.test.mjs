// Files that aren't UTF-8: read right, and saved in the encoding they had.
import { readFileSync, writeFileSync } from 'node:fs';
import { test, until, wait } from './app.mjs';

const latin = (s) => Buffer.from(s, 'latin1'), utf16 = (s) => Buffer.from('\ufeff' + s, 'utf16le');
await test({ files: { 'plain.txt': 'plain\n' }, settings: { defaultMode: 'source', side: true } }, async (t) => {
  const { ev, ok, same, run, open, keys, text, vault } = t;
  const disk = (n) => readFileSync(`${vault}/${n}`), hex = (b) => b.toString('hex');
  const put = (n, b) => writeFileSync(`${vault}/${n}`, b);
  const status = () => ev(`return document.getElementById('st-enc').textContent`);
  const dirty = () => ev(`return document.querySelector('.tab.active').classList.contains('dirty')`);
  const saveAs = async (n, bytes) => { await run('file.save'); await until(() => hex(disk(n)) === hex(bytes), n + ' saved').catch(() => {}); same(n + ' is saved in its encoding', hex(disk(n)), hex(bytes)); };
  const type = async (s) => { await ev(`const v=window.forgePad.view;v.dispatch({selection:{anchor:0}});v.focus()`); await keys(s); };
  const box = () => until(() => ev(`return document.querySelector('.msgbox')?.innerText`), 'question');
  const press = (label) => ev(`[...document.querySelectorAll('.msgbox .bt')].find((b)=>b.textContent===arguments[0]).click()`, label);

  put('old.txt', latin('caf\xe9 \x93x\x94\r\n')); put('wide.txt', utf16('café\n')); put('mark.txt', '\ufeffcafé\n');
  await open('old.txt'); same('a Windows-1252 file reads right', [await text(), await status(), await dirty()], ['café “x”\n', 'Windows-1252', false]);
  await type('z'); await saveAs('old.txt', latin('zcaf\xe9 \x93x\x94\r\n'));
  await open('wide.txt'); same('and a UTF-16 one', [await text(), await status()], ['café\n', 'UTF-16 LE']); await type('z'); await saveAs('wide.txt', utf16('zcafé\n'));
  await open('mark.txt'); same('and UTF-8 with a mark', [await text(), await status()], ['café\n', 'UTF-8 BOM']); await type('z'); await saveAs('mark.txt', Buffer.from('\ufeffzcafé\n'));

  // A character the encoding lacks.
  await open('old.txt'); await ev(`const v=window.forgePad.view;v.dispatch({changes:{from:0,insert:'→'}})`); const before = hex(disk('old.txt'));
  await run('file.save'); ok('a character Windows-1252 lacks is asked about', /Windows-1252.*“→”/s.test(await box())); await press('Cancel'); await wait(150);
  same('Cancel leaves the file and the changes', [hex(disk('old.txt')), await dirty(), await status()], [before, true, 'Windows-1252']);
  await run('file.save'); await box(); await press('Use UTF-8'); await until(() => disk('old.txt').toString() === '→zcafé “x”\r\n', 'as UTF-8'); await wait(100);
  same('or it’s saved as UTF-8', [await status(), await dirty()], ['UTF-8', false]);

  // The status bar's menu.
  await open('plain.txt'); await ev(`document.getElementById('st-enc').click()`); await until(() => ev(`return !document.getElementById('popup').hidden`), 'menu'); await t.item('UTF-16 BE');
  same('another encoding counts as a change', [await status(), await dirty()], ['UTF-16 BE', true]); await saveAs('plain.txt', utf16('plain\n').swap16()); await wait(100); ok('until it’s saved', !(await dirty()));

  // Changed by another program, now in another encoding.
  await wait(1100); put('plain.txt', latin('pl\xe9in\n')); await until(async () => (await text()) === 'pléin\n', 'reload'); same('a reload follows the file’s encoding', [await status(), await dirty()], ['Windows-1252', false]);

  // Find in Files, in files that aren't open.
  put('closed.txt', latin('needle \xe9\r\n')); put('closed16.txt', utf16('é needle\n')); await run('search.inFiles');
  await ev(`const s=(id,v)=>{const e=document.getElementById(id);e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))};s('ff-q','needle');s('ff-r','pin');document.getElementById('ff-q').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`);
  await until(() => ev(`return /2 files/.test(document.getElementById('ff-status').textContent)`), 'found in both'); await ev(`document.getElementById('ff-replace').click()`); await box(); await press('Replace all');
  await until(() => hex(disk('closed.txt')) === hex(latin('pin \xe9\r\n')) && hex(disk('closed16.txt')) === hex(utf16('é pin\n')), 'replaced').catch(() => {});
  same('Replace all keeps the encodings', [hex(disk('closed.txt')), hex(disk('closed16.txt'))], [hex(latin('pin \xe9\r\n')), hex(utf16('é pin\n'))]);
});
