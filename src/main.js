// Field Notes: app controller. Tabs, files, hot exit session, menus, toolbar,
// outline, vault and status bar.
import { EditorView } from '@codemirror/view';
import { EditorSelection } from '@codemirror/state';
import { undo, redo, selectAll } from '@codemirror/commands';
import { openSearchPanel, closeSearchPanel, searchPanelOpen, gotoLine } from '@codemirror/search';
import { highlightWhitespace } from '@codemirror/view';
import { getCurrentWebview } from '@tauri-apps/api/webview';

import * as P from './platform.js';
import * as L from './languages.js';
import { createState, languageConf, wrapConf, whitespaceConf, modeConf, modeExtensions } from './editor.js';
import { docDir } from './livepreview.js';
import { buildOutline } from './outline.js';
import { themes, applyTheme } from './themes.js';
import { printDocument, standaloneHtml } from './print.js';

const $ = (id) => document.getElementById(id);
const appEl = $('app');

// ---------------------------------------------------------------- state

const settings = {
  theme: 'dark', wrap: false, whitespace: false, side: true, sideTab: 'outline',
  zoom: 100, vault: null, defaultMode: 'source', vaultOpen: {}
};
const tabs = [];
let active = -1;
let untitledCounter = 0;
let nextId = 1;
let restoring = true;

const host = $('editor-host');
const view = new EditorView({ parent: host });

const cur = () => tabs[active];

// ---------------------------------------------------------------- tabs

function untitledName() { return 'new ' + ++untitledCounter; }

async function makeTab({ path = null, name, text = '', lang, dirty = false, mode, eol, selection, langLocked = false }) {
  const tab = {
    id: nextId++, path, name: name || (path ? P.baseName(path) : untitledName()),
    dirty, eol: eol || (text.includes('\r\n') ? 'CRLF' : 'LF'), langLocked
  };
  tab.lang = lang || L.detect(path ? tab.name : null);
  tab.mode = L.isMarkdown(tab.lang) ? (mode || settings.defaultMode) : 'source';
  const langExt = await safeLoad(tab.lang);
  tab.state = createState({
    doc: text.replace(/\r\n?/g, '\n'),
    lang: [langExt, docDir.of(path ? P.dirName(path) : '')],
    wrap: settings.wrap,
    whitespace: settings.whitespace,
    mode: tab.mode,
    onUpdate: (u) => onEditorUpdate(tab, u),
    extraKeys: formatKeys
  });
  if (selection) {
    const len = tab.state.doc.length;
    try {
      tab.state = tab.state.update({ selection: EditorSelection.cursor(Math.min(selection, len)) }).state;
    } catch { /* ignore bad selection */ }
  }
  return tab;
}

async function safeLoad(id) {
  try { return await L.load(id); } catch (e) { console.warn('language load failed', id, e); return []; }
}

function activate(i, { focus = true } = {}) {
  if (i < 0 || i >= tabs.length) return;
  if (active >= 0 && tabs[active] && active !== i) tabs[active].state = view.state;
  active = i;
  const tab = tabs[i];
  view.setState(tab.state);
  // Settings may have changed while this tab was in the background.
  view.dispatch({
    effects: [
      wrapConf.reconfigure(settings.wrap ? EditorView.lineWrapping : []),
      whitespaceConf.reconfigure(settings.whitespace ? highlightWhitespace() : [])
    ]
  });
  if (tab.scrollTop != null) requestAnimationFrame(() => { view.scrollDOM.scrollTop = tab.scrollTop; });
  renderTabs();
  refreshChrome();
  refreshOutline();
  if (focus) view.focus();
  scheduleSession();
}

function rememberScroll() { const t = cur(); if (t) t.scrollTop = view.scrollDOM.scrollTop; }
view.scrollDOM.addEventListener('scroll', () => { rememberScroll(); scheduleSession(2000); }, { passive: true });

function onEditorUpdate(tab, u) {
  if (tabs[active] !== tab) return;
  if (u.docChanged) {
    if (!tab.dirty) { tab.dirty = true; renderTabs(); refreshTitle(); }
    scheduleOutline();
    scheduleSession();
    updateStatus();
  } else if (u.selectionSet) {
    updateStatus();
    markActiveOutline();
    scheduleSession(2000);
  }
}

async function newTab(opts = {}) {
  const tab = await makeTab({ lang: 'md', ...opts });
  tabs.splice(active + 1, 0, tab);
  activate(active + 1);
  return tab;
}

function isPristine(tab) { return tab && !tab.path && !tab.dirty && tab.state.doc.length === 0; }

