// The Tools menu: JSON to and from tables and CSV, minifying, sorting keys and rows, and the path of a value.
import { test, until, wait } from './app.mjs';
import { dir } from './env.mjs';

const LIST = '[{"name":"Lamp","size":{"w":2},"tags":["a","b"]},{"name":"A|B","ok":true,"id":12345678901234567890}]';
const TABLE = '| name | size.w | tags | ok | id |\n| --- | --- | --- | --- | --- |\n| Lamp | 2 | ["a","b"] | | |\n| A\\|B | | | true | 12345678901234567890 |';
const SETTINGS = `{
  // My settings

  // how big
  "zoom": 1, // percent
  "Alpha": { "b": 1, "a": [ { "y": 1, "x": 2 } ] },
  "id": 12345678901234567890 // last
}
`;
const files = {
  'work.md': '', 'list.json': LIST, 'settings.json': SETTINGS, 'bad.json': '{\n  "a": 1\n  "b": 2\n}\n', 'plain.txt': 'one\ntwo\n',
  'parts.csv': 'Part;Price;Note\n"Pipe; 5""";1.200,5;b\nTape;2,25;\n\n007;-3;"a\nb"\nGlue;;c\n'
};
const squeeze = (s) => s.replace(/ {2,}/g, ' ').replace(/-{3,}/g, '---').trim();

