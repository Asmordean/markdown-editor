// [[Links]] between notes: which note one means, "Linked from", and changes made outside ForgePad.
import { rmSync, writeFileSync } from 'node:fs';
import { test, until, wait } from './app.mjs';

const many = Object.fromEntries(Array.from({ length: 1500 }, (_, i) => [`Lots/n${i}.md`, `# n${i}\n\n[[Hub]] and [[n${i + 1}]]\n`]));
await test({ files: { ...many, 'Hub.md': '# Hub\n', 'A/Plan.md': 'plan A, see [[Hub]]\n', 'B/deep/Plan.md': 'plan B\n', 'A/from.md': '[[Plan]] [[b/deep/plan.md]] [[Nowhere]]\n', 'from.md': '[[plan]]\n' }, settings: { sideTab: 'outline' } }, async (t) => {
  const { ev, ok, same, open, run, vault, put } = t;
  const follow = async (target) => { await ev(`window.dispatchEvent(new CustomEvent('fp-wiki',{detail:{kind:'wiki',target:arguments[0],heading:'',alias:''}}))`, target); await wait(250); return (await t.text()).slice(0, 6); };
  const from = () => ev(`return [...document.querySelectorAll('#backlinks .ol')].map((b)=>b.title)`);
  await open('A/Plan.md'); await until(async () => (await from()).length, 'links to the plan'); same('Linked from: the note beside it, and one that means the nearest to the top', (await from()).sort(), ['A/from.md', 'from.md']);
  await open('B/deep/Plan.md'); await until(async () => (await from()).length === 1, 'the other plan'); same('the other note of that name has its own', await from(), ['A/from.md']);
  await open('A/from.md'); await run('view.rendered'); await wait(200);
  same('a link to no note looks different', await ev(`return [...document.querySelectorAll('.cm-lp-wiki')].map((e)=>e.classList.contains('cm-lp-missing'))`).then((l) => l.at(-1)), true);
  same('a link goes to the note in the same folder', await follow('Plan'), 'plan A');
  await open('A/from.md'); same('with a folder, to that one', await follow('b/deep/plan.md'), 'plan B');
  await open('from.md'); same('else to the one with the shortest path', await follow('plan'), 'plan A');

  await open('Hub.md'); await until(async () => (await from()).length === 1501, 'linked from 1,501 notes');
  const pause = await ev(`const v=window.forgePad.view;v.dispatch({changes:{from:0,insert:' '},userEvent:'input.type'});return 1`).then(async () => { let worst = 0; for (let i = 0; i < 20; i++) { const s = Date.now(); await ev(`return 1`); worst = Math.max(worst, Date.now() - s); await wait(25); } return worst; });
  ok('typing in a note that everything links to doesn’t stall', pause < 250, pause);

  writeFileSync(vault + '/from.md', 'now [[Hub]]\n'); writeFileSync(vault + '/B/new.md', '[[Hub]]\n'); rmSync(vault + '/A/Plan.md');
  await run('vault.refresh'); await until(async () => (await from()).length === 1502, 'refreshed');
  const list = await from(); ok('Refresh finds notes changed, added and deleted elsewhere', list.includes('from.md') && list.includes('B/new.md') && !list.includes('A/Plan.md'));
  await run('vault.refresh'); await wait(1500); same('unchanged notes stay', (await from()).length, 1502);
  await open('B/deep/Plan.md'); await put('to [[Hub]]'); await run('file.save'); await open('Hub.md'); await until(async () => (await from()).length === 1503, 'saved'); ok('a saved note counts at once', true);
});
