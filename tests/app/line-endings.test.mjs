// Windows (CRLF) and Linux (LF) line endings: shown, kept, and changed from the Format menu or the status bar.
import { readFileSync, writeFileSync } from 'node:fs';
import { test, until, wait } from './app.mjs';

const RUN = '#!/bin/sh\r\necho hi\r\n', lf = (s) => s.replaceAll('\r\n', '\n');
await test({ files: { 'run.sh': RUN, 'mixed.sh': 'one\r\ntwo\nthree\n' }, settings: { defaultMode: 'source' } }, async (t) => {
  const { ev, ok, same, run, open, keys, menu, item, text, vault, shot } = t;
  const disk = (n) => readFileSync(`${vault}/${n}`, 'utf8'), put = (n, s) => writeFileSync(`${vault}/${n}`, s);
  const status = () => ev(`return document.getElementById('st-eol').textContent`);
  const dirty = () => ev(`return document.querySelector('.tab.active').classList.contains('dirty')`);
  const save = async (n, wanted, what) => { await run('file.save'); await until(async () => disk(n) === wanted && !(await dirty()), what).catch(() => {}); same(what, [disk(n), await dirty()], [wanted, false]); };
  const submenu = async () => {
    await menu('Format'); await item('Line endings'); await until(() => ev(`return document.querySelectorAll('.popup').length>1`), 'submenu');
    return ev(`return [...[...document.querySelectorAll('.popup')].at(-1).querySelectorAll('.mi')].map((b)=>[b.firstChild.textContent,b.disabled])`);
  };

  // The Format menu.
  await open('run.sh'); same('a Windows file', [await status(), await dirty()], ['CRLF', false]);
  same('Format › Line endings', await submenu(), [['Windows (CRLF)', false], ['Linux and macOS (LF)', false]]);
  if (process.env.FORGEPAD_SHOT) await shot(process.env.FORGEPAD_SHOT);
  await item('Linux'); await wait(80);
  same('LF counts as a change, and the text stays', [await status(), await dirty(), await text()], ['LF', true, lf(RUN)]);
  await submenu(); await item('Windows'); await wait(80); same('going back is no change', [await status(), await dirty()], ['CRLF', false]);
  await submenu(); await item('Linux'); await save('run.sh', lf(RUN), 'saved with LF');

  // The status bar.
  await ev(`document.getElementById('st-eol').click()`); await until(() => ev(`return !document.getElementById('popup').hidden`), 'menu'); await item('Windows'); await wait(80);
  same('changed from the status bar', [await status(), await dirty()], ['CRLF', true]); await save('run.sh', RUN, 'saved with CRLF');

  // Typing keeps what was chosen, also when it's undone.
  await run('format.eolLf'); await ev(`const v=window.forgePad.view;v.dispatch({selection:{anchor:0}});v.focus()`); await keys('z'); await run('edit.undo'); await wait(80);
  same('undoing text leaves the chosen line endings', [await status(), await dirty(), await text()], ['LF', true, lf(RUN)]);
  await save('run.sh', lf(RUN), 'and they are saved');

  // Changed by another program: only the line endings, which leaves the text the same.
  await wait(1100); put('run.sh', RUN); await until(async () => (await status()) === 'CRLF', 'follows the file').catch(() => {});
  same('other line endings in the file are followed', [await status(), await dirty()], ['CRLF', false]);
  await save('run.sh', RUN, 'and kept by the next save');

  // Some of each.
  await open('mixed.sh'); same('both kinds', [await status(), await dirty()], ['Mixed', false]);
  await run('format.eolLf'); await wait(80); ok('can be made one', await dirty()); await save('mixed.sh', 'one\ntwo\nthree\n', 'all LF');
  await wait(1100); put('mixed.sh', 'one\r\ntwo\nthree\n'); await until(async () => (await status()) === 'Mixed', 'mixed again');
  await save('mixed.sh', 'one\r\ntwo\r\nthree\r\n', 'a plain save makes them CRLF'); same('and says so', await status(), 'CRLF');

  // The next start: a choice that wasn't saved yet is still there, and a file changed meanwhile isn't changed back.
  await open('run.sh'); await run('format.eolLf');
  const session = () => JSON.parse(disk('.temp/session.json')).tabs.map((r) => [r.name, r.eol, r.dirty].join());
  await until(() => ['run.sh,LF,true', 'mixed.sh,CRLF,false'].every((r) => session().includes(r)), 'session kept');
  put('mixed.sh', 'one\ntwo\n'); await ev(`window.wasHere=true;setTimeout(()=>location.reload(),0)`);
  await until(() => ev(`return !window.wasHere && !!window.forgePad?.view && document.querySelectorAll('.tab').length>1`), 'started again'); await wait(300);
  await open('run.sh'); same('an unsaved choice is kept', [await status(), await dirty()], ['LF', true]); await save('run.sh', lf(RUN), 'and can be saved');
  await open('mixed.sh'); same('the file’s own line endings count', [await status(), await dirty()], ['LF', false]);
});
