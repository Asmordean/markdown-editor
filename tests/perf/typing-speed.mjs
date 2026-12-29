// How long a key takes in a long note: FORGEPAD_PARTS=1500 (default) makes about 27,000 lines.
//   node tests/perf/typing-speed.mjs            Source and Rendered mode, minimap on
//   MINIMAP=0 MODES=rendered node tests/perf/typing-speed.mjs
// keyMs is a key with the screen redrawn (16-17 ms is one frame at 60 Hz); syncMs is the editor's own work.
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { bin, dir as S, port } from '../app/env.mjs';
const home = mkdtempSync(S + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev';
for (const d of [vault, conf]) mkdirSync(d, { recursive: true });
writeFileSync(conf + '/settings.json', JSON.stringify({ vault, floatWindows: false, checkUpdates: false, historyEnabled: false, remoteImages: 'deny', templatesSetup: { [vault]: true }, minimapWarn: false, minimap: process.env.MINIMAP !== '0' }));
const part = (i) => `## Section ${i}\n\nSome **bold** and *italic* text with a [link](https://example.org/${i}) and \`code\`, plus [[Note ${i}]] and #tag${i % 7}.\n\n- item one\n- item two\n  - nested\n\n| A | B |\n| --- | --- |\n| ${i} | x<br>y |\n\n\`\`\`js\nlet a${i} = ${i};\n\`\`\`\n\n> quote ${i}\n\n`;
const T0 = '# Big\n\n' + Array.from({ length: +(process.env.FORGEPAD_PARTS || 1500) }, (_, i) => part(i)).join('');
writeFileSync(vault + '/big.md', T0);
const drv = spawn('WebKitWebDriver', ['--port=' + port], { env: { ...process.env, TAURI_WEBVIEW_AUTOMATION: 'true', XDG_CONFIG_HOME: home + '/config', XDG_DATA_HOME: home + '/data', XDG_CACHE_HOME: home + '/cache' }, stdio: 'ignore' });
const until = async (f, what, ms = 20000) => { const end = Date.now() + ms; let last; for (;;) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } if (Date.now() > end) throw Error('timeout: ' + what + ' ' + (last?.message ?? '')); await new Promise((r) => setTimeout(r, 50)); } };
const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body), signal: AbortSignal.timeout(60000) }); const j = await r.json(); if (!r.ok) throw Error(JSON.stringify(j.value).slice(0, 400)); return j.value; };
let sid;
try {
  await until(() => call('GET', '/status'), 'driver');
  sid = (await call('POST', '/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: bin, args: [] } } } })).sessionId;
  const ev = (script, ...args) => call('POST', `/session/${sid}/execute/sync`, { script, args });
  await until(() => ev(`return !!window.forgePad && !!document.querySelector('.tab')`), 'app ready');
  await ev(`void window.forgePad.openPaths([arguments[0]])`, vault + '/big.md');
  await until(async () => (await ev(`return window.forgePad.view.state.doc.length`)) === T0.length, 'loaded');
  const modes = (process.env.MODES || 'source,rendered').split(',');
  for (const mode of modes) {
    await ev(`void window.forgePad.run('view.${mode}')`);
    await new Promise((r) => setTimeout(r, 1500));
    console.log(mode.padEnd(9), JSON.stringify(await call('POST', `/session/${sid}/execute/async`, { script: `const done=arguments[0];(async()=>{
      const v=window.forgePad.view, frame=()=>new Promise(r=>requestAnimationFrame(()=>r()));
      const out={};
      for (const at of [0.5, 0.95]) {
        const p=v.state.doc.line(Math.floor(v.state.doc.lines*at)).to;
        v.dispatch({selection:{anchor:p},scrollIntoView:true}); await frame(); await frame(); await new Promise(r=>setTimeout(r,300));
        const sync=[], tot=[], move=[];
        for (let k=0;k<30;k++){ const t=performance.now(); v.dispatch({changes:{from:v.state.selection.main.head,insert:'x'},selection:{anchor:v.state.selection.main.head+1},userEvent:'input.type'}); const t1=performance.now(); await frame(); sync.push(t1-t); tot.push(performance.now()-t); }
        for (let k=0;k<30;k++){ const t=performance.now(); const h=v.state.selection.main.head; v.dispatch({selection:{anchor:Math.max(0,h-1)},userEvent:'select'}); await frame(); move.push(performance.now()-t); }
        const med=(a)=>{a=[...a].sort((x,y)=>x-y);return +a[Math.floor(a.length/2)].toFixed(1)};
        out['at'+at]={syncMs:med(sync), keyMs:med(tot), moveMs:med(move)};
        v.dispatch({changes:{from:p,to:p+30,insert:''}}); await frame();
      }
      done({lines:v.state.doc.lines, ...out});
    })()`, args: [] })));
  }
} catch (e) { console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise((r) => drv.once('exit', r)); drv.kill(); await gone; }
