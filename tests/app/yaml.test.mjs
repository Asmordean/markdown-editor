// YAML: mistakes marked while editing, the buttons that put them right, Fix YAML spacing, and YAML to and from JSON.
import { test, until, wait } from './app.mjs';
import { dir } from './env.mjs';
import { check, fixSpacing, toJson, toYaml } from '../../src/yaml.js';

const COMPOSE = `services:
  web:
    image:nginx
    ports:
      - "80:80"
       - "81:81"
   db:
    image: pg
`;
const FIXED = COMPOSE.replace('image:nginx', 'image: nginx').replace('       -', '      -').replace('   db', '  db');
const files = {
  'good.yaml': '# c\na: 1\nb:\n  - x\n  - nginx:latest\n  - {c: [1, 2]}\nt: |\n  k:v\n   - z\nu: !Ref x\n', 'bad.yml': COMPOSE, 'work.yaml': '', 'choice.yaml': 'a:\n  b: 1\n c: 2\n',
  'tabs.yaml': 'a:\n\tb:\n\t\t- x\n\t\t- y\n\tc: 1\n', 'two.yaml': 'a: 1\n---\na: 2\n', 'chart.yaml': 'a:\n{{- if .x }}\n  b: 1\n{{- end }}\n',
  'd.json': '{\n  // name\n  "b": "no",\n  "n": 12345678901234567890,\n  "v": 1.0,\n  "l": [1, {"x": null}],\n}\n', 'note.md': 'Some text\n\n```yaml\na: 1\n\nb: 2\n```\n', 'bad.json': '{\n  "a": 1\n  "b": 2\n}', 'x.txt': 'one\nk: [1]\nend'
};