async function openPaths(paths) {
  for (const path of paths) {
    const existing = tabs.findIndex((t) => t.path && samePath(t.path, path));
    if (existing >= 0) { activate(existing); continue; }
    let text;
    try { text = await P.readText(path); } catch (e) { await P.showError('Could not open ' + path + '\n\n' + e); continue; }
    const tab = await makeTab({ path, text });
    if (active >= 0 && isPristine(cur())) { tabs[active] = tab; activate(active); }
    else { tabs.splice(active + 1, 0, tab); activate(active + 1); }
  }
}

const samePath = (a, b) => (/^[a-zA-Z]:/.test(a) ? a.toLowerCase() === b.toLowerCase() : a === b);

async function cmdOpen() {
  openPaths(await P.pickFiles());
}

function docText(tab) {
  const s = tab === cur() ? view.state : tab.state;
  const text = s.doc.toString();
  return tab.eol === 'CRLF' ? text.replace(/\n/g, '\r\n') : text;
}

async function save(tab = cur(), { as = false } = {}) {
  if (!tab) return false;
  let path = tab.path;
  if (!path || as) {
    const suggested = tab.path || (tab.name.replace(/^new (\d+)$/, 'new $1') + (L.isMarkdown(tab.lang) && !/\.\w+$/.test(tab.name) ? '.md' : ''));
    path = await P.pickSavePath(suggested);
    if (!path) return false;
  }
  try {
    await P.writeText(path, docText(tab));
  } catch (e) { await P.showError('Could not save.\n\n' + e); return false; }
  const renamed = path !== tab.path;
  tab.path = path;
  tab.name = P.baseName(path);
  tab.dirty = false;
  if (renamed && !tab.langLocked) await setLanguage(tab, L.detect(tab.name), false);
  if (renamed) reconfigureDocDir(tab);
  renderTabs();
  refreshChrome();
  scheduleSession(0);
  return true;
}

async function saveAll() {
  for (const t of tabs) if (t.dirty && t.path) await save(t);
}

async function closeTab(i = active) {
  const tab = tabs[i];
  if (!tab) return;
  if (tab.dirty && !(tab.path == null && (tab === cur() ? view.state : tab.state).doc.length === 0)) {
    if (i !== active) activate(i);
    const choice = await P.askSaveChanges(tab.name);
    if (choice === 'cancel') return;
    if (choice === 'save' && !(await save(tab))) return;
  }
  if (tabs[active]) tabs[active].state = view.state;
  tabs.splice(i, 1);
  if (!tabs.length) { active = -1; await newTab(); return; }
  if (active >= tabs.length || i < active) active = Math.max(0, active - (i < active ? 1 : 0));
  if (active >= tabs.length) active = tabs.length - 1;
  const target = active;
  active = -1; // the closed tab's state must not be written back
  activate(target);
}

async function closeOthers(keep = active) {
  for (let i = tabs.length - 1; i >= 0; i--) if (i !== keep && tabs[i]) {
    const before = tabs.length;
    await closeTab(i);
    if (tabs.length === before) return; // cancelled
    if (i < keep) keep--;
  }
}

function cycleTab(d) {
  if (tabs.length < 2) return;
  activate((active + d + tabs.length) % tabs.length);
}

// ---------------------------------------------------------------- language and mode

async function setLanguage(tab, id, lock = true) {
  tab.lang = id;
  if (lock) tab.langLocked = true;
  const ext = await safeLoad(id);
  const spec = { effects: [languageConf.reconfigure([ext, docDir.of(tab.path ? P.dirName(tab.path) : '')])] };
  if (!L.isMarkdown(id) && tab.mode === 'rendered') { tab.mode = 'source'; spec.effects.push(modeConf.reconfigure(modeExtensions('source'))); }
  if (tab === cur()) view.dispatch(spec); else tab.state = tab.state.update(spec).state;
  if (tab === cur()) { refreshChrome(); refreshOutline(); }
  scheduleSession();
}

function reconfigureDocDir(tab) {
  if (tab !== cur()) return;
  setLanguage(tab, tab.lang, tab.langLocked);
}

function setMode(mode) {
  const tab = cur();
  if (!tab || !L.isMarkdown(tab.lang) || tab.mode === mode) return;
  tab.mode = mode;
  view.dispatch({ effects: modeConf.reconfigure(modeExtensions(mode)), scrollIntoView: true });
  view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: 'center' }) });
  refreshChrome();
  view.focus();
  scheduleSession();
}

// ---------------------------------------------------------------- formatting (Markdown)

function wrapSelection(mark) {
  const tab = cur();
  if (!tab || !L.isMarkdown(tab.lang)) return false;
  view.dispatch(view.state.changeByRange((r) => {
    const doc = view.state.doc;
    const before = doc.sliceString(r.from - mark.length, r.from);
    const after = doc.sliceString(r.to, r.to + mark.length);
    if (before === mark && after === mark) {
      return {
        changes: [{ from: r.from - mark.length, to: r.from }, { from: r.to, to: r.to + mark.length }],
        range: EditorSelection.range(r.from - mark.length, r.to - mark.length)
      };
    }
    return {
      changes: [{ from: r.from, insert: mark }, { from: r.to, insert: mark }],
      range: EditorSelection.range(r.from + mark.length, r.to + mark.length)
    };
  }));
  view.focus();
  return true;
}

