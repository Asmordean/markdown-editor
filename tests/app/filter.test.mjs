// The Filter tab of the search window: rules, faded and hidden lines, and that hidden lines can't be changed or lost.
import { readFileSync } from 'node:fs';
import { test, until, wait } from './app.mjs';

const log = ['1 INFO start', '2 ERROR db', '3 DEBUG health', '4 WARN disk', '5 INFO web', '6 ERROR health', '7 ERRORS none', '8 INFO stop'].join('\n') + '\n';
await test({ files: { 'a.log': log, 'b.log': 'x\ny\n', 'c.conf': 'a = 1\n# WARN\nb = 2\n', 'n.md': '# Title\n\none\n\ntwo\n' }, settings: { defaultMode: 'source' } }, async (t) => {
  const { ev, ok, same, text } = t;
  const q = (s) => ev(`return document.querySelector(arguments[0])?.textContent`, s);
  const click = async (name, i = 0) => { await ev(`document.querySelectorAll('.sw [name='+arguments[0]+']')[arguments[1]].click()`, name, i); await wait(80); };
  const type = async (i, value) => { await ev(`const e=document.querySelectorAll('.sw [name=rule]')[arguments[0]];e.value=arguments[1];e.dispatchEvent(new Event('input'))`, i, value); await wait(120); };
  const pick = async (name, value, i = 0) => { await ev(`const e=document.querySelectorAll('.sw [name='+arguments[0]+']')[arguments[2]];e.value=arguments[1];e.dispatchEvent(new Event('change'))`, name, value, i); await wait(80); };
  const lines = (cls = '.cm-line') => ev(`return [...document.querySelectorAll('#pane-a .cm-content '+arguments[0])].map((l)=>l.textContent)`, cls);
  const nums = async (cls) => (await lines(cls)).map((l) => l[0]).join('');
  const sum = () => q('.sw [data-sum]');
  const caret = (a, h = a) => ev(`const v=window.forgePad.view;v.dispatch({selection:{anchor:arguments[0],head:arguments[1]}});v.focus()`, a, h);
  const head = () => ev(`return window.forgePad.view.state.selection.main.head`);
  const answer = async (label) => { await until(() => ev(`const b=[...document.querySelectorAll('.modal button')].find((x)=>x.textContent===arguments[0]);b?.click();return !!b`, label), 'question'); await wait(120); };
  const status = () => q('#st-session');

  await t.open('a.log');
  await t.run('search.filter'); await until(() => q('.sw-rules') !== undefined && ev(`return !!document.querySelector('.sw-rules')`), 'filter tab');
  same('no rule, nothing faded', await nums('.cm-filter-out'), '');

  // ---- rules
  same('three empty filters', await ev(`return [...document.querySelectorAll('.sw [name=rule]')].map((e)=>e.value)`), ['', '', '']);
  same('with + and − off', await ev(`return document.querySelectorAll('.sw-kind[aria-pressed=false]').length`), 6);
  await type(0, 'ERROR');
  same('nothing happens before + or −', [await sum(), await nums('.cm-filter-out')], ['Click + or − in front of a filter', '']);
  await click('keep');
  same('one keep rule', await sum(), 'Keeps 3 of 8 lines');
  same('the others are faded', await nums('.cm-filter-out'), '13458');
  same('crossed out with a −, not only another colour', await ev(`const l=document.querySelector('.cm-filter-out');return [getComputedStyle(l,'::before').content,getComputedStyle(l).textDecorationLine]`), ['"−"', 'line-through']);
  await click('word'); same('whole words', await sum(), 'Keeps 2 of 8 lines');
  await click('keep', 1); await type(1, '^\\d warn'); same('plain text is plain text', await sum(), 'Keeps 2 of 8 lines');
  await click('re', 1); same('a regular expression, either case', await sum(), 'Keeps 3 of 8 lines');
  await click('case', 1); same('match case', await sum(), 'Keeps 2 of 8 lines'); await click('case', 1);
  await click('remove', 2); await type(2, 'health');
  same('a remove rule wins', [await sum(), await nums('.cm-filter-out')], ['Keeps 2 of 8 lines', '135678']);
  same('lines with each rule', await ev(`return [...document.querySelectorAll('.sw-hits')].map((x)=>x.textContent)`), ['2', '1', '2']);
  await click('keep', 2); same('+ instead keeps lines', [await sum(), await ev(`return [...document.querySelectorAll('.sw-rule')].at(-1).querySelectorAll('[aria-pressed=true].sw-kind').length`)], ['Keeps 4 of 8 lines', 1]);
  await click('keep', 2); same('clicked again, neither', await sum(), 'Keeps 3 of 8 lines'); await click('remove', 2);
  await click('addFilter'); same('a fourth, empty one changes nothing', [await ev(`return document.querySelectorAll('.sw-rule').length`), await sum()], [4, 'Keeps 2 of 8 lines']); await click('removeRule', 3);
  await pick('all', 'all'); same('all of the keep rules', await sum(), 'Keeps 0 of 8 lines'); await pick('all', '');
  await type(1, '('); ok('a wrong regular expression says so', /doesn’t work/.test(await q('.sw-rule:nth-of-type(3) + .sw-problem')), await q('.sw-rules'));
  same('and is left out', await sum(), 'Keeps 1 of 8 lines');
  await type(1, 'WARN');
  same('the file is as it was', [await text(), await ev(`return !!document.querySelector('.tab.active.dirty')`)], [log, false]);

  // ---- saved rules
  await click('saveRules'); await ev(`document.querySelector('.sw [name=filterName]').value='Trouble'`); await click('saveName');
  await until(() => t.saved().filters?.[0]?.name === 'Trouble' && t.saved().filters[0].rules.length === 3, 'saved rules');
  await click('removeRule', 2); same('rules changed since', await ev(`return document.querySelector('.sw [name=filters]').value`), '-1');
  await pick('filters', '0'); same('and back', await sum(), 'Keeps 2 of 8 lines');

  // ---- hidden lines
  await caret(0); await click('hide');
  if (process.env.KEEP_SHOT) await t.shot(process.env.KEEP_SHOT);
  same('only two lines show', (await lines()).filter(Boolean), ['2 ERROR db', '4 WARN disk']);
  ok('a bar says so', /^Showing 2 of 8 lines/.test(await q('.fl-bar span')), await q('.fl-bar span'));
  same('the caret is on a line that shows', await head(), log.indexOf('2 ERROR'));
  await ev(`document.querySelector('.sw [name=close]').click()`); await wait(80);
  same('they stay hidden without the window', (await lines()).filter(Boolean).length, 2);
  const at4 = log.indexOf('4 WARN');
  await caret(at4); await t.keys(['back']);
  same('Backspace doesn’t take hidden lines', await text(), log); ok('and it says why', /hidden lines/.test(await status()), await status());
  await t.keys(['left']); same('the caret goes past them', await head(), log.indexOf('2 ERROR') + 10);
  await t.keys(['right']); same('and back', await head(), at4);
  await t.keys(['ctrl', 'a']); await t.keys(['back']); same('nor does deleting everything', await text(), log);
  await ev(`window.forgePad.lineTools.reverse(window.forgePad.view)`); await wait(40); same('nor sorting', await text(), log);
  await t.keys(['ctrl', 'home']); same('Ctrl+Home is the first line that shows', await head(), log.indexOf('2 ERROR'));
  same('and shows nothing more', (await lines()).filter(Boolean).length, 2);
  same('copying leaves them out', await ev(`const v=window.forgePad.view;v.dispatch({selection:{anchor:0,head:v.state.doc.length}});v.focus();const d=new DataTransfer(),e=new ClipboardEvent('copy',{clipboardData:d,bubbles:true,cancelable:true});v.contentDOM.dispatchEvent(e);return d.getData('text/plain')`), '2 ERROR db\n4 WARN disk\n');
  await caret(at4 + 11); await t.keys('!'); same('a line that shows can be changed', await text(), log.replace('disk', 'disk!'));
  await wait(700); same('and the rest stays hidden', (await lines()).filter(Boolean).length, 2);
  await t.keys(['ctrl', 'z']); same('undo', await text(), log);
  await caret(at4); await t.keys(['ctrl', 'shift', 'k']); await wait(60);
  same('a whole line can go', await text(), log.replace('4 WARN disk\n', '')); await t.keys(['ctrl', 'z']); await wait(700);
  await caret(log.indexOf('5 INFO')); await wait(60);
  ok('going to a hidden line shows it', (await lines()).includes('5 INFO web'), await lines());

  // ---- find in hidden lines, other files, Show all
  await t.open('b.log'); await wait(80); same('another file is not filtered', await lines(), ['x', 'y', '']);
  await t.open('a.log'); await wait(80);
  await ev(`document.querySelector('.fl-bar button').click()`); await wait(120);
  same('Edit filter brings the rules', await ev(`return document.querySelectorAll('.sw [name=rule]').length`), 3);
  await ev(`document.querySelector('.sw [data-tab=replace]').click()`); await wait(80);
  await ev(`for(const [n,v] of [['search','ERROR'],['replace','E']]){const e=document.querySelector('.sw [name='+n+']');e.value=v;e.dispatchEvent(new Event('input'))}`); await click('replaceAll');
  same('Replace all leaves hidden lines alone', await text(), log.replace('2 ERROR', '2 E')); await caret(log.indexOf('2 ERROR')); await t.keys(['ctrl', 'z']);
  await ev(`document.querySelectorAll('.fl-bar button')[1].click()`); await wait(80);
  same('Show all', (await lines()).length, 9);

  // ---- the result
  await t.run('search.filter'); await wait(80); await click('toTab');
  await until(async () => (await text()) === '2 ERROR db\n4 WARN disk\n', 'the kept lines in a new tab');
  ok('named after the file', (await q('.tab.active')).includes('a filtered.log'), await q('.tab.active'));
  await t.open('a.log'); await wait(80); await t.run('search.filter'); await wait(80); await click('apply');
  await answer('Cancel'); same('Cancel changes nothing', await text(), log); await click('apply'); ok('it says how much goes', /deletes 6 lines and keeps 2 lines/.test(await q('.modal')), await q('.modal')); await answer('Apply');
  same('Apply Filters', await text(), '2 ERROR db\n4 WARN disk\n');
  await caret(0); await t.keys(['ctrl', 'z']); same('in one step to undo', await text(), log);
  same('the file on disk is as it was', readFileSync(t.vault + '/a.log', 'utf8'), log);

  // ---- hiding comments, which takes turns with it
  await t.open('c.conf'); await t.run('view.hideComments'); await wait(150); same('comments hidden, the filter window gone', [await lines(), await ev(`return !!document.querySelector('.sw')`)], [['a = 1', 'b = 2', ''], false]);
  await t.run('search.filter'); await wait(150); same('a filter shows them again', [(await lines()).length, await ev(`return !!document.querySelector('.cm-hiddenBar')`)], [4, false]);
  await click('hide'); await t.run('view.hideComments'); await wait(150); same('and back', [await lines(), await ev(`return !!document.querySelector('.fl-bar')`)], [['a = 1', 'b = 2', ''], false]);
  await t.run('view.hideComments'); await t.open('a.log'); await t.run('search.filter'); await wait(120);

  // ---- Reset
  if (process.env.KEEP_SHOT) { await click('hide'); await ev(`document.querySelector('.sw [name=rule]').focus()`); await wait(500); await t.shot(process.env.KEEP_SHOT); await click('fade'); }
  await click('reset'); await answer('Cancel'); same('Cancel keeps the filters', await ev(`return document.querySelectorAll('.sw [name=rule]').length`), 3);
  await click('reset'); await answer('Reset');
  same('Reset clears them', [await ev(`return [...document.querySelectorAll('.sw [name=rule]')].map((e)=>e.value)`), await nums('.cm-filter-out'), await text()], [['', '', ''], '', log]);
  same('but not the saved ones', t.saved().filters.length, 1);
  await type(0, 'one'); await click('keep');

  // ---- notes in Rendered mode
  await t.open('n.md'); await t.run('view.rendered'); await t.run('search.filter'); await wait(150);
  ok('Rendered mode asks for Source', /Source mode/.test(await q('.sw-mode span')), await q('.sw-mode'));
  await click('toSource'); await wait(150); ok('and the button goes there', (await lines('.cm-filter-out')).length > 0, await lines());
  await t.keys(['esc']); await wait(80); same('Esc in the text closes the window', await ev(`return !!document.querySelector('.sw')`), false);
  same('and nothing is faded', await lines('.cm-filter-out'), []);
});
