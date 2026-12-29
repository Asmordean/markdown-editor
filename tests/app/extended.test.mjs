// Lists counted as in print, "> [!NOTE]" boxes, ~one tilde~ and ==highlight==, in Rendered mode, tables,
// canvas cards, print, HTML and Word, and text that only looks like them.
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { bin, repo, dir as S, port } from './env.mjs';

const home = mkdtempSync(S + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev';
for (const d of [vault + '/notes/sub', vault + '/images', home + '/outside', conf]) mkdirSync(d, { recursive: true });
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
for (const f of [vault + '/notes/here.png', vault + '/images/top.png', vault + '/notes/sub/in sub.png', vault + '/notes/a(1).png', home + '/outside/far.png']) writeFileSync(f, png);
writeFileSync(conf + '/settings.json', JSON.stringify({ vault, floatWindows: false, defaultMode: 'rendered', checkUpdates: false, historyEnabled: false, remoteImages: 'deny', templatePlacesAsked: { [vault]: true } }));
const drv = spawn('WebKitWebDriver', ['--port=' + port], { env: { ...process.env, TAURI_WEBVIEW_AUTOMATION: 'true', XDG_CONFIG_HOME: home + '/config', XDG_DATA_HOME: home + '/data', XDG_CACHE_HOME: home + '/cache' }, stdio: 'ignore' });
const until = async (f, what, ms = 15000) => { const end = Date.now() + ms; let last; for (;;) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } if (Date.now() > end) throw Error('timeout: ' + what + ' ' + (last?.message ?? '')); await new Promise((r) => setTimeout(r, 50)); } };
const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000) }); const j = await r.json(); if (!r.ok) throw Error(JSON.stringify(j.value).slice(0, 400)); return j.value; };
let sid, fails = 0; const ok = (n, v, i = '') => { if (!v) fails++; console.log(v ? 'PASS' : 'FAIL', n, v ? '' : JSON.stringify(i)); };
try {
  await until(() => call('GET', '/status'), 'driver');
  sid = (await call('POST', '/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: bin, args: [] } } } })).sessionId;
  const ev = (script, ...args) => call('POST', `/session/${sid}/execute/sync`, { script, args });
  await until(() => ev(`return !!window.forgePad && !!document.querySelector('.tab')`), 'app ready');
  if (await ev(`return window.forgePad.settings.vault`) !== vault) throw Error('not using the temporary vault');
  const nap = (ms) => new Promise((r) => setTimeout(r, ms));
  const f = vault + '/notes/n.md';
  writeFileSync(f, 'start\n');
  await ev(`void window.forgePad.openPaths([arguments[0]])`, f);
  await until(() => ev(`return window.forgePad.view.state.doc.toString()==='start\\n'`), 'note open');
  await ev(`void window.forgePad.run('view.rendered')`);
  // The caret goes to an empty last line, so nothing shows its Markdown.
  const show = async (text) => {
    await ev(`const v=window.forgePad.view;v.dispatch({changes:{from:0,to:v.state.doc.length,insert:arguments[0]},selection:{anchor:arguments[0].length}})`, text + '\n\n\n');
    await nap(60);
  };
  const lines = () => ev(`return [...document.querySelectorAll('#pane-a .cm-line')].map((l)=>l.textContent)`);

  const caret = (pos) => ev(`window.forgePad.view.dispatch({selection:{anchor:arguments[0]}})`, pos);
  const head = () => ev(`return window.forgePad.view.state.selection.main.head`);
  const q = (sel, prop = 'textContent') => ev(`return [...document.querySelectorAll('#pane-a '+arguments[0])].map((x)=>x[arguments[1]])`, sel, prop);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const html = async (text) => call('POST', `/session/${sid}/execute/async`, { script: `const d=arguments[arguments.length-1];window.forgePad.standaloneHtml(arguments[0],'md','n',{}).then(d,(e)=>d('error: '+e))`, args: [text] }).then((x) => x.slice(x.indexOf('<body')));
  const chunks = readdirSync(repo + '/dist/assets').filter((x) => /^docx.*\.js$/.test(x));
  const word = async (note) => {
    const b64 = await call('POST', `/session/${sid}/execute/async`, { script: `const d=arguments[arguments.length-1];(async()=>{for(const c of arguments[2]){const m=await import('/assets/'+c);if(m.markdownToDocx)return m.markdownToDocx(arguments[0],{title:'n',path:arguments[1]})}return 'error: no Word export in the build'})().then(d,(e)=>d('error: '+(e?.stack||e)))`, args: [note, f, chunks] });
    if (b64.startsWith('error')) throw Error(b64);
    const zip = Buffer.from(b64, 'base64'), files = {};
    for (let at = zip.indexOf('PK\x01\x02', 0, 'latin1'); at >= 0 && zip.readUInt32LE(at) === 0x02014b50;) {
      const size = zip.readUInt32LE(at + 20), nl = zip.readUInt16LE(at + 28), from = zip.readUInt32LE(at + 42);
      const start = from + 30 + zip.readUInt16LE(from + 26) + zip.readUInt16LE(from + 28), raw = zip.subarray(start, start + size);
      files[zip.toString('utf8', at + 46, at + 46 + nl)] = zip.readUInt16LE(at + 10) ? inflateRawSync(raw) : raw;
      at += 46 + nl + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    }
    if (process.env.KEEP_DOCX) writeFileSync(process.env.KEEP_DOCX, zip);
    return files['word/document.xml'].toString();
  };
  /** The runs (or paragraphs) of a document holding some text. */
  const part = (xml, tag, text) => (xml.match(new RegExp(`<w:${tag}>.*?</w:${tag}>`, 'gs')) || []).filter((x) => x.includes(text)).join('');

  // ---- list numbers
  await show('1. one\n3. two\n8. three\n   1. in\n   1. in two\n\ntext\n\n5) five\n5) six');
  ok('lists count up from their first number', same(await q('.cm-lp-num'), ['1.', '2.', '3.', '1.', '2.', '5)', '6)']), await q('.cm-lp-num'));
  await caret(9);
  ok('the line with the caret shows what is typed', (await lines())[1] === '3. two', await lines());
  await show(Array.from({ length: 11 }, () => '1. x').join('\n'));
  ok('ten and up', (await q('.cm-lp-num')).at(-1) === '11.', await q('.cm-lp-num'));
  await show('- 4. a\n  9. b');
  ok('a list that starts on the line of another', (await lines())[1].includes('5.'), await lines());
  await show('> 1. a\n> 7. b');
  ok('in a quote', (await lines())[1].includes('2.') && !(await lines())[1].includes('7.'), await lines());

  // ---- boxes
  const boxes = Object.entries({ NOTE: 'Note', tip: 'Tip', Important: 'Important', WARNING: 'Warning', CAUTION: 'Caution' });
  await show(boxes.map(([k]) => `> [!${k}]\n> Text of **${k}**`).join('\n\n'));
  ok('the five boxes show their names', same(await q('.cm-lp-alerttitle'), boxes.map((x) => x[1])), await lines());
  ok('each in its own colour', new Set(await ev(`return [...document.querySelectorAll('#pane-a .cm-lp-alerttitle')].map((x)=>getComputedStyle(x).color+getComputedStyle(x.closest('.cm-line')).borderLeftColor)`)).size === 5);
  ok('their text is plain text, not a grey quote', await ev(`const l=[...document.querySelectorAll('#pane-a .cm-lp-alert')][1],s=getComputedStyle(l.querySelector('span'));return s.fontStyle==='normal'&&s.color===getComputedStyle(l).color`));
  await caret(4);
  ok('the caret shows the source', (await lines())[0] === '[!NOTE]' && (await q('.cm-lp-alerttitle')).length === 4, await lines());
  await show('> [!NOTE] with more\n> text\n\n> [!OTHER]\n> text\n\n- > [!NOTE]\n  > in a list');
  ok('other quotes stay quotes', (await q('.cm-lp-alerttitle')).length === 0 && (await q('.cm-lp-quote')).length >= 4, await lines());

  // ---- one tilde and highlight
  await show('a ~gone~ b ~~also~~ c ==lit **both**== d');
  ok('one tilde strikes, == highlights', (await lines())[0] === 'a gone b also c lit both d' && same(await q('.cm-lp-strike'), ['gone', 'also']) && (await q('.cm-lp-hl')).join('') === 'lit both', await lines());
  await caret(4);
  ok('the caret shows the symbols', (await lines())[0].startsWith('a ~gone~ b also'), await lines());
  await show('日本==語==です');
  ok('without spaces, where there are none', (await lines())[0] === '日本語です', await lines());
  const plain = ['x==1 && y==2', 'a == b == c', '日本~語 ~です', 'PATH=~/bin:~/lib', 'from ~5 to ~10', '=== three ===', '`==code==`', '\\==no\\=='];
  await show(plain.join('\n\n'));
  ok('text that only looks like them stays', (await q('.cm-lp-strike')).length === 0 && (await q('.cm-lp-hl')).length === 0, await lines());
  const page = await html(plain.join('\n\n'));
  ok('in HTML too', !/<s>|<mark>/.test(page), page);

  // ---- sub- and superscript
  await show('H~2~O, x^2^ and 2^**nd**^, not ~gone~ or ~~this~~');
  ok('H~2~O and x^2^', (await lines())[0] === 'H2O, x2 and 2nd, not gone or this' && same([await q('.cm-lp-sub'), (await q('.cm-lp-sup')).join('|'), await q('.cm-lp-strike')], [['2'], '2|nd', ['gone', 'this']]), [await lines(), await q('.cm-lp-sup')]);
  await caret(2);
  ok('the caret shows their symbols', (await lines())[0].startsWith('H~2~O, x2 and'), await lines());
  const noScript = ['$a^2+b^2$ and $x~1~y$', '2 ^ 3 ^ 4', 'a^b c^d', 'x\\^2^', '[a^b](u^c)', '`x^2^`', '10~20', 'a~/b~c', 'x[^1][^2]'];
  await show(noScript.join('\n\n'));
  ok('formulas, links and code keep their symbols', (await q('.cm-lp-sub')).length === 0 && (await q('.cm-lp-sup')).length === 0, await lines());
  const noPage = await html(noScript.join('\n\n')); ok('in HTML too', !/<su[bp]>(?!<a)/.test(noPage.replace(/<(math|span)[\s\S]*?<\/\1>/g, '')), noPage);
  await show('| A |\n|---|\n| H~2~O x^2^ |'); ok('in tables', same([await q('td sub'), await q('td sup')], [['2'], ['2']]), await q('table', 'innerHTML'));
  ok('HTML: sub and sup', (await html('H~2~O x^2^ y^*n*^')).includes('H<sub>2</sub>O x<sup>2</sup> y<sup><em>n</em></sup>'), await html('H~2~O x^2^ y^*n*^'));
  const scripts = await word('H~2~O x^3^'); ok('Word: sub and sup', part(scripts, 'r', '>2<').includes('w:val="subscript"') && part(scripts, 'r', '>3<').includes('w:val="superscript"'), part(scripts, 'r', '>2<'));
  await show('x2 y'); await ev(`const v=window.forgePad.view;v.focus();v.dispatch({selection:{anchor:1,head:2},userEvent:'select'});window.forgePad.run('fmt.sup')`); await nap(80);
  const doc1 = () => ev(`return window.forgePad.view.state.doc.line(1).text`);
  ok('Format › Superscript', (await doc1()) === 'x^2^ y', await doc1());
  await ev(`window.forgePad.run('fmt.sup')`); await nap(80); ok('and off again', (await doc1()) === 'x2 y', await doc1());
  await ev(`window.forgePad.run('view.source')`); await nap(80); await ev(`const v=window.forgePad.view;v.dispatch({selection:{anchor:1,head:2}});window.forgePad.run('fmt.sub')`); ok('in Source mode', (await doc1()) === 'x~2~ y', await doc1());
  await ev(`window.forgePad.run('view.rendered')`); await nap(80);

  // ---- tables, HTML and print
  await show('| A |\n|---|\n| ~x~ ==y== |');
  ok('in tables', same([await q('td s'), await q('td mark')], [['x'], ['y']]), await q('table', 'innerHTML'));
  const all = '> [!WARNING]\n> Careful\n>\n> - item\n\n~x~ ==y **z**== ~~w~~ ~a~~\n\n> plain';
  const out = await html(all);
  ok('HTML: boxes', /<blockquote class="alert alert-warning">\s*<p class="alert-title">Warning<\/p>\s*<p>Careful<\/p>/.test(out) && /<blockquote>\s*<p>plain/.test(out) && !out.includes('[!'), out);
  ok('HTML: marks', out.includes('<s>x</s> <mark>y <strong>z</strong></mark> <s>w</s> ~a~~'), out);
  ok('HTML: a box with nothing in it', /alert-title">Tip<\/p>\s*<\/blockquote>/.test(await html('> [!TIP]')), await html('> [!TIP]'));

  // ---- the language over code blocks
  const code = '```Bash title\necho hi\n```\n\n```\nplain\n```\n\n    indented\n\n```math\nx^2\n```\n\n```<b>\nodd\n```';
  const labels = [...(await html(code)).matchAll(/<pre><span class="code-lang">(.*?)<\/span><code/g)].map((m) => m[1]);
  ok('HTML: code blocks have their language, as in Rendered mode', same(labels, ['bash', 'plain text', '&lt;b&gt;']), labels);

  // ---- Word
  const doc = await word(all);
  ok('Word: a box has its name and colour', part(doc, 'p', '>Warning<').includes('<w:b/>') && /w:left [^>]*w:color="B07A10"/i.test(part(doc, 'p', '>Careful<')) && !doc.includes('[!') && !/B07A10/i.test(part(doc, 'p', '>plain<')), part(doc, 'p', '>Careful<'));
  const lists = await word('> [!WARNING]\n> Careful\n>\n> - item\n>   1. deeper\n>\n> after\n\n- outside');
  const left = (text) => { const p = part(lists, 'p', text); return { left: +/<w:ind [^>]*w:left="(\d+)"/.exec(p)?.[1], hanging: +/w:hanging="(\d+)"/.exec(p)?.[1] || 0, bar: +/<w:left [^>]*w:space="(\d+)"/.exec(p)?.[1] }; };
  const [text, item, deep] = [left('>Careful<'), left('>item<'), left('>deeper<')], bar = (x) => x.left - x.hanging - x.bar * 20;
  ok('Word: a list in a box is indented', item.left - item.hanging > text.left && deep.left > item.left && item.hanging > 0, [text, item, deep]);
  ok('Word: and the bar stays in line', bar(text) === bar(item) && bar(text) === bar(deep), [text, item, deep]);
  ok('Word: other lists are as before', !/<w:left /.test(part(lists, 'p', '>outside<')) && !/<w:ind /.test(part(lists, 'p', '>outside<')), part(lists, 'p', '>outside<'));
  const coded = await word(code);
  ok('Word: code blocks too', ['>bash<', '>plain text<'].every((x) => part(coded, 'p', x).includes('F6F8FA')) && coded.indexOf('>bash<') < coded.indexOf('>echo hi<') && coded.match(/w:keepNext/g).length === 4, part(coded, 'p', '>bash<'));
  if (process.env.WORD_NOTE) await word(process.env.WORD_NOTE);
  ok('Word: marks', part(doc, 'r', '>x<').includes('<w:strike/>') && part(doc, 'r', '>y ').includes('FFF0A6') && part(doc, 'r', '>z<').includes('<w:b/>'), doc.slice(-3000));

  if (process.env.KEEP_SHOT) {
    await show('1. First\n1. Second\n1. Third\n\n' + boxes.map(([k]) => `> [!${k}]\n> Text of **${k}** with ==highlight== and ~gone~`).join('\n\n') + '\n\n> A plain quote');
    await nap(200);
    writeFileSync(process.env.KEEP_SHOT, Buffer.from(await call('GET', `/session/${sid}/screenshot`), 'base64'));
  }

  // ---- canvas cards
  const cv = vault + '/notes/c.canvas';
  writeFileSync(cv, JSON.stringify({ nodes: [{ id: 'a', type: 'text', x: 0, y: 0, width: 300, height: 200, text: '> [!TIP]\n> Try ==this== not ~that~' }], edges: [] }));
  await ev(`void window.forgePad.openPaths([arguments[0]])`, cv);
  const card = await until(() => ev(`const b=document.querySelector('[data-id=a] .cv-body');return b&&b.querySelector('.alert-title')&&{title:b.querySelector('.alert-title').textContent,mark:b.querySelector('mark')?.textContent,s:b.querySelector('s')?.textContent}`), 'card');
  ok('canvas cards', card.title === 'Tip' && card.mark === 'this' && card.s === 'that', card);
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise((r) => drv.once('exit', r)); drv.kill(); await gone; }
process.exit(fails ? 1 : 0);