function linePrefix(fn) {
  const tab = cur();
  if (!tab || !L.isMarkdown(tab.lang)) return false;
  const st = view.state;
  const changes = [];
  const seen = new Set();
  for (const r of st.selection.ranges) {
    for (let n = st.doc.lineAt(r.from).number; n <= st.doc.lineAt(r.to).number; n++) {
      if (seen.has(n)) continue;
      seen.add(n);
      const line = st.doc.line(n);
      const next = fn(line.text);
      if (next !== line.text) changes.push({ from: line.from, to: line.to, insert: next });
    }
  }
  view.dispatch({ changes });
  view.focus();
  return true;
}

const cycleHeading = () => linePrefix((t) => {
  const m = /^(#{1,6})\s+/.exec(t);
  if (!m) return '# ' + t;
  if (m[1].length >= 6) return t.slice(m[0].length);
  return '#' + t;
});
const toggleList = () => linePrefix((t) => (/^\s*[-*+]\s+/.test(t) ? t.replace(/^(\s*)[-*+]\s+/, '$1') : t.replace(/^(\s*)/, '$1- ')));
const insertLink = () => {
  const tab = cur();
  if (!tab || !L.isMarkdown(tab.lang)) return false;
  const r = view.state.selection.main;
  const text = view.state.sliceDoc(r.from, r.to) || 'link text';
  const insert = `[${text}](url)`;
  const urlFrom = r.from + text.length + 3;
  view.dispatch({ changes: { from: r.from, to: r.to, insert }, selection: EditorSelection.range(urlFrom, urlFrom + 3) });
  view.focus();
  return true;
};

const formatKeys = [
  { key: 'Mod-b', run: () => wrapSelection('**') },
  { key: 'Mod-i', run: () => wrapSelection('*') },
  { key: 'Mod-`', run: () => wrapSelection('`') },
  { key: 'Mod-k', run: insertLink },
  { key: 'Mod-Shift-h', run: cycleHeading }
];

// ---------------------------------------------------------------- settings

function applySettings() {
  applyTheme(settings.theme);
  document.documentElement.style.setProperty('--ed-size', (14 * settings.zoom / 100).toFixed(2) + 'px');
  appEl.classList.toggle('no-side', !settings.side);
  view.requestMeasure();
  refreshChrome();
}

function setSetting(k, v) {
  settings[k] = v;
  if (k === 'wrap') view.dispatch({ effects: wrapConf.reconfigure(v ? EditorView.lineWrapping : []) });
  if (k === 'whitespace') view.dispatch({ effects: whitespaceConf.reconfigure(v ? highlightWhitespace() : []) });
  applySettings();
  if (k === 'side' || k === 'sideTab') refreshSide();
  scheduleSession();
}

function zoom(d) { setSetting('zoom', d === 0 ? 100 : Math.min(300, Math.max(50, settings.zoom + d))); }

// ---------------------------------------------------------------- clipboard

async function clip(kind) {
  view.focus();
  const r = view.state.selection.main;
  if (kind === 'paste') {
    try {
      const text = await navigator.clipboard.readText();
      view.dispatch(view.state.replaceSelection(text));
    } catch { document.execCommand('paste'); }
    return;
  }
  const text = view.state.sliceDoc(r.from, r.to);
  if (!text) return;
  try { await navigator.clipboard.writeText(text); } catch { document.execCommand(kind); return; }
  if (kind === 'cut') view.dispatch({ changes: { from: r.from, to: r.to } });
}

// ---------------------------------------------------------------- print and export

function cleanTitle(tab) { return tab.name.replace(/\.[^.]+$/, ''); }

async function cmdPrint() {
  const tab = cur();
  if (!tab) return;
  await printDocument(view.state.doc.toString(), tab.lang, cleanTitle(tab));
}

async function cmdExportHtml() {
  const tab = cur();
  if (!tab) return;
  const base = tab.path ? tab.path.replace(/\.[^.\\/]+$/, '') : cleanTitle(tab);
  const path = await P.pickSavePath(base + '.html', [{ name: 'HTML', extensions: ['html', 'htm'] }]);
  if (!path) return;
  try { await P.writeText(path, standaloneHtml(view.state.doc.toString(), tab.lang, cleanTitle(tab))); }
  catch (e) { P.showError('Could not export.\n\n' + e); }
}

// ---------------------------------------------------------------- commands

const commands = {
  'file.new': () => newTab(),
  'file.open': cmdOpen,
  'file.save': () => save(),
  'file.saveAs': () => save(cur(), { as: true }),
  'file.saveAll': saveAll,
  'file.close': () => closeTab(),
  'file.closeOthers': () => closeOthers(),
  'file.print': cmdPrint,
  'file.exportPdf': cmdPrint,
  'file.exportHtml': cmdExportHtml,
  'file.exit': () => window.close(),
  'edit.undo': () => { undo(view); view.focus(); },
  'edit.redo': () => { redo(view); view.focus(); },
  'edit.cut': () => clip('cut'),
  'edit.copy': () => clip('copy'),
  'edit.paste': () => clip('paste'),
  'edit.selectAll': () => { selectAll(view); view.focus(); },
  'search.find': () => { openSearchPanel(view); },
  'search.replace': () => { openSearchPanel(view); setTimeout(() => view.dom.querySelector('.cm-search input[name=replace]')?.focus(), 0); },
  'search.gotoLine': () => gotoLine(view),
  'view.zoomIn': () => zoom(10),
  'view.zoomOut': () => zoom(-10),
  'view.zoomReset': () => zoom(0),
  'view.wrap': () => setSetting('wrap', !settings.wrap),
  'view.whitespace': () => setSetting('whitespace', !settings.whitespace),
  'view.source': () => setMode('source'),
  'view.rendered': () => setMode('rendered'),
  'view.toggleMode': () => setMode(cur()?.mode === 'rendered' ? 'source' : 'rendered'),
  'view.sidebar': () => setSetting('side', !settings.side),
  'view.theme': () => setSetting('theme', settings.theme === 'light' ? 'dark' : 'light'),
  'view.nextTab': () => cycleTab(1),
  'view.prevTab': () => cycleTab(-1),
  'side.outline': () => { setSetting('side', true); setSetting('sideTab', 'outline'); },
  'side.vault': () => { setSetting('side', true); setSetting('sideTab', 'vault'); },
  'vault.choose': chooseVault,
  'vault.refresh': refreshVault,
  'fmt.bold': () => wrapSelection('**'),
  'fmt.italic': () => wrapSelection('*'),
  'fmt.strike': () => wrapSelection('~~'),
  'fmt.code': () => wrapSelection('`'),
  'fmt.heading': cycleHeading,
  'fmt.link': insertLink,
  'fmt.list': toggleList,
  'fmt.task': () => linePrefix((t) => (/^\s*- \[[ xX]\]\s/.test(t) ? t.replace(/^(\s*)- \[[ xX]\]\s/, '$1') : t.replace(/^(\s*)(?:[-*+]\s+)?/, '$1- [ ] '))),
  'fmt.quote': () => linePrefix((t) => (/^>\s?/.test(t) ? t.replace(/^>\s?/, '') : '> ' + t)),
  'lang.menu': () => showLanguageMenu($('st-lang')),
  'help.shortcuts': showShortcuts,
  'help.about': () => P.showError('Field Notes 0.1\nA light, fast Markdown and code editor.\nTauri 2 + CodeMirror 6.')
};

function run(name) {
  const fn = commands[name];
  if (fn) Promise.resolve(fn()).catch((e) => { console.error(e); P.showError(e?.message || e); });
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-cmd]');
  if (!b || b.closest('.popup')) return;
  run(b.dataset.cmd);
});

