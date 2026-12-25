// How long the window stops responding in a large vault: NOTES=3000 (default) notes that all link to one.
//   NOTES=1000 node tests/perf/large-vault.mjs
// For each action, the longest pauses in ms ([] is none over 16 ms). They should hardly grow with NOTES.
import { start, wait } from '../app/app.mjs';

const N = +(process.env.NOTES || 3000), files = {};
const text = 'Some **bold** text with [[Note 5]] and #tag3 and `code`, plus ordinary words to fill the line up a bit more.\n\n'.repeat(25);
for (let i = 0; i < N; i++) files[`Folder ${i % 60}/Note ${i}.md`] = `# Note ${i}\n\n` + text;
files['Many links.md'] = '# Links\n\n' + Array.from({ length: 1500 }, (_, i) => `## Part ${i}\n\nSee [[Note ${i}]] and **more**.\n\n`).join('');
files['One long line.svg'] = `<svg>\n<image href="data:image/png;base64,${'iVBORw0KGgoAAAANSUhEUgAA'.repeat(150000)}"/>\n</svg>\n`;
const t = await start({ settings: { sideTab: 'vault', wrap: true }, files });
/** Runs a script in the page and lists the longest times nothing else could run. */
const pauses = async (what, script, ms = 3500) => {
  const list = await t.call('POST', t.at('/execute/async'), { args: [], script: `const done=arguments[0];(async()=>{
    let last=performance.now(),on=true;const out=[];
    const tick=()=>{const n=performance.now();if(n-last>16)out.push(Math.round(n-last));last=n;if(on)setTimeout(tick,1)};tick();
    await new Promise((r)=>setTimeout(r,150));out.length=0;
    ${script};
    await new Promise((r)=>setTimeout(r,${ms}));on=false;done(out.sort((a,b)=>b-a).slice(0,4))})()` });
  console.log(what.padEnd(42), JSON.stringify(list));
};
const open = (name) => `window.forgePad.openPaths([window.forgePad.settings.vault+${JSON.stringify('/' + name)}])`;
try {
  await wait(4000);
  console.log(`${N} notes; longest pauses in ms`);
  await pauses('unfold a folder', `document.querySelector('#vault-list .ol.dir').click()`);
  await pauses('refresh the vault', `window.forgePad.run('vault.refresh')`);
  await pauses('open a note that every note links to', open('Folder 5/Note 5.md'));
  await pauses('type in it', `window.forgePad.view.dispatch({changes:{from:9,insert:'x'},userEvent:'input.type'})`);
  await pauses('open a note with 1,500 links', open('Many links.md'));
  await pauses('open a file with a 3.6 MB line', open('One long line.svg'));
} catch (e) { console.log('FAIL', e.message); }
await t.end();
