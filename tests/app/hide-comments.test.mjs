// View › Hide comments and empty lines: what's hidden, and that the hidden lines survive editing around them.
import { writeFileSync } from 'node:fs';
import { test, until, wait } from './app.mjs';
import { dir } from './env.mjs';

const CONF = '# Main file\n# of the server\n\nPort 22\n\n# Who may log in\n#Root no\nUsers andrew  # only me\nX11 no\n\n; end\n';
const PY = '#!/usr/bin/python\n# one\n\nx = """a\n\nb"""\n\ndef f():\n    # two\n    return x\n';
const LONG = Array.from({ length: 3000 }, (_, i) => `# about ${i}\n\nkey${i} = ${i}\n`).join('');
const files = { 'a.conf': CONF, 'b.py': PY, 'note.md': '# Title\n\ntext\n', 'plain.conf': 'a\nb\n', 'long.conf': LONG };

await test({ files, settings: { defaultMode: 'source' } }, async (t) => {
  const { ev, same, ok, run, open, text, keys } = t;
  const lines = () => ev(`return [...window.forgePad.view.contentDOM.querySelectorAll('.cm-line')].map((l)=>l.textContent)`);
  const bar = () => ev(`return window.forgePad.view.dom.querySelector('.cm-hiddenBar span')?.textContent ?? null`);
  const status = () => ev(`return document.getElementById('st-session').textContent`);
  const line = () => ev(`const s=window.forgePad.view.state;return s.doc.lineAt(s.selection.main.head).text`);
  const caret = (s, end = false) => ev(`const v=window.forgePad.view,i=v.state.doc.toString().indexOf(arguments[0]);v.dispatch({selection:{anchor:i+(arguments[1]?arguments[0].length:0)}});v.focus()`, s, end);
  const select = (a, b) => ev(`const v=window.forgePad.view,d=v.state.doc.toString();v.dispatch({selection:{anchor:d.indexOf(arguments[0]),head:d.indexOf(arguments[1])+arguments[1].length},userEvent:'select'});v.focus()`, a, b);
  const hide = async () => { await run('view.hideComments'); await wait(120); };
  /** The file as it was at first, with its comments hidden. */
  const fresh = async (doc = CONF) => { if (await bar()) await hide(); await t.put(doc); await hide(); };
  const SHOWN = ['Port 22', 'Users andrew  # only me', 'X11 no', ''];

  await open('a.conf'); await hide();
  same('only the settings show', await lines(), SHOWN);
  same('the bar counts what is hidden', await bar(), '8 lines hidden (comments and empty lines)');
  same('the text is untouched', await text(), CONF);
  same('hidden lines take no space', await ev(`const l=[...window.forgePad.view.contentDOM.querySelectorAll('.cm-line')].map((x)=>x.getBoundingClientRect());return l.slice(1).every((r,i)=>Math.abs(r.top-l[i].bottom)<1)`), true);
  same('line numbers are the file’s', await ev(`return [...document.querySelectorAll('.cm-lineNumbers .cm-gutterElement')].filter((e)=>e.style.visibility!=='hidden'&&e.offsetHeight).map((e)=>e.textContent)`), ['4', '8', '9', '12']);
  await t.shot(dir + '/hide-comments.png');

  await t.menu('View'); await wait(150);
  ok('the bar stays under an open menu', await ev(`const r=window.forgePad.view.dom.querySelector('.cm-hiddenBar').getBoundingClientRect(),p=document.getElementById('popup'),b=p.getBoundingClientRect();return p.contains(document.elementFromPoint(Math.max(b.left,r.left)+20,(r.top+r.bottom)/2))`));
  await t.shot(dir + '/hide-comments-menu.png'); await keys(['esc']);

  // The caret.
  await caret('Port'); await keys(['down']); same('down goes to the next line that shows', await line(), 'Users andrew  # only me');
  await keys(['up']); same('up goes back', await line(), 'Port 22');
  await keys(['end'], ['right']); same('right at the end of a line too', await line(), 'Users andrew  # only me');
  await keys(['left']); same('and left', await line(), 'Port 22');
  await keys(['ctrl', 'home']); same('Ctrl+Home stays out of the hidden start', await line(), 'Port 22');
  await keys(['up']); same('so does up from there', await line(), 'Port 22');
  same('nothing was shown by that', await lines(), SHOWN);

  // Edits.
  await caret('Port 22', true); await keys('0'); same('typing', await text(), CONF.replace('22', '220'));
  await keys(['enter'], '# mine'); await wait(80);
  same('a new comment stays while it is typed', await lines(), ['Port 220', '# mine', ...SHOWN.slice(1)]);
  await fresh(); await caret('Users'); await keys(['back']); same('Backspace can’t join a setting to a hidden comment', await text(), CONF);
  await caret('Port 22', true); await keys([KEY_DEL()]); same('nor can Delete', await text(), CONF);
  await select('Port', 'X11 no'); await keys([KEY_DEL()]); await wait(60);
  same('deleting across hidden lines keeps them', await text(), CONF.replace('Port 22\n', '').replace('Users andrew  # only me\nX11 no', ''));
  await run('edit.undo'); await wait(60); same('undo', await text(), CONF); same('with the lines still hidden', await lines(), SHOWN);
  await run('edit.selectAll'); await keys('z'); await wait(60);
  same('typing over everything keeps them too', await text(), '# Main file\n# of the server\n\nz\n\n# Who may log in\n#Root no\n\n; end\n');
  await fresh(); await caret('Port'); await run('line.deleteLine'); await wait(60);
  same('Delete Line takes the whole line', await text(), CONF.replace('Port 22\n', ''));

  await fresh('# a\n\nx\n\n# b\ny\n'); await run('edit.selectAll'); await keys([KEY_DEL()]); await wait(60);
  same('empty hidden lines on both sides are kept', await text(), '# a\n\n\n# b\n');
  await keys('n'); await wait(60); same('and the caret is on a line that shows', await text(), '# a\n\n\n# b\nn');

  // Copying: the event is made here, as the test has no clipboard.
  await fresh(); await run('edit.selectAll');
  same('copying gives what shows', await ev(`const e=new ClipboardEvent('copy',{clipboardData:new DataTransfer(),bubbles:true,cancelable:true});window.forgePad.view.contentDOM.dispatchEvent(e);return e.clipboardData.getData('text/plain')`), 'Port 22\nUsers andrew  # only me\nX11 no\n');

  // What shows hidden lines.
  await caret('#Root'); await wait(60); same('going to a hidden line shows it', await lines(), ['Port 22', '', '# Who may log in', '#Root no', ...SHOWN.slice(1)]);
  await fresh(); await run('edit.selectAll'); await run('line.upper'); await wait(80);
  same('a tool changes the hidden lines too', await text(), CONF.toUpperCase()); same('and shows them', await bar(), null);
  await fresh(); await ev(`window.forgePad.view.dom.querySelector('.cm-hiddenBar button').click()`); await wait(60);
  same('Show all', (await lines()).length, 12);

  // The file changes on disk.
  await run('file.save'); await wait(300); await hide();
  writeFileSync(t.vault + '/a.conf', CONF.replace('X11 no', '# new\nX11 yes'));
  await until(async () => (await text()).includes('X11 yes'), 'reloaded', 20000); await wait(100);
  same('new comments from outside are hidden', await lines(), ['Port 22', 'Users andrew  # only me', 'X11 yes', '']);

  await open('b.py'); await hide();
  same('Python: the #! line and strings stay', await lines(), ['#!/usr/bin/python', 'x = """a', '', 'b"""', 'def f():', '    return x', '']);
  await open('plain.conf'); await hide(); ok('nothing to hide: a message', /No comments/.test(await status()) && !(await bar()), await status());
  await open('note.md'); await hide(); ok('not in Markdown notes', !(await bar()) && /not in this one/.test(await status()), await status());

  await open('long.conf'); await hide();
  await caret('key2999'); await wait(300);
  const shown = await lines(); ok('a long file, at its end', shown.includes('key2999 = 2999') && !shown.some((l) => l.startsWith('#')), shown.slice(-5));
  await hide(); await wait(200); ok('its place is kept when they show again', (await lines()).includes('key2999 = 2999'), (await lines()).slice(0, 4));
  await ev(`window.forgePad.view.scrollDOM.scrollTop=0`); await hide(); await wait(500);
  await t.shot(dir + '/hide-comments-long.png');
});
function KEY_DEL() { return '\uE017'; }