await test({ files, settings: { defaultMode: 'source' } }, async (t) => {
  const { ev, same, ok, run, open, text, put, menu, keys } = t;

  // What it says, without the app: [YAML, line, column, message, buttons, does Fix spacing repair it].
  for (const [yaml, line, column, says, labels, fixed] of [
    ['a:\n\tb: 1\n', 2, 1, /tabs/, ['Use spaces'], 'a:\n  b: 1\n'],
    ['run: |\n\tx\n\ty\nb: 1\n', 2, 1, /tabs/, ['Use spaces'], 'run: |\n  x\n  y\nb: 1\n'],
    ['a: 1\nhost:local\nb: 2\n', 2, 1, /“host:” needs a space/, ['Add space'], 'a: 1\nhost: local\nb: 2\n'],
    ['a:\n  -x\n  - y\n', 2, 3, /space after the dash/, ['Add space'], 'a:\n  - x\n  - y\n'],
    ['a:\n  - x\n   - y\n', 3, 4, /has 3 spaces before it, but “- x” above has 2 spaces/, ['Line it up'], 'a:\n  - x\n  - y\n'],
    ['- name: a\n value: 3\n', 2, 2, /“name” above has 2/, ['Line it up'], '- name: a\n  value: 3\n'],
    ['a: 1\n  b: 2\n  c: 3\n', 2, 3, /“a” above has no spaces/, ['Line it up'], 'a: 1\nb: 2\nc: 3\n'],
    ['a: |\n  x\n y\nb: 1\n', 3, 2, /belongs to the text of “a”/, ['Line it up'], 'a: |\n  x\n  y\nb: 1\n'],
    ['a:\n  b: 1\n c: 2\n', 3, 2, /“b” above has 2 spaces and “a” has no spaces/, ['2 spaces', '0 spaces'], null],
    ['msg: Error: no\n', 1, 6, /another colon/, ['Add quotes'], null], ['a: @x\n', 1, 4, /can’t start with @/, ['Add quotes'], null],
    ['a: {{ x }}\n', 1, 4, /\{\{ needs quotes/, ['Add quotes'], null], ['a: *.txt\n', 1, 4, /anchor/, ['Add quotes'], null],
    ['p: "C:\\dir"\n', 1, 7, /no meaning in double quotes/, ['Change quotes'], null], ['a: "x\nb: 2\n', 1, 4, /never closed/, [], null],
    ['a: [1, 2\nb: 3\n', 1, 4, /\[ is never closed/, [], null], ['a: 1\nb: 2\na: 3\n', 3, 1, /“a” is on line 1 already/, [], null], ['a: 1\nfoo\nb: 2\n', 2, 1, /“foo” has no colon/, [], null]
  ]) {
    const { mistakes } = check(yaml), [m] = mistakes, before = yaml.slice(0, m?.from).split('\n');
    ok('says: ' + JSON.stringify(yaml), mistakes.length >= 1 && before.length === line && before.at(-1).length + 1 === column && says.test(m.message) && JSON.stringify(m.fixes.map((f) => f.label)) === JSON.stringify(labels), { mistakes, at: [before.length, before.at(-1)?.length + 1] });
    same('spacing: ' + JSON.stringify(yaml), fixSpacing(yaml).text, fixed ?? yaml);
  }
  for (const yaml of [files['good.yaml'], files['two.yaml'], 'a:\n  http://x.y/z\n', 'a:\n  12:30\n', 'a: long\n  text\n', 'a: "x\n  y"\n', 'a: [\n  1\n]\n', '', '\uFEFFa: 1\n']) same('nothing wrong in ' + JSON.stringify(yaml), check(yaml).mistakes, []);
  same('order, large numbers, anchors', toJson('b: &x {k: 12345678901234567890}\n2: ~\n1: *x\n').json, '{\n  "b": {\n    "k": 12345678901234567890\n  },\n  "2": null,\n  "1": {\n    "k": 12345678901234567890\n  }\n}\n');
  for (const value of [{ a: ['yes', '1.0', '', ' x', 'a: b', '#', 'l\nm', '- x', '~', "it's", 'C:\\n'], b: { c: {}, d: [[1, [2]], []] }, '<<': 1, 'x y:': true }, [], 'x', null, 1.5e3]) same('there and back: ' + JSON.stringify(value).slice(0, 30), JSON.parse(toJson(toYaml(JSON.stringify(value))).json), value);

  // In the app.
  const tab = () => ev(`return document.querySelector('.tab.active .nm').textContent`);
  const status = () => ev(`return document.getElementById('st-session').textContent`);
  const said = (re) => until(async () => re.test(await status()), 'message ' + re);
  const marks = () => ev(`return [...document.querySelectorAll('#pane-a .cm-mistake')].map((m)=>m.textContent)`);
  const count = () => ev(`const b=document.getElementById('st-mistakes');return b.hidden?null:b.textContent`);
  const tip = () => ev(`return document.querySelector('.cm-mistake-tip')?.textContent??null`);
  const press = (label) => ev(`[...document.querySelectorAll('.cm-mistake-tip button')].find((b)=>b.textContent===arguments[0]).click()`, label);

  await open('bad.yml'); await until(async () => (await marks()).length === 3, 'three marked');
  same('marked when it opens', [await marks(), await count()], [['image:', '-', 'db'], '⚠ 3 mistakes']);
  await ev(`document.getElementById('st-mistakes').click()`); await wait(100);
  ok('a click in the status bar goes to the first', /needs a space after the colon/.test(await tip()), await tip());
  await t.shot(dir + '/yaml.png');
  await press('Add space'); await until(async () => (await count()) === '⚠ 2 mistakes', 'one fewer');
  same('its button puts it right', await text(), COMPOSE.replace('image:nginx', 'image: nginx'));
  await run('edit.undo'); await until(async () => (await count()) === '⚠ 3 mistakes', 'three again');
  await run('yaml.fix'); await said(/^Spacing fixed$/); await until(async () => (await count()) === null, 'none left');
  same('Fix YAML spacing', await text(), FIXED);
  await run('edit.undo'); same('one undo takes it back', await text(), COMPOSE);

  await open('choice.yaml'); await run('yaml.fix'); await said(/1 mistake needs a look/);
  same('what could go two ways is left', await text(), files['choice.yaml']);
  await press('0 spaces'); await wait(60); same('until one is chosen', await text(), 'a:\n  b: 1\nc: 2\n');
  await open('tabs.yaml'); await run('yaml.fix'); await said(/^Spacing fixed$/); same('tabs become spaces', await text(), 'a:\n  b:\n    - x\n    - y\n  c: 1\n');

  await open('work.yaml'); await put('a: 1\n|'); await keys('b:2'); await wait(150);
  same('nothing is marked in the middle of typing', [await marks(), await tip()], [[], null]);
  await until(async () => (await marks()).length === 1, 'marked after a pause'); same('and no text pops up over it', await tip(), null);
  await keys(['left'], ['left'], ['left']); ok('until the caret goes there', /space after the colon/.test(await tip()), await tip());
  await run('yaml.check'); await said(/^1 mistake$/); await put('a: 1\n'); await run('yaml.check'); await said(/^No mistakes/);
  await open('chart.yaml'); await run('yaml.check'); await said(/template/); same('a template has no marks', await marks(), []);

  // Lines that Multi Filter hides can't be changed, and it doesn't say that they were.
  await open('work.yaml'); await put('a:\n  - x\n   - y\n'); await run('search.filter'); await until(() => ev(`return !!document.querySelector('.sw [name=rule]')`), 'filter tab');
  await ev(`const e=document.querySelector('.sw [name=rule]');e.value='x';e.dispatchEvent(new Event('input'));document.querySelector('.sw [name=keep]').click();document.querySelector('.sw [name=hide]').click()`); await wait(300);
  await run('yaml.fix'); await said(/hidden/i); same('hidden lines stay as they are', await text(), 'a:\n  - x\n   - y\n');
  await ev(`document.querySelector('.sw [name=fade]').click()`); await wait(100); await run('yaml.fix'); await said(/^Spacing fixed$/); same('and are fixed once they show', await text(), 'a:\n  - x\n  - y\n');
  await ev(`document.querySelector('.sw [name=keep]').click()`); await keys(['esc']);

  // Converting.
  await open('two.yaml'); await run('yaml.toJson'); await until(async () => (await tab()) === 'two.json', 'JSON tab'); same('two documents become a list', await text(), '[\n  {\n    "a": 1\n  },\n  {\n    "a": 2\n  }\n]\n');
  await open('d.json'); await run('json.toYaml'); await until(async () => (await tab()) === 'd.yaml', 'YAML tab'); same('JSON to YAML', await text(), '# name\nb: "no"\n"n": 12345678901234567890\nv: 1.0\nl:\n  - 1\n  - x: null\n');
  await open('note.md'); await ev(`window.forgePad.view.dispatch({selection:{anchor:20}})`); await run('yaml.toJson'); await until(async () => /json/.test(await text()), 'JSON in the note');
  same('in a note, the code block becomes one of JSON', [await tab(), await text()], ['note.md', 'Some text\n\n```json\n{\n  "a": 1,\n  "b": 2\n}\n```\n']);
  await run('json.toYaml'); await until(async () => /yaml/.test(await text()), 'YAML in the note'); same('and back', await text(), 'Some text\n\n```yaml\na: 1\nb: 2\n```\n');
  await ev(`window.forgePad.view.dispatch({selection:{anchor:3}})`); await run('yaml.toJson'); await until(() => ev(`return /Highlight the YAML/.test(document.querySelector('.modal-wrap')?.textContent)`), 'what to highlight'); await keys(['esc']); await wait(100);
  same('ordinary text is left alone', await text(), 'Some text\n\n```yaml\na: 1\nb: 2\n```\n');
  await open('bad.json'); await run('json.toYaml'); await said(/^Not converted: there’s a mistake on line 3/); same('bad JSON stays', await tab(), 'bad.json');
  await open('bad.yml'); await run('yaml.toJson'); await said(/^Not converted: there’s a mistake on line 3/); same('bad YAML stays', await tab(), 'bad.yml');
  await open('x.txt'); await ev(`window.forgePad.view.dispatch({selection:{anchor:5,head:9}})`); await run('yaml.toJson'); await until(async () => (await tab()) === 'x.json', 'JSON of a selection');
  same('only the selected lines', await text(), '{\n  "k": [\n    1\n  ]\n}\n');

  const tools = async () => { await menu('Tools'); await wait(60); const r = await ev(`return [...document.querySelectorAll('.popup .mi')].filter((b)=>/YAML/.test(b.textContent)).map((b)=>b.disabled)`); await keys(['esc']); return r; };
  await open('good.yaml'); same('in the menu for YAML', await tools(), [false, false]);
  await open('x.txt'); same('greyed out for other files', await tools(), [true, true]);
});