// Global shortcuts that work no matter what has focus.
const shortcuts = {
  'C-n': 'file.new', 'C-t': 'file.new', 'C-o': 'file.open', 'C-s': 'file.save', 'C-A-s': 'file.saveAs', 'C-S-s': 'file.saveAll',
  'C-w': 'file.close', 'C-F4': 'file.close', 'C-p': 'file.print', 'C-S-e': 'file.exportPdf',
  'C-Tab': 'view.nextTab', 'C-S-Tab': 'view.prevTab', 'C-PageDown': 'view.nextTab', 'C-PageUp': 'view.prevTab',
  'C-/': 'view.toggleMode', 'C-S-l': 'view.sidebar', 'C-=': 'view.zoomIn', 'C-+': 'view.zoomIn', 'C-S-+': 'view.zoomIn',
  'C--': 'view.zoomOut', 'C-0': 'view.zoomReset', 'A-z': 'view.wrap', 'C-h': 'search.replace', 'C-g': 'search.gotoLine'
};
window.addEventListener('keydown', (e) => {
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const id = (e.ctrlKey || e.metaKey ? 'C-' : '') + (e.altKey ? 'A-' : '') + (e.shiftKey ? 'S-' : '') + key;
  const name = shortcuts[id];
  if (name) { e.preventDefault(); e.stopPropagation(); closePopup(); run(name); return; }
  if (e.key === 'Escape') closePopup();
}, true);

