// Files dropped from the file manager: pictures become links in a Markdown note's text; elsewhere they open.
import { test, until, wait } from './app.mjs';

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>\n';
await test({ files: { 'note.md': 'x\n', 'two.md': 'y\n', 'code.js': '1\n', 'pic.svg': svg, 'pic2.svg': svg, 'pic3.svg': svg, 'pic4.svg': svg, 'other.txt': 'z\n' }, settings: { minimap: true, side: true } }, async (t) => {
  const { ev, ok, same, open, run, text, vault } = t;
  const at = (sel) => ev(`const r=document.querySelector(arguments[0]).getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+Math.min(r.height/2,60)}`, sel);
  const drop = async (sel, ...names) => { await ev(`void window.__TAURI_INTERNALS__.invoke('plugin:event|emit',{event:'tauri://drag-drop',payload:{paths:arguments[0],position:arguments[1]}})`, names.map((n) => `${vault}/${n}`), await at(sel)); await wait(300); };
  const active = () => ev(`return document.querySelector('.tab.active .nm').textContent`);
  const fresh = async () => { await open('note.md'); await ev(`const v=window.forgePad.view;v.dispatch({changes:{from:0,to:v.state.doc.length,insert:'x\\n'}})`); };
  await fresh(); await drop('#pane-a .cm-content', 'pic.svg'); ok('a picture dropped on the text is linked', (await text()).includes('![](pic.svg)'), await text()); same('and the note stays in front', await active(), 'note.md');
  await fresh(); await drop('#tabs', 'pic.svg'); same('on the tab bar it opens', await active(), 'pic.svg');
  await open('note.md'); same('with no link in the note', await text(), 'x\n');
  await drop('#toolbar', 'pic2.svg'); same('on the toolbar too', await active(), 'pic2.svg');
  await open('note.md'); await drop('#side-outline', 'pic3.svg'); same('and on the outline', await active(), 'pic3.svg');
  await open('note.md'); await drop('#pane-a .cm-content', 'other.txt'); same('other files open wherever they’re dropped', await active(), 'other.txt');
  await open('code.js'); await drop('#pane-a .cm-content', 'pic4.svg'); same('a picture on a code file opens', await active(), 'pic4.svg');
  await open('two.md'); await run('view.split'); await until(() => ev(`return !!document.querySelector('#pane-b .cm-content')`), 'split'); await ev(`document.querySelector('#pane-a .cm-content').focus()`); await open('code.js'); await wait(100);
  await drop('#pane-b .cm-content', 'pic.svg'); same('in split view it goes into the side it’s dropped on', await active(), 'code.js');
  await ev(`document.querySelector('#pane-b .cm-content').focus()`); ok('there, not the other', (await text()).includes('![](pic.svg)'), await text());
});
