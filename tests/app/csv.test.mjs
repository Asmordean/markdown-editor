// Tools › Convert: a Markdown table to CSV and back in a note, and a .csv file to a table in a new tab.
import { test, until, wait } from './app.mjs';
import { dir } from './env.mjs';

const TABLE = '| Name | Note, etc |\n| :-- | --- |\n| A\\|b | one<br>two "q" |\n| **C** |  |';
const CSV = 'Name,"Note, etc"\nA|b,"one\ntwo ""q"""\n**C**,\n';
const TIDY = '| a   | b   |\n| --- | --- |\n| 1   | 2   |';
const files = { 'note.md': `# T\n\n${TABLE}\n\nend\n`, 'euro.csv': 'Item;Price\r\nPipe 5";1,5\r\nTape;2,25\r\n', 'work.md': '', 'bad.csv': 'a,b\n1,"2\n' };

await test({ files, settings: { defaultMode: 'source' } }, async (t) => {
  const { ev, same, ok, run, open, text, put, menu, keys } = t;
  const tab = () => ev(`return document.querySelector('.tab.active .nm').textContent`);
  const caretAt = (s, to = s) => ev(`const v=window.forgePad.view,d=v.state.doc.toString();v.dispatch({selection:{anchor:d.indexOf(arguments[0]),head:d.indexOf(arguments[1])+(arguments[0]===arguments[1]?0:arguments[1].length)}})`, s, to);

  await open('note.md'); await caretAt('one');
  const notice = async () => { const s = await until(() => ev(`return document.querySelector('.msgbox .mb-text')?.textContent`), 'notice'); await ev(`document.querySelector('.msgbox .modal-actions button').click()`); await wait(60); return s; };
  await run('table.toCsv'); await wait(100);
  same('table to CSV, in a code block', await text(), `# T\n\n\`\`\`csv\n${CSV}\`\`\`\n\nend\n`);
  await run('csv.toTable'); await wait(100);
  same('and straight back to a table', await text(), '# T\n\n| Name  | Note, etc      |\n| ----- | -------------- |\n| A\\|b  | one<br>two "q" |\n| **C** |                |\n\nend\n');
  await run('edit.undo'); await run('edit.undo'); await wait(60); same('undo', await text(), files['note.md']);
  await caretAt('end'); await run('table.toCsv');
  ok('outside a table, a notice', /Highlight the table/.test(await notice()) && (await text()) === files['note.md']);
  await caretAt('# T', 'end'); await run('table.toCsv'); await wait(100); ok('a table that is highlighted', (await text()).includes('```csv\nName,'), await text());
  await run('edit.undo'); await wait(60);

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
  await put('Hello, wor|ld'); await run('csv.toTable');
  ok('ordinary text is left alone, with a notice', /Highlight the CSV/.test(await notice()) && (await text()) === 'Hello, world');
  // Several blocks and the caret in none of them; then a block's text, all of it or a part, highlighted.
  const TWO = 'one\n\n```csv\na,b\n1,2\n```\n\n```csv\nc,d\n3,4\n5,6\n```\n';
  await put('|' + TWO); await run('csv.toTable'); ok('several blocks', /Highlight the CSV/.test(await notice()) && (await text()) === TWO);
  await caretAt('a,b', '1,2'); await run('csv.toTable'); await wait(100); same('a highlighted block goes with its fences', await text(), TWO.replace('```csv\na,b\n1,2\n```', TIDY));
  await caretAt('c,d', '3,4'); await run('csv.toTable'); await wait(100); ok('a part of one goes under it', (await text()).endsWith('5,6\n```\n\n| c   | d   |\n| --- | --- |\n| 3   | 4   |\n'), await text());

  await open('bad.csv'); await run('csv.toTable');
  ok('an unclosed quote is reported', /line 2 is never closed/.test(await notice()) && (await tab()) === 'bad.csv');
  await menu('Format'); await wait(60);
  await ev(`[...document.querySelectorAll('.popup .mi')].find((b)=>b.textContent.startsWith('Table')).dispatchEvent(new MouseEvent('mouseenter',{bubbles:true}))`); await wait(400);
  same('menu items in a CSV file', await ev(`return [...document.querySelectorAll('.popup .mi')].filter((b)=>/^Convert (table|CSV)/.test(b.textContent)).map((b)=>b.disabled)`), [true, false]);
  await keys(['esc'], ['esc']);

  // The right-click menu.
  const labels = () => ev(`return document.getElementById('popup').hidden?null:[...document.querySelectorAll('#popup .mi')].map((b)=>b.querySelector('span').textContent)`);
  const convert = async () => (await labels())?.filter((l) => l.startsWith('Convert')) ?? null;
  const rightClick = async (x, y) => { await t.click(x, y, { button: 2 }); await wait(200); };
  const onText = async (s) => rightClick(...await ev(`const v=window.forgePad.view,r=v.coordsAtPos(v.state.doc.toString().indexOf(arguments[0])+1);return [r.left+1,(r.top+r.bottom)/2]`, s));
  const NOTE = `Some, words\n\n${TIDY}\n\nx,y\n3,4\n\nend`;
  await open('work.md'); await put('|' + NOTE); await wait(150);
  await onText('| 1'); same('right-click on a table', await convert(), ['Convert table to CSV', 'Convert table to JSON']);
  ok('with the usual items too', (await labels()).includes('Paste as plain text'), await labels());
  await t.item('Convert table'); await wait(100); ok('converts it', (await text()).includes('```csv\na,b\n1,2\n```'), await text()); await run('edit.undo'); await wait(60);
  await open('euro.csv'); await onText('Tape'); same('right-click in a CSV file', await convert(), ['Convert CSV to table', 'Convert CSV to JSON']); await keys(['esc']);
  await open('work.md'); await onText('3,4'); same('right-click on CSV in a note', await convert(), ['Convert CSV to table', 'Convert CSV to JSON']);
  await t.item('Convert CSV'); await wait(100); same('converts those lines', await text(), NOTE.replace('x,y\n3,4', '| x   | y   |\n| --- | --- |\n| 3   | 4   |'));
  await put('|' + NOTE); await run('view.rendered'); await until(() => ev(`return document.querySelectorAll('.cm-lp-block td').length===2`), 'table drawn'); await wait(150);
  await rightClick(...await ev(`const r=document.querySelectorAll('.cm-lp-block td')[1].getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]`));
  same('right-click on a drawn table', await convert(), ['Convert table to CSV', 'Convert table to JSON']);
  await t.shot(dir + '/csv-menu.png');
  await t.item('Convert table'); await wait(100); ok('converts that too', (await text()).includes('```csv\na,b\n1,2\n```'), await text());
  // Last, as the test can't close the webview's own menu.
  await keys(['esc'], ['esc']); await open('work.md'); await run('view.source'); await wait(100);
  await onText('Some,'); same('ordinary text keeps the usual menu', await convert(), null);
});