// ---------------------------------------------------------------- menus

const menus = {
  File: [
    ['New', 'file.new', 'Ctrl+N'], ['Open…', 'file.open', 'Ctrl+O'], ['Save', 'file.save', 'Ctrl+S'],
    ['Save As…', 'file.saveAs', 'Ctrl+Alt+S'], ['Save All', 'file.saveAll', 'Ctrl+Shift+S'], '-',
    ['Export as PDF…', 'file.exportPdf', 'Ctrl+Shift+E'], ['Export as HTML…', 'file.exportHtml', ''], ['Print…', 'file.print', 'Ctrl+P'], '-',
    ['Close Tab', 'file.close', 'Ctrl+W'], ['Close Other Tabs', 'file.closeOthers', ''], '-', ['Exit', 'file.exit', 'Alt+F4']
  ],
  Edit: [
    ['Undo', 'edit.undo', 'Ctrl+Z'], ['Redo', 'edit.redo', 'Ctrl+Y'], '-',
    ['Cut', 'edit.cut', 'Ctrl+X'], ['Copy', 'edit.copy', 'Ctrl+C'], ['Paste', 'edit.paste', 'Ctrl+V'], '-',
    ['Select All', 'edit.selectAll', 'Ctrl+A']
  ],
  Search: [['Find…', 'search.find', 'Ctrl+F'], ['Replace…', 'search.replace', 'Ctrl+H'], ['Go to Line…', 'search.gotoLine', 'Ctrl+G']],
  View: () => [
    ['Source mode', 'view.source', 'Ctrl+/', cur()?.mode !== 'rendered'], ['Rendered mode', 'view.rendered', 'Ctrl+/', cur()?.mode === 'rendered', !L.isMarkdown(cur()?.lang)], '-',
    ['Side panel', 'view.sidebar', 'Ctrl+Shift+L', settings.side], ['Word wrap', 'view.wrap', 'Alt+Z', settings.wrap], ['Show whitespace', 'view.whitespace', '', settings.whitespace], '-',
    ['Zoom in', 'view.zoomIn', 'Ctrl+='], ['Zoom out', 'view.zoomOut', 'Ctrl+-'], ['Reset zoom', 'view.zoomReset', 'Ctrl+0'], '-',
    ['Next tab', 'view.nextTab', 'Ctrl+Tab'], ['Previous tab', 'view.prevTab', 'Ctrl+Shift+Tab']
  ],
  Format: () => {
    const off = !L.isMarkdown(cur()?.lang);
    return [['Bold', 'fmt.bold', 'Ctrl+B', false, off], ['Italic', 'fmt.italic', 'Ctrl+I', false, off], ['Strikethrough', 'fmt.strike', '', false, off],
      ['Inline code', 'fmt.code', 'Ctrl+`', false, off], ['Link', 'fmt.link', 'Ctrl+K', false, off], '-',
      ['Heading level', 'fmt.heading', 'Ctrl+Shift+H', false, off], ['Bulleted list', 'fmt.list', '', false, off], ['Task list', 'fmt.task', '', false, off], ['Quote', 'fmt.quote', '', false, off]];
  },
  Language: () => languageItems(),
  Settings: () => [
    ...Object.entries(themes).map(([id, t]) => ['Theme: ' + t.label, () => setSetting('theme', id), '', settings.theme === id]), '-',
    ['New Markdown tabs open in Source mode', () => setSetting('defaultMode', 'source'), '', settings.defaultMode === 'source'],
    ['New Markdown tabs open in Rendered mode', () => setSetting('defaultMode', 'rendered'), '', settings.defaultMode === 'rendered']
  ],
  Help: [['Keyboard shortcuts', 'help.shortcuts', ''], ['About Field Notes', 'help.about', '']]
};

function languageItems() {
  const t = cur();
  const core = ['md', 'txt', 'js', 'ts', 'php', 'sh'].map((id) => [L.displayName(id), () => t && setLanguage(t, id), '', t?.lang === id]);
  const extra = L.menuExtras.map((n) => [n, () => t && setLanguage(t, 'x:' + n), '', t?.lang === 'x:' + n]);
  return [...core, '-', ...extra];
}

const menusEl = $('menus');
for (const name of Object.keys(menus)) {
  const b = document.createElement('button');
  b.className = 'mb';
  b.textContent = name;
  b.dataset.menu = name;
  b.setAttribute('aria-haspopup', 'menu');
  b.addEventListener('mousedown', (e) => { e.preventDefault(); openMenu(name, b, true); });
  b.addEventListener('mouseenter', () => { if (openMenuName && openMenuName !== name) openMenu(name, b); });
  b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') { e.preventDefault(); openMenu(name, b); popup.querySelector('.mi')?.focus(); } });
  menusEl.appendChild(b);
}

