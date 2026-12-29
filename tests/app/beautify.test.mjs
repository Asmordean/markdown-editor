// Format › Beautify: each kind of file, the caret, undo, and files it must leave alone.
import { test, until, wait } from './app.mjs';

const FILES = {
  'a.json': ['{"a":1,"b":{"c":[1,2,3]},"d":"{x"}', '{\n  "a": 1,\n  "b": {\n    "c": [1, 2, 3]\n  },\n  "d": "{x"\n}\n'],
  'a.js': ["function f(a){return 'x'+a}", "function f(a) {\n  return 'x' + a;\n}\n"],
  'a.ts': ['let a:number=1', 'let a: number = 1;\n'],
  'tabs.js': ['if(a){\n\tb()\n}', 'if (a) {\n\tb();\n}\n'],
  'a.css': ['a{color:red}', 'a {\n  color: red;\n}\n'],
  'a.scss': ['a{b{color:red}}', 'a {\n  b {\n    color: red;\n  }\n}\n'],
  'a.less': ['@c:red;a{color:@c}', '@c: red;\na {\n  color: @c;\n}\n'],
  'a.html': ['<div><p>Hi</p><script>let a=1</script></div>', '<div>\n  <p>Hi</p>\n  <script>\n    let a = 1;\n  </script>\n</div>\n'],
  'a.vue': ['<template><p>{{a}}</p></template>', '<template>\n  <p>{{ a }}</p>\n</template>\n'],
  'a.xml': ['<a><b>1</b><p>Hi <i>x</i>, y</p></a>', '<a>\n  <b>1</b>\n  <p>Hi <i>x</i>, y</p>\n</a>\n'],
  'a.yaml': ['a:   1\nb: [1,2]', 'a: 1\nb: [1, 2]\n'],
  'a.php': ['<?php\nif($a){echo 1;}', '<?php\nif ($a) {\n    echo 1;\n}\n'],
  'a.sql': ['select a from t', 'select\n  a\nfrom\n  t\n'],
  'a.md': ['* $x^*$ and $y^*$ *i* __b__ [[a_b]]\n\n|a|b|\n|-|-|\n|1|long|', '- $x^*$ and $y^*$ *i* __b__ [[a_b]]\n\n| a   | b    |\n| --- | ---- |\n| 1   | long |\n']
};
const files = { ...Object.fromEntries(Object.entries(FILES).map(([n, [text]]) => [n, text])), 'c.py': 'a=1',
  'bad.json': '{\n"a": 1,\n"b": }', 'bad.js': 'let a;\nlet b = #1;', 'bad.ts': 'let a;\nlet b: = 1;', 'bad.css': 'a{}\nb{color:red', 'bad.html': '<p>\n</div>',
  'bad.yaml': 'a: 1\nb: [1,\nc: }', 'bad.php': '<?php\n$a = 1;\n$b = ;', 'bad.sql': 'select a\nfrom t where (a = 1;', 'bad.xml': '<a>\n<b></a>' };

await test({ files, settings: { defaultMode: 'source' } }, async (t) => {
  const { ev, ok, same, run, open, keys, menu, text, put } = t;
  const status = () => ev(`return document.getElementById('st-session').textContent`);
  const beautify = async (go = () => run('edit.beautify')) => { await go(); await until(async () => /^(Beautified|Nothing to)/.test(await status()), 'beautified'); };

  for (const [name, [before, after]] of Object.entries(FILES)) {
    await open(name); await beautify();
    same(name, await text(), after);
    await ev(`document.getElementById('st-session').textContent=''`);
    await beautify(); same(name + ' again changes nothing', [await status(), await text()], ['Nothing to beautify', after]);
    await run('edit.undo'); same(name + ' is back after one undo', await text(), before);
    await ev(`document.getElementById('st-session').textContent=''`);
  }

  await open('a.js'); await put('function f(a){if(a){return [1,2]}\nconst here|=1;}');
  await beautify(() => keys(['alt', 'shift', 'f']));
  const r = await ev(`const s=window.forgePad.view.state,h=s.selection.main.head;return s.doc.sliceString(0,h)`);
  ok('Shift+Alt+F works, and the caret stays in its word', r.endsWith('const here'), r);

  // A mistake: the caret goes to it, and it's underlined with what's wrong beside it.
  const mistake = () => ev(`const s=window.forgePad.view.state,h=s.selection.main.head,l=s.doc.lineAt(h),m=document.querySelector('#pane-a .cm-mistake');
    return m&&{at:[l.number,h-l.from+1],marked:m.textContent,tip:document.querySelector('.cm-mistake-tip')?.textContent??null}`);
  for (const [name, at, marked, says] of [
    ['bad.json', [3, 6], '}', /^Unexpected token$/], ['bad.js', [2, 9], '#1', /^Unexpected digit after hash token/], ['bad.ts', [2, 8], '=', /^Type expected/],
    ['bad.css', [2, 1], 'b', /^Unclosed block$/], ['bad.html', [2, 1], '<', /^Unexpected closing tag/], ['bad.yaml', [2, 4], '[', /^This \[ is never closed/],
    ['bad.php', [3, 6], ';', /^Unexpected ';'$/], ['bad.sql', [2, 20], ';', /^Parse error/], ['bad.xml', [2, 7], '>', /^The file ends/]
  ]) {
    await open(name); await run('edit.beautify');
    const got = await until(async () => { const m = await mistake(); return m?.tip && m; }, name + ' marked'); // YAML is marked before it's asked for, without the text
    ok(name + ': the mistake is marked', JSON.stringify([got.at, got.marked]) === JSON.stringify([at, marked]) && says.test(got.tip), got);
    same(name + ' is as it was', await text(), files[name]);
  }
  await open('bad.json'); await until(mistake, 'still marked');
  ok('no dialog', await ev(`return !document.querySelector('.modal-wrap')`));
  same('the underline is wavy and orange', await ev(`const c=(v)=>{const e=document.body.appendChild(document.createElement('i'));e.style.color=v;const r=getComputedStyle(e).color;e.remove();return r};const s=getComputedStyle(document.querySelector('.cm-mistake'));return [s.textDecorationLine,s.textDecorationStyle,s.textDecorationColor===c('var(--vc2)')]`), ['underline', 'wavy', true]);
  if (process.env.FORGEPAD_SHOT) await t.shot(process.env.FORGEPAD_SHOT);
  await keys(['up']);
  same('the text beside it goes when the caret leaves, the underline stays', await mistake().then((m) => [m.marked, m.tip]), ['}', null]);
  await keys(['down'], ['end'], ['left'], '2'); await until(async () => !(await mistake()), 'the mark is gone');
  ok('editing the line takes the underline away', true);
  await beautify(); same('and then it can be beautified', await text(), '{\n  "a": 1,\n  "b": 2\n}\n');

  await open('c.py'); await menu('Format');
  ok('greyed out for other files', await ev(`return [...document.querySelectorAll('.popup .mi')].find((b)=>b.textContent.startsWith('Beautify')).disabled`));
  await keys(['esc']); await run('edit.beautify'); await wait(200);
  same('which stay as they were', await text(), 'a=1');
});
