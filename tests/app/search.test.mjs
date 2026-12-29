// Line breaks, tabs and other characters by their codes in find and replace, in the editor and in Find in Files.
import { readFileSync } from 'node:fs';
import { test, until, wait } from './app.mjs';

const files = {
  'n.md': 'start\n',
  'win.txt': 'one\r\ntwo\r\n\r\nthree\tfour\r\n',
  'more/lf.log': 'a,\nb,\nc\n', 'more/crlf.log': 'a,\r\nb,\r\nc\r\n', 'more/open.log': 'a,\r\nb,\r\nc\r\n'
};
await test({ files, settings: { defaultMode: 'source' } }, async (t) => {
  const { ev, ok, same, text } = t;
  const read = (name) => readFileSync(`${t.vault}/${name}`, 'utf8');
  const field = (name) => `document.querySelector('.sw [name=${name}]')`;
  const type = (name, value) => ev(`const e=${field(name)};e.value=arguments[0];e.dispatchEvent(new Event('input'))`, value);
  const press = async (name) => { await ev(`${field(name)}.click()`); await wait(40); };
  const on = (name) => ev(`return ${field(name)}.getAttribute('aria-pressed')==='true'`);
  const set = async (name, want) => { if ((await on(name)) !== want) await press(name); };
  const note = () => ev(`return document.querySelector('.sw-note').textContent`);
  const swap = async (from, find, replace) => { await t.put(from); await type('search', find); await type('replace', replace); await press('replaceAll'); return text(); };

  // ---- the search panel
  await t.open('n.md');
  await t.run('search.replace');
  await until(() => ev(`return !!${field('search')}`), 'search panel');
  same('extended is off at first', await on('extended'), false);
  same('a path is found as typed', await swap('C:\\new\\temp and C:\new', 'C:\\new', 'D:'), 'D:\\temp and C:\new');
  same('and put in as typed', await swap('a b', ' ', '\\n'), 'a\\nb');

  await press('extended');
  same('\\n to text', await swap('a\nb\n\nc', '\\n', ', '), 'a, b, , c');
  same('\\r\\n is the same', await swap('a\nb\n\nc', '\\r\\n\\r\\n', '|'), 'a\nb|c');
  same('text to \\r\\n', await swap('a;b;c', ';', '\\r\\n'), 'a\nb\nc');
  same('tabs', await swap('a\tb', '\\t', '    '), 'a    b');
  same('codes', await swap('é A', '\\u00e9 \\x41', '\\x42\\\\n'), 'B\\n');
  same('$ is only a $', await swap('a\nb', '\\n', '$&'), 'a$&b');
  await t.put('|a\nb\nc'); await type('search', '\\n'); await press('next'); await press('next');
  same('find goes to the next one', await ev(`const r=window.forgePad.view.state.selection.main;return [r.from,r.to]`), [3, 4]);
  await type('replace', '-'); await ev(`document.querySelector('.sw [name=replaceOne]').click()`); await wait(40);
  same('replace changes one', await text(), 'a\nb-c');
  await t.put('|' + 'x\n'.repeat(200) + 'match' + '\nx'.repeat(100)); await type('search', 'match'); await press('next'); await wait(200);
  ok('a match far down is on screen', await ev(`const v=window.forgePad.view,c=v.coordsAtPos(v.state.selection.main.head),r=v.scrollDOM.getBoundingClientRect();return !!c&&c.top>=r.top&&c.bottom<=r.bottom`));

  await t.put('a\nb'); await type('search', '\\r'); await type('replace', ''); await press('replaceAll');
  same('\\r alone changes nothing', await text(), 'a\nb');
  ok('and says why', (await note()).includes('\\n'), await note());
  await type('search', 'a'); await type('replace', '\\0'); await press('replaceAll');
  ok('\\0 is not put in a text file', (await text()) === 'a\nb' && (await note()) !== '', [await text(), await note()]);
  await type('replace', 'x'); same('the note goes away', await note(), '');

  // ---- regular expressions
  await press('re');
  ok('regexp turns extended off', (await on('re')) && !(await on('extended')));
  same('\\r\\n in a regexp', await swap('a\nb\nc', '(\\w)\\r\\n(\\w)', '$2\\n$1'), 'b\na\nc');
  same('\\R in a regexp', await swap('a\n\n\nb', '\\R+', '\\t'), 'a\tb');
  await press('extended');
  ok('and the other way round', !(await on('re')) && (await on('extended')));

  // ---- opening it again
  await type('search', 'a\\nb'); await press('close');
  await t.put('|zz'); await t.run('search.find'); await wait(60);
  same('it comes back as typed', await ev(`return ${field('search')}.value`), 'a\\nb');
  await press('close'); await t.put('x\\y\nz'); await ev(`window.forgePad.view.dispatch({selection:{anchor:0,head:5}})`);
  await t.run('search.find'); await wait(60);
  same('selected lines are filled in as codes', await ev(`return ${field('search')}.value`), 'x\\\\y\\nz');
  await until(() => t.saved().searchExtended === true, 'the choice is saved');
  await t.put('');

  // ---- a file with Windows line endings keeps them
  await t.open('win.txt'); await t.run('search.replace'); await until(() => ev(`return !!${field('search')}`), 'search panel');
  same('another file has extended on too', await on('extended'), true);
  await type('search', '\\n\\n'); await type('replace', '\\n--\\n'); await press('replaceAll');
  await t.run('file.save');
  await until(() => read('win.txt') === 'one\r\ntwo\r\n--\r\nthree\tfour\r\n', 'saved with \\r\\n').catch(() => {});
  same('saved with its own line endings', read('win.txt'), 'one\r\ntwo\r\n--\r\nthree\tfour\r\n');

  // ---- Find in Files
  await t.open('more/open.log');
  await ev(`window.forgePad.view.dispatch({selection:{anchor:0}})`);
  await t.run('search.inFiles');
  const status = () => ev(`return document.getElementById('ff-status').textContent`);
  const find = async (q) => { await ev(`document.getElementById('ff-ext').value='log';const q=document.getElementById('ff-q');q.value=arguments[0];q.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}))`, q); await until(async () => !/Searching/.test(await status()), 'searched'); return status(); };
  const button = (id) => ev(`const b=document.getElementById(arguments[0]);b.click();return b.getAttribute('aria-pressed')`, id);
  same('extended is shared', await ev(`return document.getElementById('ff-extended').getAttribute('aria-pressed')`), 'true');
  ok('finds across lines', /^6 matches in 3 files/.test(await find(',\\r\\n')), await status());
  same('a result shows where the line ends', await ev(`return document.querySelector('.ff-hit mark').textContent`), ',↵');
  await ev(`document.querySelectorAll('.ff-hit')[1].click()`);
  await until(() => ev(`const v=window.forgePad.view,r=v.state.selection.main;return v.state.sliceDoc(r.from,r.to)===',\\n'&&r.from===4`), 'a result opens at its place');
  if (process.env.KEEP_SHOT) { await t.run('search.replace'); await wait(200); await t.shot(process.env.KEEP_SHOT); await press('close'); }
  ok('\\r alone says why not', (await find('\\r')).includes('\\n'), await status());
  await find(',\\n');
  const replaceAll = async (w) => {
    await ev(`document.getElementById('ff-r').value=arguments[0];document.getElementById('ff-replace').click()`, w);
    await until(() => ev(`const b=[...document.querySelectorAll('button')].find((x)=>x.offsetParent&&x.textContent==='Replace all'&&x.id!=='ff-replace'&&!x.closest('.sw'));b?.click();return !!b`), 'question');
  };
  await replaceAll(';\\n\\t');
  await until(() => read('more/lf.log') === 'a;\n\tb;\n\tc\n', 'replaced in a closed file').catch(() => {});
  same('a file with \\n', read('more/lf.log'), 'a;\n\tb;\n\tc\n');
  same('open file', await text(), 'a;\n\tb;\n\tc\n');
  await until(() => read('more/crlf.log') !== files['more/crlf.log'], 'second file').catch(() => {});
  const other = read('more/crlf.log'); // opened by the click above, or still closed
  ok('a file with \\r\\n keeps them', !/[^\r]\n/.test(other), other);

  await button('ff-re');
  same('regex turns extended off', await ev(`return document.getElementById('ff-extended').getAttribute('aria-pressed')`), 'false');
  // The other two are open and not saved yet, and it searches what's on disk.
  ok('a regex across lines', /^2 matches in 1 file /.test(await find(';\\s+[bc]')), await status());
});