const popup = $('popup');
let openMenuName = null;

function openMenu(name, anchor, toggle = false) {
  if (toggle && openMenuName === name) { closePopup(); return; }
  const items = typeof menus[name] === 'function' ? menus[name]() : menus[name];
  showPopup(items, anchor);
  openMenuName = name;
  menusEl.querySelectorAll('.mb').forEach((m) => m.classList.toggle('open', m.dataset.menu === name));
}

function showPopup(items, anchor, { above = false } = {}) {
  popup.innerHTML = '';
  popup.setAttribute('role', 'menu');
  for (const it of items) {
    if (it === '-') { popup.appendChild(Object.assign(document.createElement('div'), { className: 'msep' })); continue; }
    const [label, cmd, keys, checked, disabled] = it;
    const b = document.createElement('button');
    b.className = 'mi' + (checked ? ' checked' : '');
    b.setAttribute('role', checked != null ? 'menuitemcheckbox' : 'menuitem');
    if (checked) b.setAttribute('aria-checked', 'true');
    b.disabled = !!disabled;
    b.innerHTML = '<span></span><span class="k"></span>';
    b.firstChild.textContent = label;
    b.lastChild.textContent = keys || '';
    b.addEventListener('click', () => { closePopup(); typeof cmd === 'function' ? cmd() : run(cmd); });
    popup.appendChild(b);
  }
  popup.hidden = false;
  const r = anchor.getBoundingClientRect();
  const h = popup.offsetHeight, w = popup.offsetWidth;
  popup.style.left = Math.min(r.left, innerWidth - w - 8) + 'px';
  popup.style.top = (above || r.bottom + h > innerHeight - 8 ? Math.max(8, r.top - h - 4) : r.bottom + 4) + 'px';
}

function closePopup() {
  if (popup.hidden) return;
  popup.hidden = true;
  openMenuName = null;
  menusEl.querySelectorAll('.mb.open').forEach((m) => m.classList.remove('open'));
}
document.addEventListener('mousedown', (e) => { if (!popup.hidden && !e.target.closest('.popup') && !e.target.closest('.mb')) closePopup(); });
popup.addEventListener('keydown', (e) => {
  const items = [...popup.querySelectorAll('.mi:not(:disabled)')];
  const i = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length]?.focus(); }
  if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
});
window.addEventListener('blur', closePopup);
window.addEventListener('resize', closePopup);

function showLanguageMenu(anchor) { showPopup(languageItems(), anchor, { above: true }); }

function showShortcuts() {
  const rows = [
    ['Ctrl+N / Ctrl+O / Ctrl+S', 'New, open, save'], ['Ctrl+W', 'Close tab'], ['Ctrl+Tab', 'Next tab'],
    ['Ctrl+/', 'Toggle Source / Rendered'], ['Ctrl+Shift+L', 'Toggle side panel'], ['Ctrl+F / Ctrl+H', 'Find / Replace'],
    ['Ctrl+B / Ctrl+I / Ctrl+K', 'Bold, italic, link'], ['Ctrl+P', 'Print'], ['Ctrl+Shift+E', 'Export PDF'], ['Alt+Z', 'Word wrap']
  ];
  showPopup(rows.map(([k, d]) => [d, () => {}, k]), $('menus'));
}

// ---------------------------------------------------------------- rendering chrome

const tabsEl = $('tabs');
let dragFrom = -1;

