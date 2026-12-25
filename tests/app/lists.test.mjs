// Typing lists: what Tab and Backspace do to an item's number.
import { test } from './app.mjs';

await test({ files: { 'n.md': 'start\n' } }, async ({ open, run, put, keys, text, same }) => {
  await open('n.md');
  for (const mode of ['rendered', 'source']) {
    await run('view.' + mode);
    const typed = async (name, from, press, want) => { await put(from); await keys(...press); same(`${mode}: ${name}`, await text(), want); };
    await typed('Tab on a new, empty item starts at 1', '', ['1. one', ['enter'], ['tab'], 'in'], '1. one\n   1. in');
    await typed('Tab further down the list too', '', ['1. one', ['enter'], 'two', ['enter'], ['tab'], 'in', ['enter'], 'more'], '1. one\n2. two\n   1. in\n   2. more');
    await typed('Backspace on an empty item, then a bullet at the same level', '', ['1. one', ['enter'], ['back'], '- b'], '1. one\n- b');
    await typed('and in a list inside another', '1. one\n   1. in|', [['enter'], ['back'], '- b'], '1. one\n   1. in\n   - b');
    await typed('a number after a bullet', '- one|', [['enter'], ['back'], '1. n'], '- one\n1. n');
    await typed('in a quote', '> 1. one|', [['enter'], ['back'], '- b'], '> 1. one\n> - b');
    await typed('Backspace in an item with text only takes a letter', '1. one\n2. two|', [['back']], '1. one\n2. tw');
    await typed('a list that doesn’t count up: the new one still starts at 1', '1. one\n1. two\n7. |', [['tab'], 'in'], '1. one\n1. two\n   1. in');
    await typed('Shift+Tab goes back out', '1. one\n   1. in|', [['shift', 'tab']], '1. one\n2. in');
    await typed('code is left alone', '```\n1. |\n```', [['back']], '```\n1.\n```');
  }
  await put('- one|'); await keys(['tab']); same('source: Tab on a first item still indents', (await text()).trim(), '- one'); same('  by some spaces', /^\s+- one$/.test(await text()), true);
});