await test({ files, settings: { defaultMode: 'source' } }, async (t) => {
  const { ev, same, ok, run, open, text, put, menu, keys } = t;
  const tab = () => ev(`return document.querySelector('.tab.active .nm').textContent`);
  const status = () => ev(`return document.getElementById('st-session').textContent`);
  const caretAt = (s, off = 0) => ev(`const v=window.forgePad.view,i=v.state.doc.toString().indexOf(arguments[0])+arguments[1];v.dispatch({selection:{anchor:i}});v.focus()`, s, off);
  const select = (s) => ev(`const v=window.forgePad.view,i=v.state.doc.toString().indexOf(arguments[0]);v.dispatch({selection:{anchor:i,head:i+arguments[0].length}})`, s);
  const made = async (cmd, name) => { await run(cmd); await until(async () => (await tab()) === name, name); await wait(60); return text(); };
  const go = async (cmd) => { await run(cmd); await wait(120); return text(); };
  const usable = async (sub) => {
    await menu('Tools');
    if (sub) { await ev(`[...document.querySelectorAll('#popup .mi')].find((b)=>b.firstChild.textContent===arguments[0]).click()`, sub); await until(() => ev(`return document.querySelectorAll('.popup').length>1`), sub); await wait(60); }
    const list = await ev(`return [...[...document.querySelectorAll('.popup')].at(-1).querySelectorAll('.mi')].filter((b)=>!b.disabled).map((b)=>b.firstChild.textContent)`);
    if (sub) await t.shot(`${dir}/tools-${sub}.png`);
    await keys(['esc']);
    return list;
  };

  // JSON to a table or CSV, and back
  await open('list.json');
  same('Convert in a JSON file', (await usable('Convert')).filter((x) => /^JSON/.test(x)), ['JSON to table', 'JSON to CSV', 'JSON to YAML']);
  same('a list of objects to a table, in a new tab', squeeze(await made('json.toTable', 'list.md')), TABLE);
  await caretAt('Lamp');
  same('Convert in a table', await usable('Convert'), ['Table to CSV', 'Table to JSON', 'JSON to table', 'JSON to CSV', 'JSON to YAML', 'YAML to JSON']);
  same('a table to JSON: long numbers stay text', JSON.parse(await made('table.toJson', 'list.json')), [
    { name: 'Lamp', 'size.w': 2, tags: '["a","b"]', ok: null, id: '' }, { name: 'A|B', 'size.w': null, tags: '', ok: true, id: '12345678901234567890' }]);
  await open('work.md'); await put(`Text\n\n\`\`\`json\n{"rows": [\n\n|{"a": 1}]}\n\`\`\`\nmore`);
  same('a code block in a note becomes the table', squeeze(await go('json.toTable')), 'Text\n\n| a |\n| --- |\n| 1 |\n\nmore');
  await put('See [{"a":1}] there'); await select('[{"a":1}]');
  same('selected JSON in a line gets empty lines around it', squeeze(await go('json.toTable')), 'See \n\n| a |\n| --- |\n| 1 |\n\n there');
  await put('Only wor|ds'); await go('json.toTable');
  ok('ordinary text is left alone', (await text()) === 'Only words' && /Select the JSON/.test(await status()), await status());
  await put('a,b\n|1,007\n'); same('CSV to JSON', JSON.parse(await made('csv.toJson', 'work.json')), [{ a: 1, b: 7 }].map((r) => ({ ...r, b: '007' })));
  await open('bad.json'); await go('json.toCsv');
  ok('a mistake is shown', (await tab()) === 'bad.json' && /mistake on line 3/.test(await status()) && await ev(`return document.querySelector('.cm-mistake-tip')?.textContent`) === 'A comma or } is missing before this', await status());

  // Minify and sort keys
  await open('settings.json');
  same('Tools in a JSON file', await usable(), ['Convert', 'Sort', 'Minify JSON', 'Copy JSON path']);
  same('sorted keys keep their comments, layout and long numbers', await go('sort.keysAsc'), `{
  // My settings

  "Alpha": { "a": [ { "x": 2, "y": 1 } ], "b": 1 },
  "id": 12345678901234567890, // last
  // how big
  "zoom": 1 // percent
}
`);
  await go('sort.keysAsc'); ok('sorted already', /already/.test(await status()), await status());
  await run('edit.undo'); await wait(60); same('undo', await text(), SETTINGS);
  same('minified', await go('json.minify'), '{"zoom":1,"Alpha":{"b":1,"a":[{"y":1,"x":2}]},"id":12345678901234567890}\n');
  ok('says that comments went', /without the 4 comments/.test(await status()), await status());
  await run('edit.undo'); await wait(60);
  await select('{ "y": 1, "x": 2 }'); ok('only what is selected', /"a": \[ \{"y":1,"x":2\} \]/.test(await go('json.minify')), await text());
  await run('edit.undo'); await wait(60);

  // The path, with a right-click and from the menu
  const at = await ev(`const v=window.forgePad.view,c=v.coordsAtPos(v.state.doc.toString().indexOf('"x"')+1);return [c.left+2,(c.top+c.bottom)/2]`);
  await t.click(...at, { button: 2 }); await until(() => ev(`return !document.getElementById('popup').hidden`), 'menu');
  same('right-click in JSON', await ev(`return [...document.querySelectorAll('#popup .mi')].map((b)=>b.firstChild.textContent).slice(-2)`), ['Select All', 'Copy JSON path']);
  await t.shot(dir + '/json-menu.png');
  // A real click: the clipboard is only for what people do themselves.
  await t.click(...await ev(`const r=[...document.querySelectorAll('#popup .mi')].at(-1).getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]`)); await until(async () => /^Copied/.test(await status()), 'copied');
  same('the path of what was clicked', await status(), 'Copied $.Alpha.a[0].x');
  await put(''); await keys(['ctrl', 'v']); await until(async () => (await text()) !== '', 'pasted'); same('is on the clipboard', await text(), '$.Alpha.a[0].x');

  // Rows by column
  const TBL = '| N | Name |\n| --: | --- |\n| 10 | b |\n| 9 | **a** |\n|  | c |\n| $1,000 | A |';
  await open('work.md'); await put('|' + TBL); await caretAt('10');
  same('Sort in a table', (await usable('Sort')).slice(0, 2), ['Rows by this column, A to Z', 'Rows by this column, Z to A']);
  same('numbers go by size, empty cells last', await go('sort.rowsAsc'), '| N | Name |\n| --: | --- |\n| 9 | **a** |\n| 10 | b |\n| $1,000 | A |\n|  | c |');
  same('the caret stays in its row', await ev(`const s=window.forgePad.view.state;return s.sliceDoc(s.selection.main.head,s.selection.main.head+2)`), '10');
  same('and down', await go('sort.rowsDesc'), '| N | Name |\n| --: | --- |\n| $1,000 | A |\n| 10 | b |\n| 9 | **a** |\n|  | c |');
  await caretAt('**a**', 2); await go('sort.rowsDesc'); same('words, without their marks', (await text()).split('\n').slice(2).map((l) => l.split('|')[2].trim()), ['c', 'b', 'A', '**a**']);
  await put('|| W |\n| --- |\n| Zinc |\n| apple |\n| item 10 |\n| Item 2 |'); await caretAt('Zinc');
  same('capitals make no difference', (await go('sort.rowsAsc')).split('\n').slice(2).map((l) => l.split('|')[1].trim()), ['apple', 'Item 2', 'item 10', 'Zinc']);
  await put('|' + TBL); await caretAt('10'); await go('sort.rowsDesc');
  await run('view.rendered'); await wait(300);
  const cell = await ev(`const r=[...document.querySelectorAll('.cm-lp-block td')].find((c)=>c.textContent.trim()==='9').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]`);
  await t.click(...cell); await wait(200);
  same('in a cell of a drawn table', (await go('sort.rowsAsc')).split('\n').slice(2).map((l) => l.split('|')[1].trim()), ['9', '10', '$1,000', '']);
  await run('view.source'); await wait(100);

  await open('parts.csv'); await caretAt('2,25');
  same('CSV rows keep their quotes, separators and line breaks', await go('sort.rowsAsc'), 'Part;Price;Note\n007;-3;"a\nb"\nTape;2,25;\n\n"Pipe; 5""";1.200,5;b\nGlue;;c\n');
  same('says which column', await status(), 'Sorted by “Price”');
  await open('plain.txt'); await go('sort.rowsAsc'); same('plain text isn’t taken for CSV', await text(), 'one\ntwo\n');
});