function renderTabs() {
  tabsEl.innerHTML = '';
  tabs.forEach((t, i) => {
    const b = document.createElement('div');
    b.className = 'tab' + (i === active ? ' active' : '') + (t.dirty ? ' dirty' : '');
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', i === active ? 'true' : 'false');
    b.tabIndex = 0;
    b.title = t.path || t.name + (t.dirty ? ' (unsaved, kept between sessions)' : '');
    b.draggable = true;
    b.innerHTML = '<span class="dot"></span><span class="nm"></span><button class="x" aria-label="Close tab"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>';
    b.querySelector('.nm').textContent = t.name;
    b.addEventListener('mousedown', (e) => {
      if (e.button === 1) { e.preventDefault(); closeTab(i); return; }
      if (e.target.closest('.x')) return;
      if (e.button === 0) activate(i);
    });
    b.querySelector('.x').addEventListener('click', (e) => { e.stopPropagation(); closeTab(i); });
    b.addEventListener('keydown', (e) => { if (e.key === 'Enter') activate(i); });
    b.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showPopup([['Close', () => closeTab(i)], ['Close others', () => closeOthers(i)], '-',
        ['Copy file path', () => t.path && navigator.clipboard.writeText(t.path).catch(() => {}), '', null, !t.path]], b);
    });
    b.addEventListener('dragstart', (e) => { dragFrom = i; b.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/x-tab', String(i)); });
    b.addEventListener('dragend', () => { b.classList.remove('dragging'); dragFrom = -1; });
    b.addEventListener('dragover', (e) => { if (dragFrom >= 0) e.preventDefault(); });
    b.addEventListener('drop', (e) => {
      e.preventDefault();
      if (dragFrom < 0 || dragFrom === i) return;
      const curTab = tabs[active];
      tabs[active].state = view.state;
      const [moved] = tabs.splice(dragFrom, 1);
      tabs.splice(i, 0, moved);
      active = tabs.indexOf(curTab);
      renderTabs();
      scheduleSession();
    });
    tabsEl.appendChild(b);
  });
  tabsEl.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
tabsEl.addEventListener('dblclick', (e) => { if (e.target === tabsEl) newTab(); });

function refreshTitle() {
  const t = cur();
  if (!t) return;
  P.setTitle((t.dirty ? '● ' : '') + t.name + ' — Field Notes');
  $('title-hint').textContent = t.path || t.name + ' · not saved yet';
}

function refreshChrome() {
  const t = cur();
  if (!t) return;
  const isMd = L.isMarkdown(t.lang);
  $('md-tools').hidden = !isMd;
  $('seg-source').classList.toggle('on', t.mode !== 'rendered');
  $('seg-rendered').classList.toggle('on', t.mode === 'rendered');
  $('seg-rendered').disabled = !isMd;
  document.querySelector('[data-cmd="view.wrap"]').classList.toggle('on', settings.wrap);
  document.querySelector('[data-cmd="view.whitespace"]').classList.toggle('on', settings.whitespace);
  document.querySelector('[data-cmd="view.sidebar"]').classList.toggle('on', settings.side);
  $('st-lang').textContent = L.displayName(t.lang);
  $('st-mode').textContent = isMd ? (t.mode === 'rendered' ? 'Rendered · editing' : 'Source mode') : 'Source';
  $('st-eol').textContent = t.eol;
  $('st-zoom').textContent = settings.zoom + '%';
  refreshTitle();
  updateStatus();
}

function updateStatus() {
  const s = view.state;
  const head = s.selection.main.head;
  const line = s.doc.lineAt(head);
  const sel = s.selection.main.to - s.selection.main.from;
  $('st-pos').textContent = `Ln ${line.number}, Col ${head - line.from + 1}` + (sel ? ` (${sel} selected)` : '');
  $('st-lines').textContent = s.doc.lines + ' lines';
  const kept = tabs.filter((t) => t.dirty).length;
  $('st-session').textContent = kept ? `${kept} unsaved kept between sessions` : '';
}

// ---------------------------------------------------------------- outline

let outlineItems = [];
let outlineTimer;
function scheduleOutline() { clearTimeout(outlineTimer); outlineTimer = setTimeout(refreshOutline, 250); }

function refreshOutline() {
  const t = cur();
  if (!t) return;
  outlineItems = buildOutline(view.state, t.lang);
  const isMd = L.isMarkdown(t.lang);
  $('outline-label').textContent = isMd ? 'Outline' : 'Symbols';
  const list = $('outline-list');
  list.innerHTML = '';
  const minLvl = Math.min(...outlineItems.map((o) => o.level), 6);
  for (const o of outlineItems) {
    const b = document.createElement('button');
    b.className = 'ol lvl' + (o.level - minLvl + 1);
    b.style.paddingLeft = 8 + (o.level - minLvl) * 16 + 'px';
    b.textContent = o.text;
    b.title = o.text;
    b.addEventListener('click', () => {
      view.dispatch({ selection: { anchor: o.from }, effects: EditorView.scrollIntoView(o.from, { y: 'start', yMargin: 20 }) });
      view.focus();
    });
    list.appendChild(b);
  }
  const empty = $('outline-empty');
  empty.hidden = outlineItems.length > 0;
  empty.textContent = isMd ? 'No headings yet. Start a line with # to add one.'
    : t.lang === 'txt' ? 'Plain text has no headings. Save as .md to get an outline.' : 'No functions found.';
  markActiveOutline();
}

function markActiveOutline() {
  const head = view.state.selection.main.head;
  let idx = -1;
  for (let i = 0; i < outlineItems.length; i++) if (outlineItems[i].from <= head) idx = i; else break;
  const els = $('outline-list').children;
  for (let i = 0; i < els.length; i++) els[i].classList.toggle('active', i === idx);
}

// ---------------------------------------------------------------- side panel and vault

function refreshSide() {
  const vault = settings.sideTab === 'vault';
  $('side-outline').hidden = vault;
  $('side-vault').hidden = !vault;
  $('side-outline-btn').classList.toggle('on', !vault);
  $('side-vault-btn').classList.toggle('on', vault);
  if (vault) refreshVault();
}

async function chooseVault() {
  const dir = await P.pickFolder();
  if (!dir) return;
  settings.vault = dir;
  settings.sideTab = 'vault';
  refreshSide();
  scheduleSession();
}

async function refreshVault() {
  const list = $('vault-list');
  const empty = $('vault-empty');
  list.innerHTML = '';
  if (!settings.vault) { empty.hidden = false; $('vault-label').textContent = 'Vault'; return; }
  empty.hidden = true;
  $('vault-label').textContent = 'Vault · ' + P.baseName(settings.vault);
  $('vault-label').title = settings.vault + ' (right-click to change)';
  let entries = [];
  try { entries = await P.listNotes(settings.vault); } catch (e) { console.warn(e); }
  const walk = (items, depth) => {
    for (const it of items) {
      const b = document.createElement('button');
      b.className = 'ol' + (it.dir ? ' dir' : '');
      b.style.paddingLeft = 8 + depth * 16 + 'px';
      const open = !!settings.vaultOpen[it.path];
      b.textContent = it.dir ? (open ? '▾ ' : '▸ ') + it.name : it.name.replace(/\.(md|markdown)$/i, '');
      b.title = it.path;
      b.addEventListener('click', () => {
        if (it.dir) { settings.vaultOpen[it.path] = !open; refreshVault(); scheduleSession(); }
        else openPaths([it.path]);
      });
      list.appendChild(b);
      if (it.dir && open) walk(it.children, depth + 1);
    }
  };
  walk(entries, 0);
  if (!entries.length) list.appendChild(Object.assign(document.createElement('div'), { className: 'side-empty', textContent: 'No .md or .txt files here yet.' }));
}
$('vault-label').addEventListener('contextmenu', (e) => {
  e.preventDefault();
  showPopup([['Change vault folder…', chooseVault], ['Refresh', refreshVault], ['New note in vault', newVaultNote, '', null, !settings.vault]], e.currentTarget);
});

async function newVaultNote() {
  if (!settings.vault) return;
  const path = await P.pickSavePath(settings.vault + P.sep + 'Untitled.md');
  if (!path) return;
  await P.writeText(path, '');
  await openPaths([path]);
  refreshVault();
}

// ---------------------------------------------------------------- hot exit session

let sessionTimer;
function scheduleSession(delay = 800) {
  if (restoring) return;
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(saveSessionNow, delay);
}

function snapshot() {
  if (active >= 0 && tabs[active]) { tabs[active].state = view.state; rememberScroll(); }
  return JSON.stringify({
    v: 1,
    active,
    untitledCounter,
    settings,
    tabs: tabs.map((t) => ({
      path: t.path, name: t.name, lang: t.lang, langLocked: t.langLocked, mode: t.mode, dirty: t.dirty, eol: t.eol,
      selection: t.state.selection.main.head, scrollTop: t.scrollTop || 0,
      // Unsaved and untitled tabs carry their text; saved files are re-read from disk.
      text: t.dirty || !t.path ? t.state.doc.toString() : undefined
    }))
  });
}

async function saveSessionNow() {
  clearTimeout(sessionTimer);
  try { await P.saveSession(snapshot()); } catch (e) { console.warn('session save failed', e); }
}

async function restoreSession() {
  let data = null;
  try { const raw = await P.loadSession(); if (raw) data = JSON.parse(raw); } catch (e) { console.warn('bad session', e); }
  if (data?.settings) Object.assign(settings, data.settings);
  applySettings();
  if (data?.tabs?.length) {
    untitledCounter = data.untitledCounter || 0;
    for (const s of data.tabs) {
      let text = s.text;
      if (text == null && s.path) {
        try { text = await P.readText(s.path); } catch { continue; } // file was moved or deleted
      }
      const tab = await makeTab({ ...s, text: text ?? '' });
      tab.scrollTop = s.scrollTop;
      tabs.push(tab);
    }
  }
  const files = await P.startupFiles();
  if (!tabs.length && !files.length) tabs.push(await makeTab({ lang: 'md' }));
  if (tabs.length) activate(Math.min(Math.max(0, data?.active ?? 0), tabs.length - 1));
  if (files.length) await openPaths(files);
  refreshSide();
  restoring = false;
}

P.onCloseRequested(saveSessionNow);
setInterval(() => { if (!restoring) saveSessionNow(); }, 30000);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveSessionNow(); });

// Files dropped onto the window.
if (P.isTauri) {
  getCurrentWebview().onDragDropEvent((e) => {
    if (e.payload.type === 'drop' && e.payload.paths?.length) openPaths(e.payload.paths);
  }).catch(() => {});
}

restoreSession();

// Handy for debugging from devtools.
window.fieldNotes = { view, tabs, settings };
