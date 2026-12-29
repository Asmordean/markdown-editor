// The Tools menu: JSON to and from tables and CSV, minifying, the sort window, and the path of a value.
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
  'people.json': JSON.stringify({ team: { people: [{ name: 'Al', age: 9, home: { city: 'Red Deer' } }, { name: 'Bo', age: 31, home: { city: 'Red Deer' } }, { name: 'Cy', age: 4, home: { city: 'Calgary' } }, { name: 'Di', age: 5 }] } }, null, 2),
  'work.md': '', 'list.json': LIST, 'settings.json': SETTINGS, 'bad.json': '{\n  "a": 1\n  "b": 2\n}\n', 'plain.txt': 'one\ntwo\n',
  'parts.csv': 'Part;Price;Note\n"Pipe; 5""";1.200,5;b\nTape;2,25;\n\n007;-3;"a\nb"\nGlue;;c\n'
};
const squeeze = (s) => s.replace(/ {2,}/g, ' ').replace(/-{3,}/g, '---').trim();

await test({ files, settings: { defaultMode: 'source' } }, async (t) => {
  const { ev, same, ok, run, open, text, put, menu, keys } = t;
  const tab = () => ev(`return document.querySelector('.tab.active .nm').textContent`);
  const notice = async () => { const s = await until(() => ev(`return document.querySelector('.msgbox .mb-text')?.textContent`), 'notice'); await ev(`document.querySelector('.msgbox .modal-actions button').click()`); await wait(60); return s; };
  // The sort window: opens it, reads its levels, sets a choice and presses its buttons.
  const window_ = async (cmd) => { await run(cmd); await until(() => ev(`return !!document.querySelector('.so-modal')`), 'sort window'); await wait(40); };
  const levels = () => ev(`return [...document.querySelectorAll('#so-levels .so-level')].map((r)=>[...r.querySelectorAll('select')].map((s)=>s.selectedOptions[0].text))`);
  const set = (label, value, nth = 0) => ev(`const s=[...document.querySelectorAll('.so-modal select')].filter((x)=>x.getAttribute('aria-label')===arguments[0]||x.closest('.fld')?.querySelector('span')?.textContent===arguments[0])[arguments[2]];s.value=[...s.options].find((o)=>o.text===arguments[1]).value;s.dispatchEvent(new Event('change',{bubbles:true}))`, label, value, nth);
  const press = async (id) => { await ev(`document.getElementById('so-'+arguments[0]).click()`, id); await wait(80); };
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
  ok('in a note, all of Convert can be chosen', (await usable('Convert')).length >= 8);
  const block = await go('table.toJson');
  ok('a table to JSON gives a code block in the note', (await tab()) === 'list.md' && /^```json\n[^]*\n```\n$/.test(block), block);
  same('long numbers stay text', JSON.parse(block.replace(/```\w*/g, '')), [
    { name: 'Lamp', 'size.w': 2, tags: '["a","b"]', ok: null, id: '' }, { name: 'A|B', 'size.w': null, tags: '', ok: true, id: '12345678901234567890' }]);
  await open('work.md'); await put(`Text\n\n\`\`\`json\n{"rows": [\n\n|{"a": 1}]}\n\`\`\`\nmore`);
  same('a code block in a note becomes the table', squeeze(await go('json.toTable')), 'Text\n\n| a |\n| --- |\n| 1 |\n\nmore');
  await put('See [{"a":1}] there'); await select('[{"a":1}]');
  same('selected JSON in a line gets empty lines around it', squeeze(await go('json.toTable')), 'See \n\n| a |\n| --- |\n| 1 |\n\n there');
  await put('Only wor|ds'); await run('json.toTable');
  ok('ordinary text is left alone, with a notice', /Highlight the JSON/.test(await notice()) && (await text()) === 'Only words');
  await put('a,b\n|1,007\n'); same('CSV to JSON', await go('csv.toJson'), '```json\n[\n  {\n    "a": 1,\n    "b": "007"\n  }\n]\n```\n');
  same('JSON to CSV', await go('json.toCsv'), '```csv\na,b\n1,007\n```\n');
  await open('bad.json'); await go('json.toCsv');
  ok('a mistake is shown', (await tab()) === 'bad.json' && /mistake on line 3/.test(await status()) && await ev(`return document.querySelector('.cm-mistake-tip')?.textContent`) === 'A comma or } is missing before this', await status());

  // Minify and sort JSON
  await open('settings.json'); await caretAt('zoom');
  await window_('sort.json');
  same('without a list at the caret, it offers the names', await ev(`return document.querySelector('#so-what select').selectedOptions[0].text`), 'The names in objects');
  await press('ok');
  same('Tools in a JSON file', await usable(), ['Convert', 'Sort', 'Minify JSON', 'Copy JSON path']);
  same('sorted keys keep their comments, layout and long numbers', await text(), `{
  // My settings

  "Alpha": { "a": [ { "x": 2, "y": 1 } ], "b": 1 },
  "id": 12345678901234567890, // last
  // how big
  "zoom": 1 // percent
}
`);
  await window_('sort.json'); await press('ok'); ok('sorted already', /already/.test(await status()), await status());
  await run('edit.undo'); await wait(60); same('undo', await text(), SETTINGS);
  same('minified', await go('json.minify'), '{"zoom":1,"Alpha":{"b":1,"a":[{"y":1,"x":2}]},"id":12345678901234567890}\n');
  ok('says that comments went', /without the 4 comments/.test(await status()), await status());
  await run('edit.undo'); await wait(60);
  await select('{ "y": 1, "x": 2 }'); ok('only what is selected', /"a": \[ \{"y":1,"x":2\} \]/.test(await go('json.minify')), await text());
  await run('edit.undo'); await wait(60);

  await caretAt('zoom'); await window_('sort.json'); await set('In', 'The outermost object only'); await set('Order', 'Z to A'); await press('ok');
  ok('only the outermost, from Z', /"zoom"[^]*"id"[^]*"Alpha": \{ "b": 1, "a"/.test(await text()), await text());
  await run('edit.undo'); await wait(60);
  await open('people.json'); await caretAt('"Bo"');
  await window_('sort.json');
  same('the list at the caret, by what the caret is on', [await ev(`return document.querySelector('#so-what select').selectedOptions[0].text`), await levels()], ['The list team.people (4 items)', [['name', 'Values', 'A to Z']]]);
  await set('Column', 'home.city'); await press('new'); await set('Column', 'age', 1); await set('Order', 'Largest first', 1);
  await t.shot(dir + '/sort-json.png'); await press('ok');
  same('a list by two levels', JSON.parse(await text()).team.people.map((p) => p.name), ['Cy', 'Bo', 'Al', 'Di']);

  // The path, with a right-click and from the menu
  await open('settings.json');
  const at = await ev(`const v=window.forgePad.view,c=v.coordsAtPos(v.state.doc.toString().indexOf('"x"')+1);return [c.left+2,(c.top+c.bottom)/2]`);
  await t.click(...at, { button: 2 }); await until(() => ev(`return !document.getElementById('popup').hidden`), 'menu');
  same('right-click in JSON', await ev(`return [...document.querySelectorAll('#popup .mi')].map((b)=>b.firstChild.textContent).slice(-2)`), ['Select All', 'Copy JSON path']);
  await t.shot(dir + '/json-menu.png');
  // A real click: the clipboard is only for what people do themselves.
  await t.click(...await ev(`const r=[...document.querySelectorAll('#popup .mi')].at(-1).getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]`)); await until(async () => /^Copied/.test(await status()), 'copied');
  same('the path of what was clicked', await status(), 'Copied $.Alpha.a[0].x');
  await put(''); await keys(['ctrl', 'v']); await until(async () => (await text()) !== '', 'pasted'); same('is on the clipboard', await text(), '$.Alpha.a[0].x');

  // Rows
  const TBL = '| N | Name | City |\n| --: | --- | --- |\n| 10 | b | X |\n| 9 | **a** | Y |\n|  | c | X |\n| $1,000 | A | Y |';
  const col = async (n) => (await text()).split('\n').slice(2).map((l) => l.split('|')[n].trim());
  await open('work.md'); await put('|' + TBL); await caretAt('10');
  same('Sort in a table', await usable('Sort'), ['Table or CSV rows…', 'JSON…']);
  await window_('sort.rows');
  same('it starts with the caret’s column, and knows numbers', await levels(), [['N', 'Values', 'Smallest first']]);
  await press('ok');
  same('numbers go by size, empty cells last', await text(), '| N | Name | City |\n| --: | --- | --- |\n| 9 | **a** | Y |\n| 10 | b | X |\n| $1,000 | A | Y |\n|  | c | X |');
  same('the caret stays in its row', await ev(`const s=window.forgePad.view.state;return s.sliceDoc(s.selection.main.head,s.selection.main.head+2)`), '10');
  await caretAt(' Y'); await window_('sort.rows');
  await press('new'); same('New adds a level with another column', await levels(), [['City', 'Values', 'A to Z'], ['N', 'Values', 'Smallest first']]);
  await set('Order', 'Largest first', 1); await t.shot(dir + '/sort-rows.png'); await press('ok');
  same('two levels', await col(1), ['10', '', '$1,000', '9']);
  await window_('sort.rows'); await press('copy'); await set('Column', 'Name', 1); await press('up'); await press('new'); await press('delete');
  same('Copy, move up and Delete', (await levels()).map((l) => l[0]), ['Name', 'City']);
  await press('cancel'); same('Cancel changes nothing', await col(1), ['10', '', '$1,000', '9']);
  await window_('sort.rows'); await set('Column', 'Name'); await set('Sort on', 'Length'); same('orders fit what is sorted on', await levels(), [['Name', 'Length', 'Shortest first']]); await keys(['esc']); await wait(60);
  ok('Esc closes it', !(await ev(`return !!document.querySelector('.so-modal')`)));
  await put('| W |\n| --- |\n| Zinc |\n| apple |\n| item 10 |\n| Item 2 |'.replace('|', '||')); await caretAt('Zinc'); await window_('sort.rows'); await press('ok');
  same('capitals make no difference', await col(1), ['apple', 'Item 2', 'item 10', 'Zinc']);
  await put('|' + TBL); await run('view.rendered'); await wait(300);
  const cell = await ev(`const r=[...document.querySelectorAll('.cm-lp-block td')].find((c)=>c.textContent.trim()==='9').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]`);
  await t.click(...cell); await wait(200); await window_('sort.rows'); await press('ok');
  same('in a cell of a drawn table', await col(1), ['9', '10', '$1,000', '']);
  await run('view.source'); await wait(100);
  await put('Just |text'); await run('sort.rows'); ok('nothing to sort: a notice', /Highlight the CSV/.test(await notice()));

  await open('parts.csv'); await caretAt('2,25'); await window_('sort.rows'); await press('ok');
  same('CSV rows keep their quotes, separators and line breaks', await text(), 'Part;Price;Note\n007;-3;"a\nb"\nTape;2,25;\n\n"Pipe; 5""";1.200,5;b\nGlue;;c\n');
  await window_('sort.rows'); await ev(`document.querySelector('#so-header input').click()`);
  same('without column names', await levels(), [['Column 2 (Price)', 'Values', 'A to Z']]); await set('Column', 'Column 1 (Part)'); await press('ok');
  ok('the first row is sorted too', (await text()).startsWith('007;'), await text());
  await open('plain.txt'); await run('sort.rows'); await notice(); same('plain text isn’t taken for CSV', await text(), 'one\ntwo\n');
});
