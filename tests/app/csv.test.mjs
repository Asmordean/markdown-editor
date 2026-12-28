// Format › Table: a Markdown table to CSV, CSV in a note to a table, and a .csv file to a table in a new tab.
import { test, until, wait } from './app.mjs';

const TABLE = '| Name | Note, etc |\n| :-- | --- |\n| A\\|b | one<br>two "q" |\n| **C** |  |';
const CSV = 'Name,"Note, etc"\nA|b,"one\ntwo ""q"""\n**C**,\n';
const TIDY = '| a   | b   |\n| --- | --- |\n| 1   | 2   |';
const files = { 'note.md': `# T\n\n${TABLE}\n\nend\n`, 'euro.csv': 'Item;Price\r\nPipe 5";1,5\r\nTape;2,25\r\n', 'work.md': '', 'bad.csv': 'a,b\n1,"2\n' };

await test({ files, settings: { defaultMode: 'source' } }, async (t) => {
  const { ev, same, ok, run, open, text, put, menu } = t;
  const tab = () => ev(`return document.querySelector('.tab.active .nm').textContent`);
  const status = () => ev(`return document.getElementById('st-session').textContent`);
  const caretAt = (s, to = s) => ev(`const v=window.forgePad.view,d=v.state.doc.toString();v.dispatch({selection:{anchor:d.indexOf(arguments[0]),head:d.indexOf(arguments[1])+(arguments[0]===arguments[1]?0:arguments[1].length)}})`, s, to);

  await open('note.md'); await caretAt('one');
  await run('table.toCsv'); await until(async () => (await tab()) === 'note.csv', 'CSV tab');
  same('table to CSV, in a new tab', await text(), CSV);
  await run('csv.toTable'); await until(async () => (await tab()) === 'note.md' && (await text()) !== files['note.md'], 'table tab');
  same('and back to a table', await text(), '| Name  | Note, etc      |\n| ----- | -------------- |\n| A\\|b  | one<br>two "q" |\n| **C** |                |\n');
  await open('note.md'); same('the note is as it was', await text(), files['note.md']);
  await caretAt('end'); await run('table.toCsv'); await wait(100);
  ok('outside a table, a message', (await tab()) === 'note.md' && /caret in a Markdown table/.test(await status()), await status());

  await open('euro.csv'); await run('csv.toTable'); await until(async () => (await tab()) === 'euro.md', 'table of a file');
  same('semicolons, decimal commas and an inch mark', await text(), '| Item    | Price |\n| ------- | ----- |\n| Pipe 5" | 1,5   |\n| Tape    | 2,25  |\n');

  await open('work.md');
  await put('x\n\na,b\n|1,2\n\ny'); await run('csv.toTable'); await wait(100);
  same('the lines around the caret become a table', await text(), `x\n\n${TIDY}\n\ny`);
  await run('edit.undo'); await wait(60); same('undo', await text(), 'x\n\na,b\n1,2\n\ny');
  await put('x\na\tb\n1\t2\ny'); await caretAt('a', '2'); await run('csv.toTable'); await wait(100);
  same('selected lines, with empty lines put around the table', await text(), `x\n\n${TIDY}\n\ny`);
  await put('```csv\na,b\n|1,2\n```\n'); await run('csv.toTable'); await wait(100);
  same('a code block of CSV', await text(), TIDY + '\n');
  await put('Only wor|ds'); await run('csv.toTable'); await wait(100);
  ok('ordinary text is left alone', (await text()) === 'Only words' && /Select the CSV/.test(await status()), await status());

  await open('bad.csv'); await run('csv.toTable'); await wait(100);
  ok('an unclosed quote is reported', (await tab()) === 'bad.csv' && /line 2 is never closed/.test(await status()), await status());
  await menu('Format'); await wait(60);
  await ev(`[...document.querySelectorAll('.popup .mi')].find((b)=>b.textContent.startsWith('Table')).dispatchEvent(new MouseEvent('mouseenter',{bubbles:true}))`); await wait(400);
  same('menu items in a CSV file', await ev(`return [...document.querySelectorAll('.popup .mi')].filter((b)=>/^Convert (table|CSV)/.test(b.textContent)).map((b)=>b.disabled)`), [true, false]);
});
