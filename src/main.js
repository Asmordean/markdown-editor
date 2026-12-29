// ForgePad: app controller. Tabs, files, hot exit (into the vault), recovery,
// version history, menus, toolbar, outline, vault and status bar.
import { EditorView } from '@codemirror/view';
import { EditorSelection, Prec, Text } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { hasPartialLinks, htmlToMarkdown, inCodeAt, isBlockMarkdown } from './paste.js';
import { undo, redo, selectAll, copyLineDown, deleteLine, moveLineUp, moveLineDown } from '@codemirror/commands';
import { Annotation } from '@codemirror/state';
import { gotoLine, selectNextOccurrence, selectSelectionMatches } from '@codemirror/search';
import { highlightWhitespace } from '@codemirror/view';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getOriginalDoc, unifiedMergeView } from '@codemirror/merge';
import { diffGutters } from './diffgutter.js';
import { sideBySide } from './sidebyside.js';
import * as SEC from './secure.js';
import { CanvasView, EMPTY_CANVAS, canvasOutline } from './canvas.js';

import * as P from './platform.js';
import { initTips } from './tips.js';
import { initFloats } from './float.js';
import * as L from './languages.js';
import { createState, languageConf, wrapConf, whitespaceConf, modeConf, modeExtensions, spellConf, diffConf, minimapConf, minimap, writingConf, readOnlyConf, readOnlyExt, allowEdit, packState } from './editor.js';
import { writingModes } from './focus.js';
import { hideLines, isHiding, showLines, shownText } from './hidelines.js';
import { tableKeys, tableCommands, inTable } from './table.js';
import { dictionaryFor, replaceWord, setSpelling, spellcheck, suggestions, wordAt } from './spell.js';
import { autoCloseChanged, setAutoClose } from './brackets.js';
import { icon } from './icons.js';
import { beautify, canBeautify, changesBetween, mistakeIn } from './beautify.js';
import { clearMistake, goToMistake, mistakesIn, setMistakes, showMistake } from './mistake.js';
import { yamlJob } from './yamlcheck.js';
import { DEFAULT_TOOLBAR, configureToolbar, drawToolbar, showToolbarFor } from './toolbar.js';
import * as S from './storage.js';
import * as O from './origins.js';
import * as VC from './vaultcolours.js';
import { findUpdate } from './updater.js';
import { initBackup, backupNow, noteSaved, openBackupSettings, backupOnExit, browseServer, backupSettingsHtml, backupSettingsChanged, wireBackupSettings } from './backup.js';
import { chooseVaultFirstRun, openPreferences, modal } from './prefs.js';
import { blockColumn, blockText, blockWidth, copyBlock, deleteBlock, pasteBlock, openColumnEditor, isBlockMode, setBlockMode, onBlockModeChange, isOverwrite, setOverwrite, onOverwriteChange } from './column.js';
import { lineTools, lineMenu, caseMenu } from './lines.js';
import { initFindInFiles, focusFindInFiles } from './findfiles.js';
import { initSearch } from './search.js';
import { initSearchWindow, openSearch, followSearch, leaveFilter } from './searchwindow.js';
import { visibleText } from './filter.js';
import { openPalette } from './palette.js';
import { docDir, docPath, loadPicture, picturesChanged, setPictureRule, setStayRendered } from './livepreview.js';
import { wikiExtension } from './wiki.js';
import { editLink, formatSelection, pasteLink } from './formatbar.js';
import { cellView } from './tableedit.js';
import { codeBlock, looksLikeCsv, putBlock, readCsv, rowsToCsv, rowsToTable, tableHere, tablePlace, textHere } from './csv.js';
import { jsonLists, jsonPathAt, jsonToRows, minifyJson, parseJson, rowsToJson, sortJsonKeys } from './json.js';
import { reorder, rowsOfCsv, rowsOfTable } from './sortrows.js';
import { openSortWindow } from './sortwindow.js';
import { notes, noteName } from './notes.js';
import * as NU from './notesui.js';
import * as LK from './links.js';
import * as MAC from './macro.js';
import * as W from './windows.js';
import { sameText, withEndOf, ignoreEnd } from './sametext.js';
import { goToNextChunk, goToPreviousChunk } from '@codemirror/merge';
import { buildOutline, isJson } from './outline.js';
import * as T from './themes.js';
import { openThemeWindow } from './themepicker.js';
import { printDocument, standaloneHtml, setPrintOptions } from './print.js';

const $ = (id) => document.getElementById(id);
const appEl = $('app');

// ---------------------------------------------------------------- state

// Saved to settings.json in the app config folder.
const settings = {
  theme: 'dark', wrap: false, whitespace: false, minimap: true, side: true, sideTab: 'outline',
  zoom: 100, vault: null, defaultMode: 'rendered', vaultOpen: {},
  rdWidth: 780, rdFill: false, rdSize: 15.5,
  uiFont: '', editorFont: '', proseFont: '', uiSize: 9.75, lineGap: 6, sideGap: 2.25, recentLimit: 10, restoreWindows: true,
  newFileType: 'md', newFileExt: '',
  printPaper: 'letter', printMargin: 'normal', printSize: 11,
  spell: true, spellLang: '', dictionary: [], remoteImages: 'ask', pictureChoices: {}, checkUpdates: true, historyEnabled: false, historyKeep: 5,
  autoClose: true, splitRendered: 'right', toolbar: null,
  floatWindows: true, floatPlaces: {}, diffSideBySide: true, focusMode: false, typewriterMode: false, highlightOnNavigate: true, stayRendered: true, emojiMenu: false, pasteMarkdown: true,
  templatesFolder: 'Templates', dailyFolder: 'Journal', dailyFormat: 'YYYY-MM-DD', dailyTemplate: 'Daily note', macros: [], searchExtended: false,
  recent: []
};
let configDir = '';
const tabs = []; // every open file, in the order of the tab bars
let nextId = 1;
let restoring = true;

// Split view: two panes side by side, each with its own tabs. The second one is only there while the
// view is split. Commands, the side panel and the status bar are for the pane being used: `pane`,
// with `view` its editor and cur() its file.
//
// A tab is in one pane (tab.side), or in both: then tab.twin has the state, mode and scroll place of
// the other one, and edits are mirrored between them. The tab's own are for the pane last used for it.
const makePane = (n, id, end) => ({
  n, el: $('pane-' + id), tabsEl: $('tabs' + end), tabsBar: $(`tabs${end}-sb`), bannerEl: $('banner' + end),
  hostEl: $(`pane-${id}-ed`), modeEl: $(`pane-${id}-mode`), view: null, cur: null, canvas: null, scrollRestore: 0
});
const panes = [makePane(0, 'a', ''), makePane(1, 'b', '-b')];
let pane = panes[0];
let view = openEditor(pane);

function openEditor(p) {
  p.view = new EditorView({ parent: p.hostEl });
  p.view.scrollDOM.addEventListener('scroll', () => { rememberScroll(p); scheduleSession(2000); }, { passive: true });
  return p.view;
}

const cur = () => pane.cur;
const ev = () => view;
const isSplit = () => !!panes[1].view;
const views = () => panes.map((p) => p.view).filter(Boolean);
const otherPane = (p) => panes[1 - p.n];
const paneOf = (v) => panes.find((p) => p.view === v);
const tabOfView = (v) => (paneOf(v) || pane).cur;
/** What a tab keeps for a pane ({ state, mode, scrollTop }), or null when it isn't in that one. */
const placeIn = (tab, p) => (tab.side === p.n ? tab : tab.twin || null);
const tabsIn = (p) => tabs.filter((t) => placeIn(t, p));

const syncAnn = Annotation.define();
const mirrored = [syncAnn.of(true), allowEdit.of(true)];

/** Puts what the editors show now in their tabs. */
function keepStates() {
  for (const p of panes) { const at = p.view && p.cur && placeIn(p.cur, p); if (at) at.state = p.view.state; }
}

/** For a tab in both panes: its own state, mode and place become those of pane `p`. */
function takeOver(tab, p) {
  if (!tab.twin || tab.side === p.n) return;
  keepStates();
  const { state, mode, scrollTop } = tab;
  Object.assign(tab, tab.twin);
  tab.twin = { state, mode, scrollTop };
  tab.side = p.n;
}

/** The tab's current document, wherever it lives. */
const masterState = (tab) => (panes[tab.side].cur === tab ? panes[tab.side].view.state : tab.state);

/** Changes a tab's settings (a transaction without text changes) in every pane it's in. */
function applyTo(tab, spec) {
  for (const p of panes) {
    const at = placeIn(tab, p);
    if (at && p.cur === tab) p.view.dispatch(spec);
    else if (at) at.state = at.state.update(spec).state;
  }
}

/** Repeats an edit made to a tab in pane `p` in the other pane. */
function mirror(tab, p, changes) {
  const o = otherPane(p), at = placeIn(tab, o), spec = { changes, annotations: mirrored };
  if (!at) return;
  if (o.cur === tab) o.view.dispatch(spec); else at.state = at.state.update(spec).state;
}

// ---------------------------------------------------------------- tabs

/** "new N" with the lowest N no open tab uses (#44). */
function untitledName() {
  const used = new Set(tabs.map((t) => /^new (\d+)$/.exec(t.name)?.[1]).filter(Boolean).map(Number));
  let n = 1;
  while (used.has(n)) n++;
  return 'new ' + n;
}

/** Hex view text, with a note when only the start of a big file is shown. */
function binaryText(o) {
  const note = o.shown < o.size ? `Showing the first ${(o.shown / 1048576).toFixed(0)} MB of ${(o.size / 1048576).toFixed(1)} MB (read-only).\n\n` : '';
  return note + o.hex;
}

/** The line endings of a file's text. Mixed: some of each; saving makes them all CRLF, unless another is chosen. */
const eolOf = (text) => (!text.includes('\r\n') ? 'LF' : /(^|[^\r])\n/.test(text) ? 'Mixed' : 'CRLF');

async function makeTab({ path = null, name, text = '', lang, dirty = false, mode, eol = eolOf(text), savedEol = eol, encoding = 'UTF-8', savedEncoding = encoding, selection, langLocked = false, uid, baseHash, binary = false, readOnly = false, from }) {
  const tab = {
    id: nextId++, uid: uid || S.newUid(), path, name: name || (path ? P.baseName(path) : untitledName()),
    dirty, eol, savedEol, encoding, savedEncoding, langLocked,
    baseHash: baseHash || (path && !dirty ? S.hash(text.replace(/\r\n?/g, '\n')) : null),
    banner: readOnly ? { kind: 'readonly' } : null, binary, readOnly
  };
  if (binary) { lang = 'hex'; langLocked = true; tab.langLocked = true; tab.dirty = false; }
  tab.lang = lang || L.detect(path ? tab.name : null);
  tab.side = pane.n;
  tab.mode = L.isMarkdown(tab.lang) ? (mode || settings.defaultMode) : L.isCanvas(tab.lang) ? (readOnly ? 'source' : mode || 'rendered') : 'source'; // a board has no read-only form
  tab.state = await stateFor(tab, tab.mode, { doc: text.replace(/\r\n?/g, '\n'), from });
  // The text as it was last saved, to tell when undo gets back to it (#39). An untitled tab
  // starts out empty; null: not known, so any edit counts as a change.
  tab.saved = !dirty ? tab.state.doc : path ? null : Text.empty;
  if (selection) {
    const len = tab.state.doc.length;
    try {
      tab.state = tab.state.update({ selection: EditorSelection.cursor(Math.min(selection, len)) }).state;
    } catch { /* ignore bad selection */ }
  }
  return tab;
}

/** An editor state for a tab: `from` is what packState gave, instead of the text `doc`. */
async function stateFor(tab, mode, { doc, from }) {
  const langExt = await safeLoad(tab.lang), path = tab.path;
  return createState({
    doc, from,
    lang: [langExt, docDir.of(path ? P.dirName(path) : ''), docPath.of(path || '')],
    wrap: settings.wrap,
    whitespace: settings.whitespace,
    minimap: false, // showIn() shows it
    writing: writingOpts(),
    spell: settings.spell,
    langId: tab.lang,
    mode: L.isMarkdown(tab.lang) ? mode : 'source',
    readOnly: tab.binary || tab.readOnly,
    onUpdate: (u) => onEditorUpdate(tab, u),
    extraKeys: formatKeys,
    extensions: [htmlPaste, imagePaste, wikiExtension(), LK.linkNavExtension()]
  });
}

async function safeLoad(id) {
  try { return await L.load(id); } catch (e) { console.warn('language load failed', id, e); return []; }
}

/**
 * A tab's minimap. `tab.minimap` is 'off' when the file turned out to be too big for one (see
 * minimap.js), and 'anyway' when it was asked for all the same.
 */
const minimapFor = (tab) => minimap(settings.minimap && tab?.minimap !== 'off', tab?.minimap === 'anyway');
function redrawMinimaps() {
  for (const v of views()) v.dispatch({ effects: minimapConf.reconfigure(minimapFor(tabOfView(v))) });
  refreshToggles();
}
window.addEventListener('fp-minimap-slow', ({ detail: v }) => {
  const tab = tabOfView(v);
  if (!tab) return;
  tab.minimap = 'off';
  redrawMinimaps();
  flash(`The minimap is off for ${tab.name}: the file is too big`);
});
const minimapShown = () => settings.minimap && cur()?.minimap !== 'off';
async function toggleMinimap() {
  const tab = cur();
  if (tab?.minimap === 'off') {
    if (!(await P.confirm(`Show the minimap for “${tab.name}”?\n\nThis isn’t recommended: the file is so big that drawing its minimap takes a long time. ForgePad may not respond until it’s done, and may be slow while the file is open.`, 'Show anyway'))) return;
    tab.minimap = 'anyway';
    if (settings.minimap) { redrawMinimaps(); return; }
  } else if (tab?.minimap === 'anyway' && settings.minimap) { tab.minimap = 'off'; redrawMinimaps(); return; }
  setSetting('minimap', !settings.minimap);
}

/** Shows a tab in a pane it's in. */
function showIn(p, tab) {
  keepStates();
  p.cur = tab;
  const at = placeIn(tab, p);
  p.view.setState(at.state);
  // Settings may have changed while this tab was in the background.
  p.view.dispatch({
    effects: [
      wrapConf.reconfigure(settings.wrap ? EditorView.lineWrapping : []),
      whitespaceConf.reconfigure(settings.whitespace ? highlightWhitespace() : []),
      minimapConf.reconfigure(minimapFor(tab)),
      spellConf.reconfigure(spellcheck(settings.spell, tab.lang)),
      autoCloseChanged()
    ]
  });
  // The frame that puts it back where it was scrolled. Whatever moves the caret before then (a
  // followed link, a search hit) wants its own place on screen, so it cancels this.
  cancelAnimationFrame(p.scrollRestore);
  const top = at.scrollTop ?? 0; // a new tab starts at the top, not where the last one was
  p.scrollRestore = requestAnimationFrame(() => { if (p.view) p.view.scrollDOM.scrollTop = top; });
}

/** Makes `p` the pane being used. */
function usePane(p) {
  if (p !== pane) { keepStates(); pane = p; view = p.view; }
  if (p.cur) takeOver(p.cur, p);
  for (const x of panes) x.el.classList.toggle('focused', x === pane);
}

/** The person went to the other pane: the side panel, the status bar and so on follow. */
function focusPane(p) {
  if (p === pane || !p.view || !p.cur) return;
  usePane(p);
  refreshChrome();
  refreshOutline();
  reportTabs();
  scheduleSession();
}
for (const p of panes) {
  p.el.addEventListener('pointerdown', () => focusPane(p), true);
  p.el.addEventListener('focusin', () => focusPane(p));
}

function refreshAll(focus = true) {
  renderTabs();
  renderBanner();
  refreshChrome();
  refreshOutline();
  if (focus) view.focus();
  scheduleSession();
}

/** Goes to a tab: in pane `to`, or in the one being used if it's there, else in the other. */
function activate(i, { focus = true, to = null } = {}) {
  const tab = tabs[i];
  if (!tab) return;
  const p = to && placeIn(tab, to) ? to : placeIn(tab, pane) ? pane : otherPane(pane);
  showIn(p, tab);
  usePane(p);
  refreshAll(focus);
}

// ---------------------------------------------------------------- notices in the corner

/** Where notices go: the bottom right corner, one above the other. */
function noticeBox() {
  let box = document.querySelector('.notices');
  if (!box) { box = Object.assign(document.createElement('div'), { className: 'notices' }); document.body.appendChild(box); }
  return box;
}

// ---------------------------------------------------------------- which pictures a note shows

// Pictures from the web tell their website that the note was opened, and pictures from outside the
// vault break when those files move. Where such a picture would be, the note asks once (Preferences
// sets what happens for web pictures), and the answer is kept in settings.pictureChoices by the
// note's path.
const MAX_CHOICES = 2000;

/**
 * What the note at `path` does with this picture: 'show', 'ask' (not answered yet) or 'hold' (a
 * placeholder to click). kind 'web' with its address, or 'local' with its file.
 */
function pictureRule(path, kind, where) {
  if (kind === 'local') {
    const f = P.resolvePath(where);
    if (settings.vault && P.inside(f, P.resolvePath(settings.vault))) return 'show';
    if (path && P.inside(f, P.dirName(P.resolvePath(path)))) return 'show'; // beside the note, or below it
    kind = 'outside';
  } else if (settings.remoteImages === 'always') return 'show';
  else if (settings.remoteImages === 'deny') return 'hold';
  const c = settings.pictureChoices[path]?.[kind];
  if (typeof c === 'boolean') return c ? 'show' : 'hold';
  return path ? 'ask' : 'hold';
}

/** Keeps the answer for this note: show its pictures of this kind ('web' or 'outside'), or not. */
function answerPictures(path, kind, yes) {
  if (!path) return;
  const all = { ...settings.pictureChoices };
  delete all[path]; // to the end: the oldest answers go first when there are too many
  all[path] = { ...settings.pictureChoices[path], [kind]: yes };
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_CHOICES))) delete all[k];
  setSetting('pictureChoices', all);
}
setPictureRule({ decide: pictureRule, answer: answerPictures, redraw: redrawPictures });

function redrawPictures() {
  picturesChanged();
  for (const v of views()) v.dispatch({});
  window.dispatchEvent(new CustomEvent('fp-redraw'));
  for (const p of panes) if (p.canvas?.visible) p.canvas.load(true);
}

function rememberScroll(p) { const at = p.cur && placeIn(p.cur, p); if (at) at.scrollTop = p.view.scrollDOM.scrollTop; }

/** Will the file be saved in another encoding, or with other line endings, than it has now? */
const formatChanged = (tab) => tab.encoding !== tab.savedEncoding || tab.eol !== tab.savedEol;

const textOf = (str) => Text.of(str.split('\n'));

/** After an edit: is the tab's text still different from what was saved? */
function refreshDirty(tab) {
  if (tab.binary || tab.readOnly) return;
  const doc = masterState(tab).doc;
  const dirty = !tab.saved || formatChanged(tab) || !sameText(tab.saved, doc);
  if (dirty === tab.dirty) return;
  tab.dirty = dirty;
  if (!dirty && tab.path) {
    tab.baseHash = S.hash(tab.saved.toString()); // not `doc`: its end may differ
    // Bars about unsaved changes no longer apply.
    if (['recovered', 'external', 'deleted'].includes(tab.banner?.kind)) {
      tab.banner = null;
      if (tab.diffOn) setDiff(tab, null);
      renderBanner();
    }
  }
  renderTabs();
  refreshTitle();
}

function onEditorUpdate(tab, u) {
  const p = paneOf(u.view);
  if (p?.cur !== tab) return;
  if (u.selectionSet) cancelAnimationFrame(p.scrollRestore);
  checkTemplateLine(u);
  if (isHiding(u.startState) !== isHiding(u.state)) refreshToggles();
  if (u.docChanged) {
    if (!u.transactions.some((t) => t.annotation(syncAnn))) mirror(tab, p, u.changes);
    if (p.canvas?.visible) p.canvas.load();
    refreshDirty(tab);
    scheduleSession();
  }
  if (p !== pane) return;
  if (u.docChanged) {
    scheduleOutline();
    updateStatus();
  } else if (u.selectionSet) {
    updateStatus();
    markActiveOutline();
    scheduleSession(2000);
  } else if (mistakesIn(u.state) !== mistakesIn(u.startState)) updateMistakes();
}

/** The extension new files get (Preferences › General). */
function newFileExt() {
  if (settings.newFileType !== 'custom') return settings.newFileType === 'txt' ? 'txt' : 'md';
  return String(settings.newFileExt || '').replace(/[\\/:*?"<>|\s]/g, '').replace(/^\.+|\.+$/g, '') || 'txt';
}
/** The language that goes with it. An empty canvas is made with File › New › Canvas instead. */
function newFileLang() {
  const lang = L.detect('new.' + newFileExt());
  return L.isCanvas(lang) ? 'txt' : lang;
}

/**
 * Puts a new tab in pane `p`, which opens if need be: at a place in its tab bar, or after the tab
 * shown there. An empty new file that's shown there makes way for it, if `replace`.
 */
function addTab(tab, p = pane, { place = -1, replace = false } = {}) {
  if (!p.view) openPaneB();
  tab.side = p.n;
  const spare = replace && isPristine(p.cur) && !p.cur.twin ? tabs.indexOf(p.cur) : -1;
  if (spare >= 0) tabs[spare] = tab;
  else {
    tabs.splice(p.cur ? tabs.indexOf(p.cur) + 1 : tabs.length, 0, tab);
    if (place >= 0) orderTab(tab, place, p);
  }
  activate(tabs.indexOf(tab), { to: p });
}

async function newTab(opts = {}) {
  const tab = await makeTab({ lang: newFileLang(), ...opts });
  addTab(tab);
  return tab;
}

function isPristine(tab) { return tab && !tab.path && !tab.dirty && tab.state.doc.length === 0; }

/** Opens files in the pane being used. With `to`, in that pane, even those already open in the other one. */
async function openPaths(paths, { to = null } = {}) {
  for (const path of paths) {
    const open = tabs.find((t) => t.path && samePath(t.path, path));
    if (open && (!to || placeIn(open, to))) { activate(tabs.indexOf(open), { to }); continue; }
    if (open) { await openBeside(open, to); continue; }
    // Open for editing in one window only; here it can be a read-only copy, as in Word.
    const other = await P.fileOwner(path);
    if (other) {
      const choice = await P.askOpenElsewhere(P.baseName(path));
      if (choice === 'go') await P.askWindow(other, 'show-file', path).catch((e) => console.warn(e));
      if (choice !== 'read') continue;
    }
    const opened = await readFile(path);
    if (!opened) continue;
    const tab = opened.kind === 'binary'
      ? await makeTab({ path, text: binaryText(opened), lang: 'hex', binary: true })
      : await makeTab({ path, text: opened.text, encoding: opened.encoding, readOnly: !!other });
    tab.secure = !!opened.secure;
    if (opened.admin) { tab.admin = 'read'; tab.banner ||= { kind: 'admin' }; }
    P.statFiles([path]).then(([st]) => { tab.stat = st; }).catch(() => {});
    addRecent(path);
    addTab(tab, to || pane, { replace: true });
  }
}

/** Reads a file to open it, asking for a passphrase or an administrator's password if that takes one. Null: not read. */
async function readFile(path) {
  const name = P.baseName(path);
  try { return await SEC.withUnlock(() => P.openFile(path), `${name} is in a secure folder.`); }
  catch (e) {
    if (!P.canReadAsAdmin || !P.isDenied(e)) { await P.showError('Could not open ' + path + '\n\n' + e); return null; }
  }
  if (!(await P.confirm(`You don’t have permission to read ${name}.\n\n${path}\n\nOpen it as administrator? You’ll be asked for your password.`, 'Continue'))) return null;
  try { return { ...await SEC.withUnlock(() => P.openFileAsAdmin(path)), admin: true }; }
  catch (e) { await adminFailed('Could not open ' + path, e); return null; }
}

/** Writes a file. If only an administrator may, that's offered, or done without asking when `admin`. True when it took that. */
async function writeFile(path, text, secure = false, admin = false, encoding = 'UTF-8') {
  if (!admin) {
    try { await SEC.withUnlock(() => P.writeText(path, text, secure, encoding), `${P.baseName(path)} is in a secure folder.`); return false; }
    catch (e) { if (!P.canWriteAsAdmin || !P.isDenied(e)) throw e; }
    const how = P.isWindows ? 'Windows will ask you to allow it.' : 'You’ll be asked for your password.';
    if (!(await P.confirm(`You don’t have permission to change ${P.baseName(path)}.\n\n${path}\n\nSave it as administrator? ${how}`, 'Continue'))) throw P.ADMIN_CANCELLED;
  }
  await SEC.withUnlock(() => P.writeTextAsAdmin(path, text, secure, encoding));
  return true;
}

/** Shows why something wasn't done as administrator; giving up at the password needs no message box. */
async function adminFailed(what, e) {
  if (String(e).includes(P.ADMIN_CANCELLED)) flash('Cancelled'); else await P.showError(what + '\n\n' + e);
}

const samePath = P.samePath;

async function cmdOpen() {
  openPaths(await P.pickFiles());
}

function docText(tab) {
  const text = masterState(tab).doc.toString();
  return tab.eol !== 'LF' ? text.replace(/\n/g, '\r\n') : text;
}

/** "plan.md" is "plan (copy).md". */
const copyName = (name) => name.replace(/(\.[^.]+)?$/, ' (copy)$1');

function setReadOnly(tab, on) {
  tab.readOnly = on;
  applyTo(tab, { effects: readOnlyConf.reconfigure(readOnlyExt(on)) });
}

/** The bar's Edit here button: possible once no other window has the file. */
async function editHere(t) {
  if (await P.fileOwner(t.path)) {
    P.showInfo(`${t.name} is still open in another window. Close it there first, or save a copy with another name here.`);
    return;
  }
  setReadOnly(t, false);
  t.banner = null;
  renderBanner();
  renderTabs();
  refreshTitle();
  scheduleSession(0);
  checkDisk();
}

/** A file name for an untitled tab: its first heading or line, else "new 1". */
function suggestedName(tab) {
  if (tab.path) return P.baseName(tab.path);
  let base = tab.name;
  if (/^new \d+$/.test(tab.name)) {
    const s = masterState(tab);
    const first = s.doc.sliceString(0, Math.min(s.doc.length, 400)).split('\n').find((l) => l.trim());
    const clean = first?.replace(/^\s*#{1,6}\s+/, '').replace(/[\\/:*?"<>|#*_`\[\]]/g, '').trim().slice(0, 60);
    if (clean) base = clean;
  }
  const hasExt = /\.\w+$/.test(base) && !/^new \d+$/.test(base);
  if (!hasExt && tab.lang === newFileLang()) return base + '.' + newFileExt();
  return hasExt ? base : base + (tab.lang === 'txt' ? '.txt' : L.isMarkdown(tab.lang) ? '.md' : '');
}

async function save(tab = cur(), { as = false, toVault = false } = {}) {
  if (!tab) return false;
  if (tab.binary) { P.showInfo(`${tab.name} is a binary file shown as a read-only hex view, so it can’t be saved from here.`); return false; }
  if (tab.readOnly) as = true; // the copy gets a file of its own
  let path = tab.path;
  const cameFrom = tab.path;
  if (!path || as || toVault) {
    const suggested = toVault && settings.vault ? P.join(settings.vault, suggestedName(tab)) : tab.readOnly ? P.join(P.dirName(tab.path), copyName(tab.name)) : tab.path || suggestedName(tab);
    path = await P.pickSavePath(suggested);
    if (!path) return false;
    if (await P.fileOwner(path)) { await P.showError(`${P.baseName(path)} is open in another ForgePad window, so it can’t be replaced from here.\n\nSave with another name, or close it there first.`); return false; }
  }
  const text = docText(tab), doc = masterState(tab).doc, was = tab.eol, eol = was === 'LF' ? 'LF' : 'CRLF';
  const problem = NU.templateStatus(path, text)?.error;
  if (problem) { renderBanner(); await P.showError(`The template ${P.baseName(path)} wasn’t saved.\n\n${problem}`); return false; }
  // An encrypted file stays encrypted where it is, even outside a secure folder.
  // Saving it somewhere new that isn't secure writes plain text, so ask first.
  const keepEncrypted = !!tab.secure && path === cameFrom;
  if (tab.secure && path !== cameFrom && !(await P.isSecure(path).catch(() => false))) {
    const ok = await P.confirm(`${tab.name} is encrypted, but ${P.baseName(path)} is not in a secure folder.\n\nSave an unencrypted copy there?`, 'Save anyway');
    if (!ok) return false;
  }
  let asAdmin;
  let { encoding } = tab;
  const write = () => writeFile(path, text, keepEncrypted, !!tab.admin && path === cameFrom, encoding);
  try {
    asAdmin = await write().catch(async (e) => {
      const lacks = P.cantEncode(e);
      if (!lacks) throw e;
      if (!(await P.confirm(`${tab.name} is saved as ${encoding}, which doesn’t have the character “${lacks}”.\n\nSave the file as UTF-8 instead? That has every character.`, 'Use UTF-8'))) return null;
      encoding = 'UTF-8';
      return write();
    });
  } catch (e) { await adminFailed('Could not save.', e); return false; }
  if (asAdmin === null) return false;
  if (encoding !== tab.encoding) { tab.encoding = encoding; flash(`${P.baseName(path)} is now ${encoding}`); }
  tab.savedEncoding = encoding;
  if (tab.eol === was) tab.eol = eol; // else: changed while it was being written
  tab.savedEol = eol;
  // Its next saves go straight to the password.
  tab.admin = asAdmin ? (path === cameFrom && tab.admin) || 'write' : null;
  tab.secure = keepEncrypted || await P.isSecure(path).catch(() => false);
  const renamed = path !== tab.path, wasCopy = tab.readOnly;
  if (wasCopy) setReadOnly(tab, false);
  tab.path = path;
  tab.name = P.baseName(path);
  tab.saved = doc;
  tab.dirty = formatChanged(tab) || !sameText(doc, masterState(tab).doc); // typed while it was being written
  tab.baseHash = S.hash(text.replace(/\r\n/g, '\n'));
  P.statFiles([path]).then(([st]) => { tab.stat = st; }).catch(() => {});
  if (tab.banner) { tab.banner = null; setDiff(tab, null); renderBanner(); }
  addRecent(path);
  if (renamed && cameFrom && P.inside(path, settings.vault) && !P.inside(cameFrom, settings.vault)) await O.set(path, cameFrom);
  if (renamed && settings.sideTab === 'vault' && P.inside(path, settings.vault)) refreshVault();
  if (settings.historyEnabled && settings.vault && tab.admin !== 'read' && !P.inside(path, S.historyDir(settings.vault))) {
    S.saveVersion(settings.vault, path, text, settings.historyKeep, tab.secure).catch((e) => console.warn('version save failed', e));
  }
  afterConfigSave(path);
  noteSaved(path);
  notes.update(path, text);
  if (renamed && cameFrom && !wasCopy) notes.remove(cameFrom);
  P.tellWindows('saved', { added: renamed });
  if (renamed && !tab.langLocked) await setLanguage(tab, L.detect(tab.name), false);
  if (renamed) { reconfigureDocDir(tab); renderBanner(); }
  renderTabs();
  refreshChrome();
  scheduleSession(0);
  return true;
}

async function saveAll() {
  for (const t of [...tabs]) if (t.dirty && t.path) await save(t);
}

/** Closes a tab, asking about unsaved text. With `p`, only in that pane when it's in both. */
async function closeTab(tab = cur(), p = null) {
  if (!tab) return;
  if (p && tab.twin) { leavePane(tab, p); refreshAll(); return; }
  if (tab.dirty && !(tab.path == null && masterState(tab).doc.length === 0)) {
    if (tab !== cur()) activate(tabs.indexOf(tab), { to: p });
    const choice = await P.askSaveChanges(tab.name);
    if (choice === 'cancel') return;
    if (choice === 'save' && !(await save(tab))) return;
  }
  await removeTab(tab);
}

/** Takes a tab out of this window, without asking. */
async function removeTab(tab) {
  if (!tabs.includes(tab)) return;
  keepStates();
  const was = panes.map((p) => tabsIn(p).indexOf(tab));
  tabs.splice(tabs.indexOf(tab), 1);
  if (!tabs.length) { closePaneB(); await newTab(); return; }
  for (const p of panes) if (p.view && p.cur === tab) showNext(p, was[p.n]);
  usePane(pane);
  refreshAll();
}

/** Takes a tab that is, or will be, in the other pane too out of pane `p`. */
function leavePane(tab, p) {
  const i = tabsIn(p).indexOf(tab);
  takeOver(tab, otherPane(p));
  tab.twin = null;
  if (p.cur === tab) showNext(p, i);
}

/** After the tab shown in a pane left it: shows the one that was beside it. A pane without tabs closes. */
function showNext(p, i) {
  const list = tabsIn(p);
  if (list.length) showIn(p, list[Math.min(i, list.length - 1)]); else closeSplit();
}

/** After a tab moved to another window: a window left without tabs goes too. */
async function tabMovedAway(tab) {
  if (tabs.length > 1 || tabs[0] !== tab) { await removeTab(tab); await saveSessionNow(); return; }
  await saveSettingsNow();
  await endSession();
  P.destroyWindow();
}

const within = (at, r) => at.x >= r.left && at.x < r.right && at.y >= r.top && at.y <= r.bottom;

/** The place in a tab bar under a point: { p, i } (before its tab i), or null when it isn't on one. */
function placeInStrip(at) {
  const p = at && panes.find((x) => {
    if (!x.view) return false;
    const r = x.tabsEl.parentElement.getBoundingClientRect(); // with the Close button at its end
    return isSplit() ? within(at, r) : at.y >= r.top && at.y <= r.bottom;
  });
  if (!p) return null;
  return { p, i: [...p.tabsEl.querySelectorAll('.tab')].filter((b) => { const r = b.getBoundingClientRect(); return r.left + r.width / 2 < at.x; }).length };
}

/** The pane where a file let go at a point opens, and that place on the page: the right side opens split view. */
function zoneAt(at) {
  const p = at && panes.find((x) => x.view && within(at, x.hostEl.getBoundingClientRect()));
  if (!p) return null;
  const { left, top, width, height } = p.hostEl.getBoundingClientRect();
  if (isSplit() || at.x < left + width * 0.7) return { p, left, top, width, height };
  return { p: panes[1], left: left + width / 2, top, width: width / 2, height };
}
const dropBox = Object.assign(document.createElement('div'), { className: 'pane-drop' });
function showZone(z) {
  if (!z) { dropBox.remove(); return; }
  const host = $('editor-host'), r = host.getBoundingClientRect();
  Object.assign(dropBox.style, { left: z.left - r.left + 'px', top: z.top - r.top + 'px', width: z.width + 'px', height: z.height + 'px' });
  if (!dropBox.isConnected) host.appendChild(dropBox);
}

/** Where a tab dropped here goes: the pane and place it's dropped on, or beside the current tab. */
function insertTab(tab, at) {
  const strip = placeInStrip(at), p = strip?.p || zoneAt(at)?.p || pane;
  addTab(tab, p, { place: strip ? strip.i : -1, replace: tabsIn(p).length === 1 });
}

/** A tab of pane `from` was let go at a point of this window. False when that's no place for it here. */
function dropTab(tab, from, at) {
  const strip = placeInStrip(at), p = strip?.p || zoneAt(at)?.p;
  if (!p) return false;
  if (p !== from) { moveToPane(tab, from, p, strip ? strip.i : -1); return true; }
  if (!strip) return isSplit(); // let go over its own pane, it stays; without a split it gets a window
  const i = tabsIn(p).indexOf(tab);
  moveTab(tab, strip.i > i ? strip.i - 1 : strip.i, p);
  return true;
}

/** Closes a tab without asking to save (comparison tabs). */
function closeTabQuiet(tab) { tab.dirty = false; return closeTab(tab); }

/** Closes the other tabs of a pane. */
async function closeOthers(keep = cur(), p = pane) {
  for (const t of tabsIn(p).reverse()) if (t !== keep) {
    await closeTab(t, p);
    if (tabs.includes(t) && placeIn(t, p)) return; // cancelled
  }
}

function cycleTab(d) {
  const list = tabsIn(pane);
  if (list.length > 1) activate(tabs.indexOf(list[(list.indexOf(cur()) + d + list.length) % list.length]), { to: pane });
}

// ---------------------------------------------------------------- language and mode

async function setLanguage(tab, id, lock = true) {
  const other = tab.lang !== id;
  tab.lang = id;
  if (lock) tab.langLocked = true;
  const ext = await safeLoad(id);
  const spec = { effects: [languageConf.reconfigure([ext, docDir.of(tab.path ? P.dirName(tab.path) : ''), docPath.of(tab.path || '')]), spellConf.reconfigure(spellcheck(settings.spell, id))] };
  if (other) spec.effects.push(clearMistake());
  if (!canHideLines(tab)) spec.effects.push(showLines());
  if (!L.isMarkdown(id)) {
    const was = [tab, tab.twin].filter((at) => at?.mode === 'rendered');
    if (!L.isCanvas(id)) for (const at of was) at.mode = 'source';
    if (was.length) spec.effects.push(modeConf.reconfigure(modeExtensions('source')));
  }
  applyTo(tab, spec);
  refreshChrome();
  if (tab === cur()) refreshOutline();
  scheduleSession();
}

function reconfigureDocDir(tab) {
  if (tab !== cur()) return;
  setLanguage(tab, tab.lang, tab.langLocked);
}

/** Comments can be hidden in any text file but a Markdown note, where empty lines matter, and not while comparing. */
const canHideLines = (tab) => !!tab && !tab.binary && !tab.diffOn && !L.hasRendered(tab.lang);
/** View › Hide Comments and Empty Lines, for the pane it's used in. */
function toggleHiddenLines() {
  const tab = cur(), v = ev();
  if (!canHideLines(tab)) { flash(tab?.diffOn ? 'Close the comparison to hide comments' : 'Comments can be hidden in code and settings files, not in this one'); return; }
  leaveFilter(v);
  const why = hideLines(v, !isHiding(v.state), tab.name);
  if (why === 'big') flash(`${tab.name} is too big to hide its comments`);
  if (why === 'none') flash('No comments or empty lines to hide');
  refreshToggles();
  v.focus();
}

const modeNow = () => cur()?.mode;
/** Shows the file of a pane as source or rendered. */
function setPaneMode(p, mode) {
  const tab = p.cur, at = tab && placeIn(tab, p);
  if (!at || !L.hasRendered(tab.lang) || at.mode === mode) return false;
  if (tab.readOnly && L.isCanvas(tab.lang)) { flash('A read-only canvas shows only its source'); return false; }
  at.mode = mode;
  if (L.isMarkdown(tab.lang)) {
    p.view.dispatch({ effects: modeConf.reconfigure(modeExtensions(mode)), scrollIntoView: true });
    p.view.dispatch({ effects: EditorView.scrollIntoView(p.view.state.selection.main.head, { y: 'center' }) });
  }
  return true;
}
function setMode(mode) {
  if (!setPaneMode(pane, mode)) return;
  refreshChrome();
  if (mode === 'source' || !L.isCanvas(cur().lang)) view.focus();
  scheduleSession();
}

// ---------------------------------------------------------------- formatting (Markdown)

const MARK_KIND = { '**': 'strong', '*': 'em', '~~': 'strike', '~': 'sub', '^': 'sup', '`': 'code' };
function wrapSelection(mark, view = ev()) {
  const tab = tabOfView(view);
  if (!tab || !L.isMarkdown(tab.lang)) return false;
  if (formatSelection(cellView(view) || view, MARK_KIND[mark])) return true; // Rendered mode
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

function linePrefix(fn, view = ev()) {
  const tab = tabOfView(view);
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

const cycleHeading = (v) => linePrefix((t) => {
  const m = /^(#{1,6})\s+/.exec(t);
  if (!m) return '# ' + t;
  if (m[1].length >= 6) return t.slice(m[0].length);
  return '#' + t;
}, v instanceof EditorView ? v : undefined);
const toggleList = () => linePrefix((t) => (/^\s*[-*+]\s+/.test(t) ? t.replace(/^(\s*)[-*+]\s+/, '$1') : t.replace(/^(\s*)/, '$1- ')));
const insertLink = (v) => {
  const view = v instanceof EditorView ? v : ev();
  const tab = tabOfView(view);
  if (!tab || !L.isMarkdown(tab.lang)) return false;
  if (editLink(cellView(view) || view)) return true; // Rendered mode: a box asks for the address
  const r = view.state.selection.main;
  const text = view.state.sliceDoc(r.from, r.to) || 'link text';
  const insert = `[${text}](url)`;
  const urlFrom = r.from + text.length + 3;
  view.dispatch({ changes: { from: r.from, to: r.to, insert }, selection: EditorSelection.range(urlFrom, urlFrom + 3) });
  view.focus();
  return true;
};

const writingOpts = () => ({ focus: settings.focusMode, typewriter: settings.typewriterMode });

const formatKeys = [
  ...tableKeys,
  { key: 'Mod-b', run: (v) => wrapSelection('**', v) },
  { key: 'Mod-i', run: (v) => wrapSelection('*', v) },
  { key: 'Mod-Shift-x', run: (v) => wrapSelection('~~', v) },
  { key: 'Mod-`', run: (v) => wrapSelection('`', v) },
  // Notepad++ line keys
  { key: 'Mod-d', run: copyLineDown },
  { key: 'Mod-j', run: (v) => lineTools.join(v) },
  { key: 'Mod-u', run: (v) => lineTools.lower(v) },
  { key: 'Mod-Shift-u', run: (v) => lineTools.upper(v) },
  { key: 'Mod-k', run: insertLink },
  { key: 'Mod-Shift-h', run: cycleHeading }
];

// ---------------------------------------------------------------- settings

const FONT_DEFAULTS = {
  ui: 'Inter, "Segoe UI", system-ui, -apple-system, "Noto Sans", Ubuntu, sans-serif',
  mono: '"JetBrains Mono", "Cascadia Code", "Cascadia Mono", Consolas, "DejaVu Sans Mono", "Liberation Mono", monospace',
  prose: 'Inter, "Segoe UI", system-ui, "Noto Sans", sans-serif'
};
const fontStack = (name, fallback) => (name ? `"${name.replace(/["\\;{}]/g, '')}", ${fallback}` : fallback);

let emojiMenu = false; // what the right-click menu was last told

function applySettings() {
  T.applyTheme(settings.theme);
  const root = document.documentElement.style;
  // Spacing in pt is added between the lines (it grows with the zoom, like the text).
  const gap = (settings.lineGap * 4 / 3 * settings.zoom / 100).toFixed(2) + 'px';
  root.setProperty('--ed-lh', `calc(1em + ${gap})`);
  root.setProperty('--rd-lh', `calc(1.1em + ${gap})`);
  root.setProperty('--side-pad', (settings.sideGap * 4 / 3).toFixed(2) + 'px');
  // Interface text size in pt: 9.75 pt (13 px) is the size the interface was drawn for.
  root.setProperty('--ui-zoom', String(+(settings.uiSize / 9.75).toFixed(4)));
  setPrintOptions({ paper: settings.printPaper, margin: settings.printMargin, size: settings.printSize });
  root.setProperty('--ed-size', (14 * settings.zoom / 100).toFixed(2) + 'px');
  root.setProperty('--rd-size', (settings.rdSize * settings.zoom / 100).toFixed(2) + 'px');
  root.setProperty('--rd-width', settings.rdFill ? '100%' : settings.rdWidth + 'px');
  root.setProperty('--ui', fontStack(settings.uiFont, FONT_DEFAULTS.ui));
  root.setProperty('--mono', fontStack(settings.editorFont, FONT_DEFAULTS.mono));
  root.setProperty('--prose', fontStack(settings.proseFont, FONT_DEFAULTS.prose));
  appEl.classList.toggle('no-side', !settings.side);
  setStayRendered(settings.stayRendered !== false);
  setAutoClose(settings.autoClose !== false);
  if (emojiMenu !== !!settings.emojiMenu) P.setEmojiMenu(emojiMenu = !!settings.emojiMenu);
  for (const v of views()) v.requestMeasure();
  refreshChrome();
}

function setSetting(k, v) {
  settings[k] = v;
  settingChanged(k);
  scheduleSettings();
}

/** Puts a changed setting to use in this window. */
function settingChanged(k) {
  const v = settings[k];
  if (k === 'wrap') for (const v2 of views()) v2.dispatch({ effects: wrapConf.reconfigure(v ? EditorView.lineWrapping : []) });
  if (k === 'whitespace') for (const v2 of views()) v2.dispatch({ effects: whitespaceConf.reconfigure(v ? highlightWhitespace() : []) });
  if (k === 'minimap') redrawMinimaps();
  if (k === 'focusMode' || k === 'typewriterMode') {
    for (const t of tabs) applyTo(t, { effects: writingConf.reconfigure(writingModes(writingOpts())) });
  }
  if (k === 'diffSideBySide') {
    for (const t of tabs) if (t.diffOn) setDiff(t, getOriginalDoc(masterState(t)).toString());
    renderBanner();
  }
  if (k === 'spell') for (const v2 of views()) if (tabOfView(v2)) v2.dispatch({ effects: spellConf.reconfigure(spellcheck(v, tabOfView(v2).lang)) });
  if (k === 'spell' || k === 'spellLang' || k === 'dictionary') applySpellLang();
  if (k === 'toolbar') renderToolbar();
  applySettings();
  if (k === 'autoClose') for (const v2 of views()) v2.dispatch({ effects: autoCloseChanged() });
  if (k === 'remoteImages' || k === 'pictureChoices') redrawPictures();
  if (k === 'stayRendered') for (const v2 of views()) v2.dispatch({}); // draw the note again
  if (k === 'lineGap' || k === 'uiSize') for (const v2 of views()) v2.requestMeasure();
  if (k === 'recentLimit') settings.recent = settings.recent.slice(0, Math.max(0, v | 0));
  if (k === 'side' || k === 'sideTab') refreshSide();
}

// Ctrl+mouse wheel zooms, as in a browser. A canvas board has a zoom of its own.
let wheelZoom = 0;
document.addEventListener('wheel', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.target.closest?.('.cv')) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.target.closest?.('.modal-wrap')) return;
  // A wheel's click is one step. A touchpad sends many small movements, which add up to steps.
  const move = e.deltaY * (e.deltaMode ? 40 : 1);
  wheelZoom = Math.sign(move) === Math.sign(wheelZoom) ? wheelZoom + move : move;
  if (Math.abs(wheelZoom) < 30) return;
  zoom(wheelZoom < 0 ? 10 : -10);
  wheelZoom = 0;
}, { passive: false, capture: true });
$('st-zoom').addEventListener('dblclick', () => zoom(0));

function zoom(d) { setSetting('zoom', d === 0 ? 100 : Math.min(300, Math.max(50, settings.zoom + d))); }

// ---------------------------------------------------------------- clipboard

async function clip(kind) {
  const view = ev();
  view.focus();
  const r = view.state.selection.main;
  if (kind === 'paste' || kind === 'pastePlain') {
    try {
      if (!cellView(view) && pasteBlock(view, await navigator.clipboard.readText())) return;
      if (kind === 'paste' && !cellView(view)) {
        // Edit › Paste: web pages and documents as Markdown, as Ctrl+V does.
        const html = await navigator.clipboard.read().then(async (items) => {
          const it = items.find((i) => i.types.includes('text/html'));
          return it ? (await it.getType('text/html')).text() : '';
        }).catch(() => '');
        const md = html && await completePaste(view, html);
        if (md) { insertPasted(view, md, true); return; }
      }
      const text = await navigator.clipboard.readText();
      if (pasteLink(cellView(view) || view, text)) return;
      const ranges = view.state.selection.ranges;
      const lines = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
      // A copied column pastes one line per caret, as in Notepad++.
      if (ranges.length > 1 && lines.length === ranges.length) {
        let i = 0;
        view.dispatch(view.state.changeByRange((r) => {
          const ins = lines[i++];
          return { changes: { from: r.from, to: r.to, insert: ins }, range: EditorSelection.cursor(r.from + ins.length) };
        }));
      } else view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste' });
    } catch { document.execCommand('paste'); }
    return;
  }
  const block = cellView(view) ? null : copyBlock(view);
  const text = block ?? (isHiding(view.state) ? shownText : visibleText)(view.state, r.from, r.to);
  if (!text) return;
  try { await navigator.clipboard.writeText(text); } catch { document.execCommand(kind); return; }
  if (block !== null) { if (kind === 'cut') deleteBlock(view); return; }
  if (kind === 'cut') view.dispatch({ changes: { from: r.from, to: r.to }, userEvent: 'delete.cut' });
}

// ---------------------------------------------------------------- print and export

function cleanTitle(tab) { return tab.name.replace(/\.[^.]+$/, ''); }

/** The print window, or with `pdf` a PDF file written there. */
async function cmdPrint(pdf = '') {
  const tab = cur();
  if (!tab) return;
  await printDocument(view.state.doc.toString(), tab.lang, cleanTitle(tab), { web: pictureRule(tab.path || '', 'web', '') === 'show', path: tab.path || '', pdf });
}

async function cmdExportPdf() {
  const tab = cur();
  if (!tab) return;
  const base = tab.path ? tab.path.replace(/\.[^.\\/]+$/, '') : cleanTitle(tab);
  const path = await P.pickSavePath(base + '.pdf', [{ name: 'PDF', extensions: ['pdf'] }]);
  if (!path) return;
  flash('Making the PDF…');
  try { await cmdPrint(path); flash('Saved ' + P.baseName(path)); }
  catch (e) { P.showError('Could not export.\n\n' + (e?.message || e)); }
}

async function cmdExportWord() {
  const tab = cur();
  if (!tab) return;
  if (!L.isMarkdown(tab.lang)) { P.showInfo('Export as Word works for Markdown notes. Use Export as PDF or HTML for other files.'); return; }
  const base = tab.path ? tab.path.replace(/\.[^.\\/]+$/, '') : cleanTitle(tab);
  const path = await P.pickSavePath(base + '.docx', [{ name: 'Word document', extensions: ['docx'] }]);
  if (!path) return;
  flash('Making the Word document…');
  try {
    const { markdownToDocx } = await import('./docx.js');
    const b64 = await markdownToDocx(view.state.doc.toString(), { title: cleanTitle(tab), path: tab.path || '' });
    await P.writeBase64(path, b64);
    flash('Saved ' + P.baseName(path));
  } catch (e) { P.showError('Could not export.\n\n' + (e?.message || e)); }
}

async function cmdExportHtml() {
  const tab = cur();
  if (!tab) return;
  const base = tab.path ? tab.path.replace(/\.[^.\\/]+$/, '') : cleanTitle(tab);
  const path = await P.pickSavePath(base + '.html', [{ name: 'HTML', extensions: ['html', 'htm'] }]);
  if (!path) return;
  try { await P.writeText(path, await standaloneHtml(view.state.doc.toString(), tab.lang, cleanTitle(tab), { path: tab.path || '', out: path })); }
  catch (e) { P.showError('Could not export.\n\n' + e); }
}

const BEAUTIFY_MAX = 5e6; // characters; about 4 seconds in which the window can't respond

async function cmdBeautify() {
  const tab = cur(), v = ev();
  if (!tab) return;
  if (tab.readOnly || tab.binary) { flash('This file is read-only'); return; }
  if (!canBeautify(tab.lang)) { flash(`Beautify doesn’t know ${L.displayName(tab.lang)} files`); return; }
  const { doc } = v.state;
  if (doc.length > BEAUTIFY_MAX) { flash('This file is too large to beautify'); return; }
  flash('Beautifying…');
  await new Promise((done) => setTimeout(done, 30)); // so that the message is drawn first
  const text = doc.toString();
  let changes, error;
  try { changes = await beautify(text, tab.lang); } catch (e) { error = e; }
  if (tabOfView(v) !== tab || !v.state.doc.eq(doc)) { flash('The file changed meanwhile, so it wasn’t beautified'); return; }
  if (error) {
    if (L.isYaml(tab.lang) && await yamlMistakes(v, doc, 'Not beautified')) return;
    const m = mistakeIn(error, text);
    if (!m) throw error;
    showMistake(v, m);
    flash(`Not beautified: there’s a mistake on line ${v.state.doc.lineAt(v.state.selection.main.head).number}`);
    return;
  }
  v.dispatch({ changes, effects: clearMistake(), ...(changes.length && { userEvent: 'input.beautify', scrollIntoView: true }) });
  flash(changes.length ? 'Beautified' : 'Nothing to beautify');
}

// ---------------------------------------------------------------- tables and CSV

/** A new tab with what was made from `from`: its draft is as private as that file. */
async function openMade(from, ext, text) {
  const tab = await makeTab({ name: from.name.replace(/\.[^.]+$/, '') + ext, text, dirty: true, lang: L.detect('x' + ext), mode: text.length > 2e5 ? 'source' : undefined }); // a huge table is slow to draw
  tab.secure = !!from.secure;
  if (from.admin === 'read') tab.admin = 'read';
  addTab(tab);
}

const TOOL_MAX = 5e6; // characters; about half a second in which the window can't respond
const mayHoldJson = (tab) => isJson(tab?.lang) || L.isMarkdown(tab?.lang) || tab?.lang === 'txt';
const mayHoldCsv = (tab) => L.isMarkdown(tab?.lang) || tab?.lang === 'txt' || /\.(csv|tsv)$/i.test(tab?.name || '');

/** Says what to select, for a tool that found nothing to work on. */
const selectFirst = (what, or = 'click inside it') => P.showInfo(`Highlight the ${what} first, then choose this again.\n\nYou can also ${or} instead of highlighting it.`);

/**
 * Puts what was made in a Markdown note where the text it's made from is: a table, or a code block for the rest.
 * For other files, and notes that can't be changed, it opens in a new tab.
 */
async function placeMade(tab, v, place, ext, text) {
  if (!L.isMarkdown(tab.lang) || tab.readOnly) { await openMade(tab, '.' + ext, text); return; }
  const table = ext === 'md', block = table ? text.replace(/\n$/, '') : codeBlock(ext, text);
  v.dispatch(putBlock(v.state, place, block, table ? 2 : block.indexOf('\n') + 1));
  v.focus();
}

/** The table that's selected or has the caret in it, as CSV or JSON. */
async function cmdTableTo(ext, write) {
  const tab = cur(), v = ev();
  if (!tab || tab.binary) return;
  const table = tableHere(v.state);
  if (!table) { await selectFirst('table you want to convert'); return; }
  await placeMade(tab, v, table, ext, write(table.rows));
}

/** The CSV to work on, with its rows: a whole file, or in a note what textHere() gives. Null after saying why not. */
function csvHere(what, verb) {
  const tab = cur(), { state } = ev();
  if (!tab || tab.binary) return null;
  const note = L.isMarkdown(tab.lang), { main } = state.selection;
  if (note && tablePlace(state) >= 0) { P.showInfo('This is a Markdown table, not CSV.'); return null; }
  const lines = note || !main.empty ? textHere(state) : { text: state.doc.toString(), start: 0 };
  if (lines.text.length > TOOL_MAX) { P.showInfo('This is too large to be ' + what + '.'); return null; }
  let rows;
  try { rows = readCsv(lines.text); }
  catch (e) { if (e.at === undefined) throw e; P.showInfo(`Not ${what}: the quote on line ${state.doc.lineAt(lines.start + e.at).number} is never closed.`); return null; }
  // Without a selection, ordinary text around the caret isn't taken for CSV.
  if (!rows.length || (note && main.empty && !(lines.code ? rows[0].length > 1 : looksLikeCsv(lines.text)))) { selectFirst(`CSV you want to ${verb}`); return null; }
  return { lines, rows };
}

async function cmdCsvToTable() {
  const tab = cur(), v = ev(), csv = csvHere('converted', 'convert');
  if (csv) await placeMade(tab, v, csv.lines, 'md', rowsToTable(csv.rows) + '\n');
}
async function cmdCsvToJson() {
  const tab = cur(), v = ev(), csv = csvHere('converted', 'convert');
  if (csv) await placeMade(tab, v, csv.lines, 'json', rowsToJson(csv.rows));
}

/**
 * Runs `make` on the JSON to work on: what's selected, what textHere() gives in a note, or the whole file.
 * Returns { lines, made }, or null after saying why not. A mistake in it gets the caret.
 */
function withJson(what, verb, make) {
  const tab = cur(), v = ev(), { state } = v, { main } = state.selection;
  if (!tab || tab.binary) return null;
  const lines = !main.empty || L.isMarkdown(tab.lang) ? textHere(state, true) : { from: 0, to: state.doc.length, text: state.doc.toString(), start: 0 };
  if (lines.text.length > TOOL_MAX) { P.showInfo('This is too large to be ' + what + '.'); return null; }
  if (!isJson(tab.lang) && !/^\s*(?:[[{]|\/[/*])/.test(lines.text)) { selectFirst(`JSON you want to ${verb}`); return null; }
  try { return { lines, made: make(lines.text, main.head - lines.start) }; }
  catch (e) {
    if (e.tooLarge) { P.showInfo(e.message + '.'); return null; }
    if (e.at === undefined) throw e;
    const at = state.doc.lineAt(Math.min(lines.start + e.at, state.doc.length));
    showMistake(v, { line: at.number, column: lines.start + e.at - at.from + 1, message: e.message });
    flash(`Not ${what}: there’s a mistake on line ${v.state.doc.lineAt(v.state.selection.main.head).number}`);
    return null;
  }
}

async function cmdJsonTo(ext, write) {
  const tab = cur(), v = ev(), json = withJson('converted', 'convert', jsonToRows);
  if (!json) return;
  if (!json.made.length) { await P.showInfo('There’s nothing in this JSON to convert.'); return; }
  await placeMade(tab, v, json.lines, ext, write(json.made));
}
const cmdJsonToTable = () => cmdJsonTo('md', (rows) => rowsToTable(rows) + '\n');
const cmdJsonToCsv = () => cmdJsonTo('csv', rowsToCsv);

/** Puts changed JSON in place of what it was, and selects it again if it was selected. */
function putJson(v, { text, start }, made) {
  const { main } = v.state.selection;
  v.dispatch({ changes: { from: start, to: start + text.length, insert: made }, effects: clearMistake(), scrollIntoView: true, userEvent: 'input.json',
    selection: main.empty ? { anchor: Math.min(main.head, start + made.length) } : { anchor: start, head: start + made.length } });
  v.focus();
}

function cmdMinifyJson() {
  if (cur()?.readOnly) { flash('This file is read-only'); return; }
  const v = ev(), json = withJson('minified', 'minify', minifyJson);
  if (!json) return;
  const { lines, made: { text, comments } } = json, made = text + (/\n\s*$/.test(lines.text) ? '\n' : '');
  if (made === lines.text) { flash('This is minified already'); return; }
  putJson(v, lines, made);
  flash(comments ? `Minified, without ${comments === 1 ? 'the comment' : `the ${comments} comments`}` : 'Minified');
}

/** Opens the sort window. `sort` gives whether anything changed; it isn't run if the text changed meanwhile. */
function askSort(title, targets, first, sort) {
  const tab = cur(), v = ev(), { doc } = v.state;
  openSortWindow(title, targets, first, (target, how) => {
    if (tabOfView(v) !== tab || !v.state.doc.eq(doc)) { P.showInfo('The file changed meanwhile, so it wasn’t sorted.'); return; }
    flash(sort(v, target, how) ? 'Sorted' : 'This is in that order already');
    v.focus();
  });
}

/** Sorts the rows of the table or CSV that's selected or at the caret. */
function cmdSortRows() {
  const tab = cur(), v = ev(), { state } = v;
  if (!tab || tab.binary) return;
  if (tab.readOnly) { flash('This file is read-only'); return; }
  const at = mayHoldCsv(tab) && !/\.(csv|tsv)$/i.test(tab.name) ? tablePlace(state) : -1;
  let found = at < 0 ? null : rowsOfTable(state, at);
  if (!found) {
    const csv = csvHere('sorted', 'sort');
    if (!csv) return;
    if (csv.rows[0].length < 2 && !/\.(csv|tsv)$/i.test(tab.name)) { selectFirst('table or CSV you want to sort'); return; }
    found = rowsOfCsv(state, csv.rows, csv.lines.start);
  }
  if (found.rows.length < 2) { P.showInfo('There are no rows to sort here.'); return; }
  askSort('Sort Rows', [found], 0, (view, { places }, { order, header }) => {
    const edit = order.length && reorder(view.state, header ? places.slice(1) : places, order);
    if (edit) view.dispatch(edit);
    return !!edit;
  });
}

/** Sorts JSON: a list in it by what its objects have, or the names in its objects. */
function cmdSortJson() {
  if (cur()?.readOnly) { flash('This file is read-only'); return; }
  const json = withJson('sorted', 'sort', jsonLists);
  if (!json) return;
  const { lines, made: { lists, here, objects } } = json, targets = [];
  const rowsOf = (l) => { try { const rows = l.rows(); return rows.length ? rows : [['Nothing to sort by']]; } catch (e) { if (!e.tooLarge) throw e; return [['Too many columns to sort by']]; } };
  for (const l of lists) targets.push({ label: `${l.path === '$' ? 'The whole list' : `The list ${l.path.slice(l.path[1] === '.' ? 2 : 1)}`} (${l.count} items)`, get rows() { return rowsOf(l); }, get col() { return l.col(); }, header: true, sorted: l.sorted });
  if (objects) targets.push({ label: 'The names in objects', keys: true });
  if (!targets.length) { P.showInfo('There’s nothing to sort in this JSON.'); return; }
  const whole = lists.findIndex((l) => l.path === '$');
  askSort('Sort JSON', targets, here >= 0 ? here : whole >= 0 ? whole : targets.length - 1, (view, target, how) => {
    const made = target.keys ? sortJsonKeys(lines.text, how) : target.sorted(how.order);
    if (made === lines.text) return false;
    putJson(view, lines, made);
    return true;
  });
}

async function copyJsonPath(state, pos) {
  const path = jsonPathAt(state.doc.toString(), pos);
  try { await navigator.clipboard.writeText(path); flash('Copied ' + path); }
  catch { flash('Could not copy the path'); }
}
const cmdCopyJsonPath = () => copyJsonPath(ev().state, ev().state.selection.main.head);

// ---------------------------------------------------------------- YAML

const YAML_MAX = 2e7; // characters
const TEMPLATE = 'This looks like a template (Helm or Jinja), which can’t be read as YAML';

/** Marks what's wrong in `doc`, shown in `v`, and goes to the first that keeps it from being read. False if nothing does. */
async function yamlMistakes(v, doc, what) {
  const { mistakes, template } = await yamlJob('check', doc.toString());
  if (template) { flash(TEMPLATE); return true; }
  const n = mistakes.findIndex((m) => m.stops);
  if (n < 0 || !v.state.doc.eq(doc)) return false;
  setMistakes(v, mistakes);
  const m = mistakesIn(v.state)[n];
  goToMistake(v, m);
  flash(`${what}: there’s a mistake on line ${doc.lineAt(m.from).number}`);
  return true;
}

async function cmdYamlCheck() {
  const tab = cur(), v = ev();
  if (!tab || !L.isYaml(tab.lang)) { flash('This isn’t a YAML file'); return; }
  const { doc } = v.state;
  if (doc.length > YAML_MAX) { flash('This file is too large to check'); return; }
  flash('Checking…');
  const { mistakes, template } = await yamlJob('check', doc.toString());
  if (tabOfView(v) !== tab || !v.state.doc.eq(doc)) { flash('The file changed meanwhile, so it wasn’t checked'); return; }
  setMistakes(v, mistakes);
  if (template) flash(TEMPLATE);
  else if (!mistakes.length) flash('No mistakes found in this YAML');
  else { goToMistake(v, mistakesIn(v.state)[0]); flash(mistakes.length === 1 ? '1 mistake' : `${mistakes.length} mistakes`); }
}

/** To the next marked mistake after the caret, and from the last back to the first. */
function nextMistake() {
  const v = ev(), list = mistakesIn(v.state), { head } = v.state.selection.main;
  if (list.length) goToMistake(v, list.find((m) => m.from > head) ?? list[0]);
}

async function cmdYamlFix() {
  const tab = cur(), v = ev();
  if (!tab || !L.isYaml(tab.lang)) { flash('This isn’t a YAML file'); return; }
  if (tab.readOnly) { flash('This file is read-only'); return; }
  const { doc } = v.state, was = doc.toString();
  if (doc.length > YAML_MAX) { flash('This file is too large to check'); return; }
  flash('Checking…');
  const { text, left, template } = await yamlJob('fixSpacing', was);
  if (tabOfView(v) !== tab || !v.state.doc.eq(doc)) { flash('The file changed meanwhile, so it wasn’t changed here'); return; }
  if (template) { flash(TEMPLATE); return; }
  const changes = changesBetween(was, text);
  if (changes.length) v.dispatch({ changes, userEvent: 'input.fix' });
  if (v.state.doc.toString() !== text) { flash('Some of the lines to fix are hidden: show them first'); return; }
  const { mistakes } = left ? await yamlJob('check', text) : { mistakes: [] };
  if (v.state.doc.toString() === text) {
    setMistakes(v, mistakes);
    if (left) goToMistake(v, mistakesIn(v.state)[0]);
  }
  const rest = left ? `${left} ${left === 1 ? 'mistake needs' : 'mistakes need'} a look` : '';
  flash(changes.length ? 'Spacing fixed' + (rest && `; ${rest}`) : rest ? `Nothing to fix by itself; ${rest}` : 'The spacing is fine');
}

/** YAML to JSON: a file, the selected lines, or the code block the caret is in. */
async function cmdYamlToJson() {
  const tab = cur(), v = ev(), { state } = v;
  if (!tab || tab.binary) return;
  const note = L.isMarkdown(tab.lang), { main } = state.selection;
  const place = note || !main.empty ? textHere(state) : { from: 0, to: state.doc.length, text: state.doc.toString(), start: 0 };
  const { text, start: from } = place;
  // Nearly any text can be read as YAML, so the lines around the caret aren't taken for it.
  if (note && main.empty && !place.code) { await selectFirst('YAML you want to convert'); return; }
  if (text.length > YAML_MAX) { flash('This is too large to convert'); return; }
  const { json, mistakes, template, documents, plain } = await yamlJob('toJson', text);
  if (template) { flash(TEMPLATE); return; }
  if (tabOfView(v) !== tab || !v.state.doc.eq(state.doc)) { flash('The file changed meanwhile, so it wasn’t converted'); return; }
  if (note && plain) { await selectFirst('YAML you want to convert'); return; }
  if (mistakes) {
    const move = (m) => ({ ...m, from: m.from + from, to: m.to + from, fixes: m.fixes.map((f) => ({ ...f, changes: f.changes.map((c) => ({ ...c, from: c.from + from, to: c.to + from })) })) });
    setMistakes(v, mistakes.map(move));
    const [m] = mistakesIn(v.state);
    goToMistake(v, m);
    flash(`Not converted: there’s a mistake on line ${state.doc.lineAt(m.from).number}`);
    return;
  }
  if (!documents) { flash('There’s no YAML here to convert'); return; }
  await placeMade(tab, v, place, 'json', json);
  if (documents > 1) flash(`Converted ${documents} documents into one list`);
}

async function cmdJsonToYaml() {
  const tab = cur(), v = ev(), { doc } = v.state;
  const json = withJson('converted', 'convert', (text) => { parseJson(text); return text; });
  if (!json) return;
  const yaml = await yamlJob('toYaml', json.made);
  if (tabOfView(v) !== tab || !v.state.doc.eq(doc)) { flash('The file changed meanwhile, so it wasn’t converted'); return; }
  await placeMade(tab, v, json.lines, 'yaml', yaml);
}

// ---------------------------------------------------------------- commands

const commands = {
  'file.new': () => newTab(),
  'file.newWindow': () => P.openWindow({}),
  'file.closeWindow': () => P.closeWindow(),
  'file.open': cmdOpen,
  'file.save': () => save(cur()),
  'file.saveAs': () => save(cur(), { as: true }),
  'file.saveAll': saveAll,
  'file.saveToVault': () => save(cur(), { toVault: true }),
  'file.close': () => closeTab(cur(), pane),
  'file.closeOthers': () => closeOthers(),
  'file.closedWindows': showClosedWindows,
  'file.print': cmdPrint,
  'file.exportPdf': cmdExportPdf,
  'file.exportHtml': cmdExportHtml,
  'file.exportWord': cmdExportWord,
  'file.history': showVersionHistory,
  'file.backup': () => backupNow(),
  'file.lockSecure': () => lockSecure(),
  'file.newCanvas': () => newCanvas(),
  'file.backupSettings': openBackupSettings,
  'file.browseServer': () => (settings.backup?.host ? browseServer() : openBackupSettings()),
  'file.compare': compareWithSaved,
  'file.clearRecent': () => { settings.recent = []; scheduleSettings(); },
  'settings.prefs': () => showPreferences(),
  'settings.remoteVault': () => showPreferences('vault/1'),
  'settings.toolbar': () => configureToolbar(settings.toolbar, toolbarCommands(), (list) => setSetting('toolbar', list)),
  'settings.spell': () => setSetting('spell', !settings.spell),
  'settings.keepHistory': () => setSetting('historyEnabled', !settings.historyEnabled),
  'theme.edit': editTheme,
  'settings.theme': showThemeWindow,
  'theme.new': newTheme,
  'mdstyle.edit': editMdStyle,
  'file.exit': exitAll,
  'edit.undo': () => { undo(ev()); ev().focus(); },
  'edit.redo': () => { redo(ev()); ev().focus(); },
  'edit.cut': () => clip('cut'),
  'edit.copy': () => clip('copy'),
  'edit.paste': () => clip('paste'),
  'edit.pastePlain': () => clip('pastePlain'),
  'edit.selectAll': () => { selectAll(ev()); ev().focus(); },
  'edit.columnEditor': () => openColumnEditor(ev(), modal),
  'edit.addWord': () => addWord(wordAt((cellView(ev()) || ev()).state)),
  'edit.blockMode': () => setBlockMode(!isBlockMode()),
  'edit.overwrite': () => { setOverwrite(!isOverwrite()); ev().focus(); },
  'view.minimap': toggleMinimap,
  'edit.addNext': () => { selectNextOccurrence(ev()); ev().focus(); },
  'edit.selectAllMatches': () => { const v = ev(); const m = v.state.selection.main; if (v.state.selection.ranges.length > 1) v.dispatch({ selection: { anchor: m.anchor, head: m.head } }); selectSelectionMatches(v); v.focus(); },
  'edit.singleCursor': () => { const v = ev(); v.dispatch({ selection: { anchor: v.state.selection.main.head } }); v.focus(); },
  'search.find': () => openSearch('find'),
  'search.replace': () => openSearch('replace'),
  'search.filter': () => openSearch('filter'),
  'search.gotoLine': () => gotoLine(ev()),
  'search.inFiles': () => { const v = ev(); const r = v.state.selection.main; setSetting('side', true); setSetting('sideTab', 'search'); focusFindInFiles(v.state.sliceDoc(r.from, r.to)); },
  'view.split': () => (isSplit() ? closeSplit() : openSplit(cur())),
  'view.palette': showPalette,
  'note.switch': () => NU.quickSwitcher(),
  'macro.record': () => MAC.toggleRecording(),
  'macro.play': () => { MAC.play(); },
  'macro.runMany': () => runMacroDialog(),
  'macro.save': () => saveMacro(),
  'file.compareWith': () => compareWith(),
  'file.openDiff': () => openDiff(),
  'view.focus': () => setSetting('focusMode', !settings.focusMode),
  'view.typewriter': () => setSetting('typewriterMode', !settings.typewriterMode),
  ...Object.fromEntries(['insert', 'format', 'rowAbove', 'rowBelow', 'colLeft', 'colRight', 'deleteRow', 'deleteCol'].map((k) => ['table.' + k, () => { tableCommands[k](ev()); ev().focus(); }])),
  ...Object.fromEntries([['alignLeft', 'l'], ['alignCentre', 'c'], ['alignRight', 'r']].map(([k, to]) => ['table.' + k, () => { tableCommands.align(ev(), to); ev().focus(); }])),
  'table.toCsv': () => cmdTableTo('csv', rowsToCsv),
  'table.toJson': () => cmdTableTo('json', rowsToJson),
  'csv.toTable': cmdCsvToTable,
  'csv.toJson': cmdCsvToJson,
  'json.toTable': cmdJsonToTable,
  'json.toCsv': cmdJsonToCsv,
  'json.minify': cmdMinifyJson,
  'json.copyPath': cmdCopyJsonPath,
  'yaml.toJson': cmdYamlToJson,
  'json.toYaml': cmdJsonToYaml,
  'yaml.check': cmdYamlCheck,
  'yaml.fix': cmdYamlFix,
  'yaml.next': nextMistake,
  'sort.rows': cmdSortRows,
  'sort.json': cmdSortJson,
  'note.today': () => NU.openDaily(),
  'note.prevDay': () => NU.openDailyBeside(-1),
  'note.nextDay': () => NU.openDailyBeside(1),
  'note.fromTemplate': () => NU.newFromTemplate(),
  'note.insertTemplate': () => NU.insertTemplate(),
  'file.saveTemplate': () => NU.saveAsTemplate(),
  'nav.back': () => LK.goBack(),
  'nav.forward': () => LK.goForward(),
  'settings.templates': () => NU.openTemplatesWindow(),
  'side.tags': () => { setSetting('side', true); setSetting('sideTab', 'tags'); },
  'line.duplicate': () => { copyLineDown(ev()); ev().focus(); },
  'line.deleteLine': () => { deleteLine(ev()); ev().focus(); },
  'line.moveUp': () => { moveLineUp(ev()); ev().focus(); },
  'line.moveDown': () => { moveLineDown(ev()); ev().focus(); },
  ...Object.fromEntries(Object.keys(lineTools).map((k) => ['line.' + k, () => lineTools[k](ev())])),
  'view.zoomIn': () => zoom(10),
  'view.zoomOut': () => zoom(-10),
  'view.zoomReset': () => zoom(0),
  'view.wrap': () => setSetting('wrap', !settings.wrap),
  'view.whitespace': () => setSetting('whitespace', !settings.whitespace),
  'view.hideComments': toggleHiddenLines,
  'view.source': () => setMode('source'),
  'view.rendered': () => setMode('rendered'),
  'view.toggleMode': () => setMode(modeNow() === 'rendered' ? 'source' : 'rendered'),
  'view.sidebar': () => setSetting('side', !settings.side),
  'view.theme': () => setSetting('theme', settings.theme === 'light' ? 'dark' : 'light'),
  'view.nextTab': () => cycleTab(1),
  'view.prevTab': () => cycleTab(-1),
  'side.outline': () => { setSetting('side', true); setSetting('sideTab', 'outline'); },
  'side.vault': () => { setSetting('side', true); setSetting('sideTab', 'vault'); },
  'side.search': () => run('search.inFiles'),
  'vault.choose': chooseVault,
  'vault.refresh': refreshVault,
  'fmt.bold': () => wrapSelection('**'),
  'fmt.italic': () => wrapSelection('*'),
  'fmt.strike': () => wrapSelection('~~'),
  'fmt.sub': () => wrapSelection('~'),
  'fmt.sup': () => wrapSelection('^'),
  'fmt.code': () => wrapSelection('`'),
  'fmt.clear': () => { if (!formatSelection(cellView(ev()) || ev(), 'clear')) flash('Select the text to clear, in Rendered mode'); },
  'fmt.heading': () => cycleHeading(),
  'fmt.link': () => insertLink(),
  'fmt.list': toggleList,
  'fmt.task': () => linePrefix((t) => (/^\s*- \[[ xX]\]\s/.test(t) ? t.replace(/^(\s*)- \[[ xX]\]\s/, '$1') : t.replace(/^(\s*)(?:[-*+]\s+)?/, '$1- [ ] '))),
  'fmt.quote': () => linePrefix((t) => (/^>\s?/.test(t) ? t.replace(/^>\s?/, '') : '> ' + t)),
  'edit.beautify': cmdBeautify,
  'lang.menu': () => showLanguageMenu($('st-lang')),
  'help.open': async () => (await import('./help.js')).openHelp(),
  'file.encoding': showEncodingMenu,
  'format.eol': showEolMenu,
  'format.eolCrlf': () => setEol(cur(), 'CRLF'),
  'format.eolLf': () => setEol(cur(), 'LF'),
  'help.shortcuts': showShortcuts,
  'help.updates': () => checkForUpdates(false),
  'help.about': () => P.showInfo('ForgePad ' + __APP_VERSION__ + '\nA light, fast Markdown and code editor.\nTauri 2 + CodeMirror 6.\n\nVault: ' + (settings.vault || '(none)') + '\nSettings and themes: ' + configDir)
};

function run(name) {
  const fn = commands[name];
  if (fn) Promise.resolve(fn()).catch((e) => { console.error(e); P.showError(e?.message || e); });
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-cmd]');
  if (!b || b.closest('.popup')) return;
  // A toolbar button for something its menu has greyed out.
  const it = b.closest('.toolbar') && menuItems().find((x) => x.cmd === b.dataset.cmd);
  if (it?.disabled) { flash(`${b.getAttribute('aria-label')} can’t be used here`); return; }
  run(b.dataset.cmd);
});

// Global shortcuts that work no matter what has focus.
const shortcuts = {
  'F1': 'help.open',
  'C-S-o': 'note.switch', 'C-A-f': 'view.focus', 'C-S-r': 'macro.record', 'C-S- ': 'macro.play',
  'C-n': 'file.new', 'C-S-n': 'file.newWindow', 'C-S-w': 'file.closeWindow', 'C-t': 'file.new', 'C-o': 'file.open', 'C-s': 'file.save', 'C-A-s': 'file.saveAs', 'C-S-s': 'file.saveAll',
  'C-w': 'file.close', 'C-F4': 'file.close', 'C-p': 'file.print', 'C-S-e': 'file.exportPdf',
  'C-Tab': 'view.nextTab', 'C-S-Tab': 'view.prevTab', 'C-PageDown': 'view.nextTab', 'C-PageUp': 'view.prevTab',
  'C-/': 'view.toggleMode', 'C-S-l': 'view.sidebar', 'C-=': 'view.zoomIn', 'C-+': 'view.zoomIn', 'C-S-+': 'view.zoomIn',
  'C-,': 'settings.prefs', 'C--': 'view.zoomOut', 'C-0': 'view.zoomReset', 'A-z': 'view.wrap', 'A-c': 'edit.columnEditor', 'A-S-f': 'edit.beautify', 'C-S-b': 'edit.blockMode', 'C-A-d': 'edit.addNext', 'C-A-a': 'edit.selectAllMatches', 'C-S-f': 'search.inFiles', 'C-S-p': 'view.palette', 'C-\\': 'view.split', 'C-h': 'search.replace', 'C-g': 'search.gotoLine', 'C-S-v': 'edit.pastePlain',
  'A-ArrowLeft': 'nav.back', 'A-ArrowRight': 'nav.forward'
};
function shortcutKeys(e) {
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const id = (e.ctrlKey || e.metaKey ? 'C-' : '') + (e.altKey ? 'A-' : '') + (e.shiftKey ? 'S-' : '') + key;
  const name = shortcuts[id];
  if (name) { e.preventDefault(); e.stopPropagation(); closePopup(); run(name); return; }
  if (e.key === 'Escape' && !popup.hidden) { e.preventDefault(); e.stopPropagation(); const back = menuBack; closePopup(); back?.(); } // only the menu, not what's behind it
}
window.addEventListener('keydown', shortcutKeys, true);
initFloats({ settings, setSetting, isWindows: P.isWindows, keys: shortcutKeys });

// Mouse back / forward buttons walk the link history, like a browser.
window.addEventListener('mouseup', (e) => {
  if (e.button === 3) { e.preventDefault(); run('nav.back'); }
  else if (e.button === 4) { e.preventDefault(); run('nav.forward'); }
});

// ---------------------------------------------------------------- menus

// At most 16 to 18 items in a menu; more go in submenus.
const menus = {
  File: () => [
    ['New', 'file.new', 'Ctrl+N'], ['New Window', 'file.newWindow', 'Ctrl+Shift+N'], '-',
    ['New…', { sub: () => [['Canvas…', 'file.newCanvas', ''], ['Note from Template…', 'note.fromTemplate', ''], ['Daily Note', 'note.today', ''],
      ['Template…', 'file.saveTemplate', '', null, !cur() || !settings.vault]] }],
    ['Open…', 'file.open', 'Ctrl+O'], ['Open Diff…', 'file.openDiff', ''], ['Save', 'file.save', 'Ctrl+S'], ['Save As…', 'file.saveAs', 'Ctrl+Alt+S'],
    ['Save to Vault…', 'file.saveToVault', ''], ['Save All', 'file.saveAll', 'Ctrl+Shift+S'], '-',
    ['Export…', { sub: () => [['PDF…', 'file.exportPdf', 'Ctrl+Shift+E'], ['HTML…', 'file.exportHtml', ''], ['DOCX…', 'file.exportWord', '']] }],
    ['Print…', 'file.print', 'Ctrl+P'], '-',
    ['Recent files', { sub: recentItems }],
    ['Compare…', { sub: () => [['With Saved File', 'file.compare', '', null, !(cur()?.path && cur()?.dirty)], ['With Another File…', 'file.compareWith', '']] }], '-',
    ['Exit', 'file.exit', 'Alt+F4']
  ],
  Edit: [
    ['Undo', 'edit.undo', 'Ctrl+Z'], ['Redo', 'edit.redo', 'Ctrl+Y'], '-',
    ['Cut', 'edit.cut', 'Ctrl+X'], ['Copy', 'edit.copy', 'Ctrl+C'], ['Paste', 'edit.paste', 'Ctrl+V'], ['Paste as plain text', 'edit.pastePlain', 'Ctrl+Shift+V'], '-',
    ['Select All', 'edit.selectAll', 'Ctrl+A'], '-',
    ['Insert Template…', 'note.insertTemplate', ''], '-',
    ['Line operations', { sub: () => lineMenu.map((x) => (x === '-' ? x : [x[0], 'line.' + x[1], x[2] || ''])) }],
    ['Convert case', { sub: () => caseMenu.map((x) => [x[0], 'line.' + x[1], x[2] || '']) }], '-',
    ['Block selection mode', 'edit.blockMode', 'Ctrl+Shift+B', isBlockMode()],
    ['Overwrite mode', 'edit.overwrite', 'Insert', isOverwrite()],
    ['Column Editor…', 'edit.columnEditor', 'Alt+C'], '-',
    ['Add Word to Dictionary', 'edit.addWord', ''], '-',
    ['Multi-edit: add next occurrence', 'edit.addNext', 'Ctrl+Alt+D'],
    ['Multi-edit: select all occurrences', 'edit.selectAllMatches', 'Ctrl+Alt+A'],
    ['Multi-edit: back to one caret', 'edit.singleCursor', 'Esc'],
    ['Ctrl+click adds a caret; Ctrl+drag adds a selection', () => {}, '', null, true]
  ],
  Search: [['Find…', 'search.find', 'Ctrl+F'], ['Replace…', 'search.replace', 'Ctrl+H'], ['Multi Filter…', 'search.filter', ''], ['Find in Files…', 'search.inFiles', 'Ctrl+Shift+F'], ['Go to Line…', 'search.gotoLine', 'Ctrl+G'], '-',
    ['Back', 'nav.back', 'Alt+←'], ['Forward', 'nav.forward', 'Alt+→'], '-',
    ['Command palette…', 'view.palette', 'Ctrl+Shift+P']],
  View: () => [
    ['Source mode', 'view.source', 'Ctrl+/', modeNow() !== 'rendered'], ['Rendered mode', 'view.rendered', 'Ctrl+/', modeNow() === 'rendered', !L.hasRendered(cur()?.lang)], '-',
    ['Split view', 'view.split', 'Ctrl+\\', isSplit()], ['Command palette…', 'view.palette', 'Ctrl+Shift+P'], '-',
    ['Side panel', 'view.sidebar', 'Ctrl+Shift+L', settings.side], ['Word wrap', 'view.wrap', 'Alt+Z', settings.wrap], ['Show whitespace', 'view.whitespace', '', settings.whitespace],
    ['Hide comments and empty lines', 'view.hideComments', '', !!cur() && isHiding(ev().state), !canHideLines(cur())], ['Minimap scrollbar', 'view.minimap', '', minimapShown()], '-',
    ['Focus mode (fade other paragraphs)', 'view.focus', 'Ctrl+Alt+F', settings.focusMode], ['Typewriter mode (keep the line centred)', 'view.typewriter', '', settings.typewriterMode], '-',
    ['Zoom in', 'view.zoomIn', 'Ctrl+='], ['Zoom out', 'view.zoomOut', 'Ctrl+-'], ['Reset zoom', 'view.zoomReset', 'Ctrl+0'], '-',
    ['Next tab', 'view.nextTab', 'Ctrl+Tab'], ['Previous tab', 'view.prevTab', 'Ctrl+Shift+Tab']
  ],
  Format: () => {
    const off = !L.isMarkdown(cur()?.lang);
    return [['Bold', 'fmt.bold', 'Ctrl+B', false, off], ['Italic', 'fmt.italic', 'Ctrl+I', false, off], ['Strikethrough', 'fmt.strike', 'Ctrl+Shift+X', false, off],
      ['Subscript', 'fmt.sub', '', false, off], ['Superscript', 'fmt.sup', '', false, off],
      ['Inline code', 'fmt.code', 'Ctrl+`', false, off], ['Link', 'fmt.link', 'Ctrl+K', false, off], ['Clear formatting', 'fmt.clear', '', false, off], '-',
      ['Heading level', 'fmt.heading', 'Ctrl+Shift+H', false, off], ['Bulleted list', 'fmt.list', '', false, off], ['Task list', 'fmt.task', '', false, off], ['Quote', 'fmt.quote', '', false, off], '-',
      ['Table', { sub: () => {
        const t = !off && inTable(ev().state);
        const c = (name, label, keys = '', needs = true) => [label, 'table.' + name, keys, null, off || (needs && !t)];
        return [c('insert', 'Insert table', '', false), '-', c('format', 'Tidy table (line up columns)', 'Tab'),
          c('rowAbove', 'Add row above'), c('rowBelow', 'Add row below', 'Enter at row end'), c('colLeft', 'Add column left'), c('colRight', 'Add column right'), '-',
          c('deleteRow', 'Delete row'), c('deleteCol', 'Delete column'), '-',
          c('alignLeft', 'Align column left'), c('alignCentre', 'Align column centre'), c('alignRight', 'Align column right'), '-',
          ...tableCsvItems(),
          ['Tab and Shift+Tab move between cells', () => {}, '', null, true]];
      } }], '-',
      ['Line endings', { sub: eolItems }],
      ['Beautify', 'edit.beautify', 'Shift+Alt+F', null, !canBeautify(cur()?.lang) || cur().readOnly]];
  },
  Tools: () => {
    const t = cur(), text = t && !t.binary && !L.isCanvas(t.lang), fixed = !text || t.readOnly;
    // In a note all of Convert can be chosen: without something to convert, it says what to select.
    const note = text && L.isMarkdown(t.lang), table = text && inTable(ev().state), csv = text && !table, json = text && mayHoldJson(t), yaml = text && L.isYaml(t.lang);
    return [
      ['Convert', { sub: () => [
        ['Table to CSV', 'table.toCsv', '', null, !table && !note], ['Table to JSON', 'table.toJson', '', null, !table && !note], '-',
        ['CSV to table', 'csv.toTable', '', null, !csv && !note], ['CSV to JSON', 'csv.toJson', '', null, !csv && !note], '-',
        ['JSON to table', 'json.toTable', '', null, !json], ['JSON to CSV', 'json.toCsv', '', null, !json], '-',
        ['JSON to YAML', 'json.toYaml', '', null, !json], ['YAML to JSON', 'yaml.toJson', '', null, !text || !(yaml || note || !ev().state.selection.main.empty)]] }],
      ['Sort', { sub: () => [
        ['Table or CSV rows…', 'sort.rows', '', null, fixed || !(table || mayHoldCsv(t))],
        ['JSON…', 'sort.json', '', null, fixed || !json]] }], '-',
      ['Minify JSON', 'json.minify', '', null, fixed || !json],
      ['Copy JSON path', 'json.copyPath', '', null, !text || !isJson(t.lang)], '-',
      ['Check YAML', 'yaml.check', '', null, !yaml],
      ['Fix YAML spacing', 'yaml.fix', '', null, fixed || !yaml]
    ];
  },

  Language: () => languageItems(),
  Macro: () => {
    const saved = settings.macros || [];
    return [
      [MAC.isRecording() ? 'Stop recording' : 'Start recording', 'macro.record', 'Ctrl+Shift+R', MAC.isRecording()],
      ['Play back', 'macro.play', 'Ctrl+Shift+Space', null, !MAC.lastMacro()],
      ['Run a macro multiple times…', 'macro.runMany', '', null, !MAC.lastMacro() && !saved.length],
      ['Save current recorded macro…', 'macro.save', '', null, !MAC.lastMacro()], '-',
      ...(saved.length ? saved.map((m) => [m.name, () => MAC.play(m.steps), '']) : [['No saved macros yet', () => {}, '', null, true]]),
      ...(saved.length ? ['-', ['Delete a saved macro', { sub: () => saved.map((m, i) => [m.name, async () => {
        if (!(await P.confirm(`Delete the macro “${m.name}”?`, 'Delete'))) return;
        settings.macros.splice(i, 1); scheduleSettings();
      }]) }]] : [])
    ];
  },
  Vault: () => [
    [settings.vault ? 'Change Vault Folder…' : 'Choose Vault Folder…', 'vault.choose', ''], ['Refresh Vault', 'vault.refresh', '', null, !settings.vault], '-',
    ['Remote Vault…', 'file.browseServer', ''], ['Sync Now', 'file.backup', ''], '-',
    ['Version History…', 'file.history', '', null, !cur()?.path], ['Lock Secure Folders', 'file.lockSecure', '', null, !SEC.isUnlocked()]
  ],
  Settings: () => [
    ['Preferences…', 'settings.prefs', 'Ctrl+,'], ['Configure Toolbar…', 'settings.toolbar', ''], '-',
    ['Spell check', 'settings.spell', '', settings.spell],
    ['Keep version history', 'settings.keepHistory', '', settings.historyEnabled],
    // Not a switch: shows whether sync is on (#11). Opens Preferences › Vault › Remote Vault.
    [syncActive() ? 'Remote Sync: on' : 'Remote Sync: off', 'settings.remoteVault', '', syncActive()]
  ],
  Help: [['ForgePad Help', 'help.open', 'F1'], '-', ['Keyboard shortcuts', 'help.shortcuts', ''], ['Check for Updates…', 'help.updates', ''], ['About ForgePad', 'help.about', '']]
};

/** Commands without a menu item: keys, a tab's right-click menu, the toolbar and the command palette have them. */
const NOT_IN_MENUS = [
  ['Open Note by Name…', 'note.switch', 'Ctrl+Shift+O'], ['Close Tab', 'file.close', 'Ctrl+W'], ['Close Other Tabs', 'file.closeOthers', ''],
  ['Close Window', 'file.closeWindow', 'Ctrl+Shift+W'], ['Recently Closed Windows…', 'file.closedWindows', ''],
  ['Encoding…', 'file.encoding', '']
];

/** In Format › Table and in Tools › Convert. */
const tableCsvItems = () => [
  ['Convert table to CSV', 'table.toCsv', '', null, !cur() || !inTable(ev().state)],
  ['Convert CSV to table', 'csv.toTable', '', null, !cur() || cur().binary || L.isCanvas(cur().lang)]
];

function languageItems() {
  const t = cur();
  const core = ['md', 'txt', 'js', 'ts', 'php', 'sh'].map((id) => [L.displayName(id), () => t && setLanguage(t, id), '', t?.lang === id]);
  const extra = (names) => names.map((n) => [n, () => t && setLanguage(t, 'x:' + n), '', t?.lang === 'x:' + n]);
  return [...core, '-', ...extra(L.menuExtras), '-', ['Other…', { sub: () => extra(L.menuOthers) }]];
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

let subPopup = null;

function fillPopup(el, items) {
  el.innerHTML = '';
  el.setAttribute('role', 'menu');
  el.classList.toggle('icons', items.some((it) => it[5] || (typeof it[1] === 'string' && icon(it[1]))));
  for (const it of items) {
    if (it === '-') { el.appendChild(Object.assign(document.createElement('div'), { className: 'msep' })); continue; }
    const [label, cmd, keys, checked, disabled, swatch] = it;
    const b = document.createElement('button');
    b.className = 'mi' + (checked ? ' checked' : '');
    b.setAttribute('role', checked != null ? 'menuitemcheckbox' : 'menuitem');
    if (checked) b.setAttribute('aria-checked', 'true');
    b.disabled = !!disabled;
    b.innerHTML = '<span></span><span class="k"></span>';
    b.firstChild.textContent = label;
    const isSub = cmd && typeof cmd === 'object' && cmd.sub;
    if (isSub) {
      b.lastChild.textContent = '▸';
      b.lastChild.className = 'k arrow';
      b.setAttribute('aria-haspopup', 'menu');
      const open = async () => { const list = await cmd.sub(); if (b.isConnected) openSub(b, list); };
      b.addEventListener('mouseenter', open);
      b.addEventListener('click', open);
      b.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight') { e.preventDefault(); open(); subPopup?.querySelector('.mi:not(:disabled)')?.focus(); } });
    } else {
      b.lastChild.textContent = keys || '';
      b.addEventListener('click', () => { closePopup(); typeof cmd === 'function' ? cmd() : run(cmd); });
      if (el === popup) b.addEventListener('mouseenter', closeSub);
    }
    if (typeof cmd === 'string') b.insertAdjacentHTML('beforeend', icon(cmd));
    if (swatch) b.insertAdjacentHTML('beforeend', `<svg class="swatch" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3" fill="${swatch}"/></svg>`);
    el.appendChild(b);
  }
}

function place(el, r, { above = false, side = false } = {}) {
  const h = el.offsetHeight, w = el.offsetWidth;
  if (side) {
    el.style.left = (r.right + w + 4 > innerWidth ? Math.max(8, r.left - w - 4) : r.right + 2) + 'px';
    el.style.top = Math.max(8, Math.min(r.top - 6, innerHeight - h - 8)) + 'px';
  } else {
    el.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px';
    el.style.top = (above || r.bottom + h > innerHeight - 8 ? Math.max(8, r.top - h - 4) : r.bottom + 4) + 'px';
  }
}

function showPopup(items, anchor, opts = {}) {
  closeSub();
  fillPopup(popup, items);
  popup.hidden = false;
  place(popup, anchor.getBoundingClientRect(), opts);
}

function openSub(item, items) {
  closeSub();
  subPopup = document.createElement('div');
  subPopup.className = 'popup';
  fillPopup(subPopup, items.length ? items : [['Nothing here yet', () => {}, '', null, true]]);
  subPopup.addEventListener('keydown', (e) => {
    const list = [...subPopup.querySelectorAll('.mi:not(:disabled)')];
    const i = list.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length]?.focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length]?.focus(); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); closeSub(); item.focus(); }
  });
  document.body.appendChild(subPopup);
  place(subPopup, item.getBoundingClientRect(), { side: true });
}

function closeSub() { subPopup?.remove(); subPopup = null; }

window.addEventListener('fp-flash', (e) => flash(e.detail));
// A web picture was loaded by clicking it.
window.addEventListener('fp-redraw', () => { for (const v of views()) v.dispatch({}); });
// Menus opened from inside the editor (the handles of a table).
// With `back`, the menu was opened by keyboard: it takes the focus, and Esc hands it back.
let menuBack = null;
window.addEventListener('fp-menu', (e) => {
  showPopup(e.detail.items, e.detail.anchor);
  menuBack = e.detail.back;
  if (menuBack) popup.querySelector('.mi:not(:disabled)')?.focus();
});
popup.addEventListener('mousedown', (e) => e.preventDefault()); // the editor keeps the focus

function closePopup() {
  closeSub();
  if (popup.hidden) return;
  popup.hidden = true;
  openMenuName = null;
  menuBack = null;
  menusEl.querySelectorAll('.mb.open').forEach((m) => m.classList.remove('open'));
}
document.addEventListener('mousedown', (e) => { if ((!popup.hidden || subPopup) && !e.target.closest('.popup') && !e.target.closest('.mb')) closePopup(); });
popup.addEventListener('keydown', (e) => {
  const items = [...popup.querySelectorAll('.mi:not(:disabled)')];
  const i = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length]?.focus(); }
  if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
});
window.addEventListener('blur', closePopup);
window.addEventListener('resize', closePopup);

function recentItems() {
  const items = settings.recent.map((p) => [P.baseName(p) + '  ·  ' + P.dirName(p), () => openPaths([p]), '', null, false]);
  return items.length ? [...items, '-', ['Clear recent files', 'file.clearRecent']] : [];
}

/** The closed windows, to pick one to bring back. */
async function showClosedWindows() {
  const items = await W.closedItems();
  if (!items.length) { flash('There are no recently closed windows'); return; }
  openPalette(items.filter((it) => it !== '-').map(([label, run]) => ({ label, run })), { placeholder: 'Reopen a closed window…', onClose: () => ev().focus() });
}

function addRecent(path) {
  if (!path || (settings.vault && P.inside(path, S.tempDir(settings.vault)))) return;
  settings.recent = [path, ...settings.recent.filter((p) => !samePath(p, path))].slice(0, Math.max(0, settings.recentLimit | 0));
  scheduleSettings();
}

/** The encodings to save the file in, over the status bar. The text stays as it is. */
function showEncodingMenu() {
  const t = cur();
  if (!t || t.binary || t.readOnly) { flash('The encoding can’t be changed here'); return; }
  showPopup([['Save this file as', () => {}, '', null, true], ...P.ENCODINGS.map((e) => [e, () => setEncoding(t, e), '', t.encoding === e])], $('st-enc'), { above: true });
}
function setEncoding(tab, encoding) {
  if (tab.encoding === encoding) return;
  tab.encoding = encoding;
  refreshDirty(tab);
  refreshChrome();
  scheduleSession();
}

const canSetEol = (t) => !!t && !t.binary && !t.readOnly;
/** The line endings to save the file with: in the Format menu, and over the status bar. */
function eolItems() {
  const t = cur();
  return [['Windows (CRLF)', 'format.eolCrlf', '', t?.eol === 'CRLF', !canSetEol(t)], ['Linux and macOS (LF)', 'format.eolLf', '', t?.eol === 'LF', !canSetEol(t)]];
}
function showEolMenu() {
  if (!canSetEol(cur())) { flash('The line endings can’t be changed here'); return; }
  showPopup([['Line endings of this file', () => {}, '', null, true], ...eolItems()], $('st-eol'), { above: true });
}
function setEol(tab, eol) {
  if (!canSetEol(tab)) { flash('The line endings can’t be changed here'); return; }
  if (tab.eol === eol) return;
  tab.eol = eol;
  refreshDirty(tab);
  refreshChrome();
  scheduleSession();
}

function showLanguageMenu(anchor) { showPopup(languageItems(), anchor, { above: true }); }

function showShortcuts() {
  const rows = [
    ['Ctrl+N / Ctrl+O / Ctrl+S', 'New, open, save'], ['Ctrl+W', 'Close tab'], ['Ctrl+Shift+N / Ctrl+Shift+W', 'New window, close window'], ['Ctrl+Tab', 'Next tab'], ['Ctrl+Shift+O', 'Open a note by name'], ['Ctrl+Shift+P', 'Command palette'],
    ['Ctrl+/', 'Toggle Source / Rendered'], ['Ctrl+Shift+L', 'Toggle side panel'], ['Ctrl+F / Ctrl+H', 'Find / Replace'],
    ['Ctrl+B / Ctrl+I / Ctrl+K', 'Bold, italic, link'], ['Ctrl+Shift+X', 'Strikethrough'], ['Ctrl+Shift+B', 'Block selection mode'], ['Insert', 'Overwrite mode'], ['Alt+drag / Alt+Shift+arrows', 'Column select'], ['Drag inside a block', 'Move it (Ctrl copies it)'], ['Ctrl+Alt+D / Ctrl+Alt+A', 'Add next / all occurrences'], ['Alt+C', 'Column Editor'], ['Shift+Alt+F', 'Beautify the file'], ['Ctrl+click', 'Add a caret'], ['Ctrl+mouse wheel', 'Zoom'], ['Ctrl+P', 'Print'], ['Ctrl+Shift+E', 'Export PDF'], ['Alt+Z', 'Word wrap'], ['Alt+T', 'Table toolbar and handles (in a cell)'], ['Shift+Enter', 'New line in a table cell'], ['Ctrl+Shift+V', 'Paste as plain text']
  ];
  showPopup(rows.map(([k, d]) => [d, () => {}, k]), $('menus'));
}

// ---------------------------------------------------------------- rendering chrome

let tabDrag = null; // a tab being dragged: { p, paint }

function renderTabs() {
  for (const p of panes) if (p.view) renderStrip(p);
  reportTabs();
}

function renderStrip(p) {
  const { tabsEl } = p;
  const show = (t) => activate(tabs.indexOf(t), { to: p });
  tabsEl.innerHTML = '';
  tabsIn(p).forEach((t) => {
    const b = document.createElement('div');
    b.className = 'tab' + (t === p.cur ? ' active' : '') + (t.dirty ? ' dirty' : '') + (isVaultFile(t.path) ? ' vault' : '');
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', t === p.cur ? 'true' : 'false');
    b.tabIndex = 0;
    const inVault = isVaultFile(t.path);
    if (inVault) attachFileTip(b, t.path, () => (t.dirty ? 'Unsaved changes' : ''));
    else b.title = t.path || t.name + (t.dirty ? ' (unsaved, kept between sessions)' : '');
    b.innerHTML = (inVault ? VAULT_ICON : '<span class="dot"></span>') + '<span class="nm"></span>' + (t.secure ? SEC.LOCK_ICON : '') + (t.readOnly ? '<span class="ro">read-only</span>' : '') + '<button class="x" aria-label="Close tab"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button><svg class="mark" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 2.5L8 8M2.5 7L3.5 8"/></svg>';
    b.querySelector('.nm').textContent = t.name;
    b.addEventListener('mousedown', (e) => {
      if (e.button === 1) { e.preventDefault(); closeTab(t, p); return; }
      if (e.target.closest('.x')) return;
      if (e.button !== 0) return;
      e.preventDefault(); // or dragging the tab over the note would select its text
      show(t);
    });
    b.querySelector('.x').addEventListener('click', (e) => { e.stopPropagation(); closeTab(t, p); });
    b.addEventListener('keydown', (e) => { if (e.key === 'Enter') show(t); });
    b.addEventListener('contextmenu', async (e) => {
      e.preventDefault();
      const others = await P.otherWindows();
      const items = [
        ['Save', () => save(t), 'Ctrl+S'],
        ['Save to Vault…', () => save(t, { toVault: true })]
      ];
      if (t.path && O.get(t.path)) items.push(['Save to Original…', () => saveToOriginal(t.path)]);
      if (settings.historyEnabled) items.push(['Open Previous Version', { sub: () => versionItems(t) }, '', null, !t.path]);
      if (!isSplit()) items.push(['Open in Split View', () => openSplit(t)]);
      else {
        items.push(['Move to Other Pane', () => moveToPane(t, p, otherPane(p))]);
        if (!t.twin && canTwin(t)) items.push(['Open in Both Panes', () => openSplit(t, true)]);
      }
      items.push(
        ['Open in New Window', () => W.toNewWindow(t), '', null, tabs.length < 2 || !W.canMove(t)]);
      if (others.length) items.push(['Move to Window', { sub: () => W.windowItems(t, others) }, '', null, !W.canMove(t)]);
      items.push('-', ['Close', () => closeTab(t, p)], ['Close others', () => closeOthers(t, p)], '-',
        ['Copy file path', () => t.path && navigator.clipboard.writeText(t.path).catch(() => {}), '', null, !t.path],
        ['Open containing folder', () => P.revealPath(t.path).catch((err) => P.showError(String(err))), '', null, !t.path]);
      showPopup(items, { getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY }) });
    });
    tabsEl.appendChild(b);
  });
  if (tabDrag?.p === p) tabDrag.paint(); // redrawn in the middle of a drag: put everything back where it was
  else tabsEl.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/** Puts a tab at place `to` among those of pane `p`. */
function orderTab(tab, to, p) {
  tabs.splice(tabs.indexOf(tab), 1);
  const list = tabsIn(p);
  tabs.splice(list[to] ? tabs.indexOf(list[to]) : list.length ? tabs.indexOf(list[list.length - 1]) + 1 : tabs.length, 0, tab);
}

/** Moves a tab to another place in its strip; the current tab stays current. */
function moveTab(tab, to, p) {
  if (!tabs.includes(tab) || tabsIn(p).indexOf(tab) === to) return;
  orderTab(tab, to, p);
  renderTabs();
  scheduleSession();
}

// Dragging a tab along the strip (#41). Pointer events, because on Windows the web page gets no
// drag and drop events: Tauri takes them all to report files dropped on the window. Pressing a
// tab redraws the strip, so the listeners are on the window, not on the tab.
//
// The tab follows the pointer and the others slide aside to leave a gap where it will land. Until
// it's dropped that is all done with transforms: the tabs' order and the page's layout don't change.
//
// Away from the strip the tab comes loose: let go there, it moves to the window under the pointer,
// or gets a window of its own (#45). On Linux the desktop takes over from there, with a picture of
// the tab's contents (tabdrag.rs); elsewhere its name follows the pointer. Let go over the other pane,
// or without a split over the right side of the note, it opens there (dropTab).
const inWindow = (e) => e.clientX >= 0 && e.clientY >= 0 && e.clientX < innerWidth && e.clientY < innerHeight;
const tabGap = document.createElement('div');
tabGap.className = 'tab-gap';
for (const p of panes) p.tabsEl.addEventListener('pointerdown', (e) => {
  const { tabsEl } = p;
  const el = e.target.closest('.tab');
  if (e.button !== 0 || !el || e.target.closest('.x')) return;
  const place = () => tabsIn(p).indexOf(tab);
  const tab = tabsIn(p)[[...tabsEl.querySelectorAll('.tab')].indexOf(el)];
  const x0 = e.clientX, y0 = e.clientY;
  let x = x0, scroll0 = 0, frame = 0, to = -1, left = 0, away = false, ghost = null, others = false, native = '', letGo = null, last = e;
  P.otherWindows().then((l) => { others = l.length > 0; });
  // offsetLeft, scrollLeft and transforms are all in the strip's own pixels, before the
  // interface size is applied; the pointer's are not.
  const scale = settings.uiSize / 9.75;
  const paint = () => {
    const els = [...tabsEl.querySelectorAll('.tab')], from = place(), me = els[from];
    if (!me) return stop();
    me.classList.toggle('away', away);
    if (away) {
      els.forEach((b) => { b.style.transform = ''; });
      me.classList.add('dragging');
      tabGap.remove();
      to = from;
      left = me.offsetLeft;
      return;
    }
    const width = me.offsetWidth, last = els[els.length - 1];
    left = me.offsetLeft + (x - x0) / scale + tabsEl.scrollLeft - scroll0;
    left = Math.max(0, Math.min(left, last.offsetLeft + last.offsetWidth - width));
    to = from;
    els.forEach((b, i) => {
      if (i === from) return;
      // A tab makes room once the dragged one's edge is past its middle.
      const middle = b.offsetLeft + b.offsetWidth / 2;
      const shift = i > from && left + width > middle ? -1 : i < from && left < middle ? 1 : 0;
      to -= shift;
      b.style.transform = shift ? `translateX(${shift * width}px)` : '';
    });
    me.classList.add('dragging');
    me.style.transform = `translateX(${left - me.offsetLeft}px)`;
    const there = els[to];
    tabGap.style.width = width + 'px';
    tabGap.style.left = (to > from ? there.offsetLeft + there.offsetWidth - width : there.offsetLeft) + 'px';
    if (!tabGap.isConnected) tabsEl.appendChild(tabGap);
  };
  // Held near an end of the strip, it scrolls to the tabs beyond.
  const scroll = () => {
    const r = tabsEl.getBoundingClientRect(), before = tabsEl.scrollLeft;
    if (away) { /* stays put */ }
    else if (x < r.left + 30) tabsEl.scrollLeft -= 8;
    else if (x > r.right - 30) tabsEl.scrollLeft += 8;
    if (tabsEl.scrollLeft !== before) paint();
    if (tabDrag) frame = requestAnimationFrame(scroll);
  };
  const move = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    last = ev;
    x = ev.clientX;
    if (!tabDrag) {
      if (Math.hypot(x - x0, ev.clientY - y0) < 4) return; // straight down counts too: that takes it out
      tabDrag = { p, paint };
      scroll0 = tabsEl.scrollLeft;
      tabsEl.classList.add('reordering');
      tabsEl.setPointerCapture(e.pointerId); // keeps the drag going outside the window
      frame = requestAnimationFrame(scroll);
    }
    const r = tabsEl.getBoundingClientRect();
    const at = { x, y: ev.clientY }, strip = isSplit() && placeInStrip(at);
    away = (tabs.length > 1 || others) && (isSplit() || W.canMove(tab))
      && (ev.clientY < r.top - 40 || ev.clientY > r.bottom + 40 || x < -60 || x > innerWidth + 60 || (strip && strip.p !== p));
    if (away && !native) carry();
    if (away && native === 'no' && !ghost) document.body.appendChild(ghost = Object.assign(document.createElement('div'), { className: 'drag-ghost', textContent: '↗ ' + tab.name }));
    if (!away) { ghost?.remove(); ghost = null; }
    if (ghost) ghost.style.transform = `translate(${x + 12}px, ${ev.clientY + 10}px)`;
    if (native !== 'yes') showDrop(away ? at : null, p);
    paint();
  };
  // The picture is taken of the page as it is now, so the name isn't shown until it's known to be needed.
  const carry = async () => {
    native = 'asked';
    // Set first: a tab let go at once can be dropped before the answer is here.
    carriedTab = {
      p,
      done: (end) => {
        stop();
        renderTabs();
        if (!tabs.includes(tab) || end.what === 'cancel') return;
        const missed = end.what === 'missed', own = end.label === P.ownLabel;
        const at = missed ? inWindow(last) && { x: last.clientX, y: last.clientY } : own && end;
        if (at && dropTab(tab, p, at)) return;
        if (missed) W.dropped(tab, inWindow(last)); else W.carried(tab, own ? {} : end);
      }
    };
    const on = await P.startTabDrag(tabPicture(tab));
    if (!tabDrag) return; // over already
    native = on ? 'yes' : 'no';
    if (on) { away = true; unhook(); paint(); return; }
    carriedTab = null;
    if (letGo) drop(letGo);
  };
  const stop = () => {
    ghost?.remove();
    showDrop(null);
    unhook();
    tabDrag = null;
    tabsEl.classList.remove('reordering');
  };
  const unhook = () => {
    cancelAnimationFrame(frame);
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', drop);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('keydown', key, true);
  };
  const finish = (at) => {
    if (!tabDrag) return stop();
    const seen = left - tabsEl.scrollLeft;
    stop();
    if (at === place()) renderTabs(); else moveTab(tab, at, p);
    // From where it was let go, it glides into its place.
    const me = tabsEl.querySelectorAll('.tab')[place()];
    if (!me || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const by = seen - (me.offsetLeft - tabsEl.scrollLeft), lift = { position: 'relative', zIndex: 1 };
    me.animate([{ ...lift, transform: `translateX(${by}px)` }, { ...lift, transform: 'none' }], { duration: 120, easing: 'ease-out' });
  };
  const drop = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    if (native === 'asked') { letGo = ev; return; } // carry() goes on from here
    if (!tabDrag || !away) { finish(to); return; }
    stop();
    renderTabs();
    if (inWindow(ev) && dropTab(tab, p, { x: ev.clientX, y: ev.clientY })) return;
    W.dropped(tab, inWindow(ev));
  };
  const cancel = () => { carriedTab = null; finish(place()); };
  const key = (ev) => {
    if (ev.key !== 'Escape' || !tabDrag) return;
    ev.preventDefault();
    ev.stopPropagation();
    cancel();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', drop);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('keydown', key, true);
});

/** What the picture of a dragged tab shows (tabdrag.rs): its document, in the theme's colours. */
function tabPicture(tab) {
  const r = pane.hostEl.getBoundingClientRect(), css = getComputedStyle(document.documentElement);
  const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const colour = (name) => {
    paint.fillStyle = css.getPropertyValue(name).trim();
    paint.fillRect(0, 0, 1, 1);
    return [...paint.getImageData(0, 0, 1, 1).data].slice(0, 3).map((n) => n / 255);
  };
  return { name: tab.name, x: r.left, y: r.top, w: r.width, h: r.height, bar: colour('--pn'), text: colour('--tx'), line: colour('--ac') };
}

let carriedTab = null; // the tab of this window that the desktop is carrying: { p, done(end) }
const dropLine = Object.assign(document.createElement('div'), { className: 'tab-drop' });
/** Shows where a tab held at a point would go: a line in a tab bar, or the part of the note it would open in. */
function showDrop(at, from = null) {
  const strip = placeInStrip(at), z = strip ? null : zoneAt(at);
  showZone(z && z.p !== from && (isSplit() || z.p === panes[1]) ? z : null);
  if (!strip) { dropLine.remove(); return; }
  const { tabsEl } = strip.p, els = tabsEl.querySelectorAll('.tab'), last = els[els.length - 1];
  dropLine.style.left = (strip.i < els.length ? els[strip.i].offsetLeft : last.offsetLeft + last.offsetWidth) - 1 + 'px';
  if (dropLine.parentNode !== tabsEl) tabsEl.appendChild(dropLine);
}
P.onTabDrag({
  // A tab, of this window or another, is held over this one.
  over(at) { showDrop(at, carriedTab?.p); },
  end(end) {
    showDrop(null);
    const c = carriedTab;
    carriedTab = null;
    c?.done(end);
  }
});

// The tab strip's own scroll bar, below the tabs (#21).
for (const { tabsEl, tabsBar: tabsSb } of panes) {
  const tabsThumb = tabsSb.querySelector('.tabs-sb-thumb');
  function paintTabsBar() {
    const { scrollWidth: sw, clientWidth: cw, scrollLeft: sl } = tabsEl;
    tabsSb.hidden = sw <= cw + 1;
    if (tabsSb.hidden) return;
    const w = Math.max(30, cw * cw / sw);
    tabsThumb.style.width = w + 'px';
    tabsThumb.style.left = (sw > cw ? sl / (sw - cw) * (cw - w) : 0) + 'px';
  }
  tabsEl.addEventListener('scroll', paintTabsBar);
  new ResizeObserver(paintTabsBar).observe(tabsEl);
  new MutationObserver(paintTabsBar).observe(tabsEl, { childList: true });
  // A plain mouse wheel over the tabs scrolls them sideways.
  tabsEl.addEventListener('wheel', (e) => {
    if (tabsEl.scrollWidth <= tabsEl.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    e.preventDefault();
    tabsEl.scrollLeft += e.deltaY;
  }, { passive: false });
  tabsSb.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const cw = tabsEl.clientWidth, sw = tabsEl.scrollWidth, w = tabsThumb.offsetWidth;
    const ratio = (sw - cw) / Math.max(1, cw - w);
    if (e.target !== tabsThumb) {
      // A click on the track pages toward it.
      const r = tabsThumb.getBoundingClientRect();
      tabsEl.scrollLeft += (e.clientX < r.left ? -1 : 1) * cw * 0.9;
      return;
    }
    const x0 = e.clientX, s0 = tabsEl.scrollLeft;
    tabsSb.classList.add('drag');
    tabsSb.setPointerCapture(e.pointerId);
    const move = (ev) => { tabsEl.scrollLeft = s0 + (ev.clientX - x0) * ratio; };
    const up = () => { tabsSb.classList.remove('drag'); tabsSb.removeEventListener('pointermove', move); tabsSb.removeEventListener('pointerup', up); tabsSb.removeEventListener('pointercancel', up); };
    tabsSb.addEventListener('pointermove', move);
    tabsSb.addEventListener('pointerup', up);
    tabsSb.addEventListener('pointercancel', up);
  });

  tabsEl.addEventListener('dblclick', (e) => { if (e.target === tabsEl) newTab(); });
}

function refreshTitle() {
  const t = cur();
  if (!t) return;
  P.setTitle((t.dirty ? '● ' : '') + t.name + (t.readOnly ? ' [read-only]' : '') + ' — ForgePad');
  $('title-hint').textContent = t.path || t.name + ' · not saved yet';
}

// ---------------------------------------------------------------- canvas board (.canvas)

/** Shows the board over a pane's editor when its tab is a canvas in Rendered mode. */
function syncCanvas(p) {
  const t = p.cur;
  const want = !!p.view && !!t && L.isCanvas(t.lang) && placeIn(t, p)?.mode === 'rendered';
  if (want && !p.canvas) {
    p.canvas = new CanvasView(p.hostEl, {
      getText: () => p.view.state.doc.toString(),
      setText: (text) => p.view.dispatch({ changes: { from: 0, to: p.view.state.doc.length, insert: text } }),
      undo: () => undo(p.view),
      redo: () => redo(p.view),
      vault: () => settings.vault,
      openPath: (path) => openPaths([path]),
      flash,
      ask: (title, value) => askName(title, value, 'OK')
    });
  }
  if (!p.canvas) return;
  if (want && p.canvas.tab !== t) { if (p.canvas.visible) p.canvas.hide(); p.canvas.show(t); }
  else if (!want && p.canvas.visible) p.canvas.hide();
}

async function newCanvas(dir = settings.vault) {
  if (!settings.vault) return;
  let name = await askName('New canvas', 'Untitled.canvas', 'Create');
  if (!name) return;
  if (badName(name)) { P.showError('A name can’t contain \\ / : * ? " < > |'); return; }
  if (!/\.canvas$/i.test(name)) name += '.canvas';
  const path = P.join(dir, name);
  if (await P.exists(path)) { P.showError(name + ' already exists in this folder.'); return; }
  try { await SEC.withUnlock(() => P.writeText(path, EMPTY_CANVAS)); } catch (e) { P.showError(String(e)); return; }
  settings.vaultOpen[dir] = true;
  await openPaths([path]);
  vaultChanged();
}

const toolbarEl = $('toolbar');
/** Commands that are on or off, shown on their buttons. */
const TOGGLES = {
  'view.wrap': () => settings.wrap, 'view.whitespace': () => settings.whitespace, 'view.sidebar': () => settings.side, 'view.minimap': minimapShown,
  'view.hideComments': () => !!view && isHiding(ev().state),
  'view.split': isSplit, 'view.focus': () => settings.focusMode, 'view.typewriter': () => settings.typewriterMode,
  'edit.blockMode': isBlockMode, 'edit.overwrite': isOverwrite, 'macro.record': () => MAC.isRecording(),
  'settings.spell': () => settings.spell, 'settings.keepHistory': () => settings.historyEnabled
};
function refreshToggles() {
  for (const b of document.querySelectorAll('.toolbar [data-cmd], .side-toggle')) {
    const on = TOGGLES[b.dataset.cmd];
    if (on) { b.classList.toggle('on', !!on()); b.setAttribute('aria-pressed', String(!!on())); }
  }
}

/** What can go on the toolbar: every command of the menus, and a few that are only buttons. */
function toolbarCommands() {
  const all = new Map();
  for (const { cmd, label, keys, menu } of menuItems()) if (typeof cmd === 'string' && !all.has(cmd)) all.set(cmd, { label, keys, group: menu });
  const also = (cmd, label, group, keys = '') => all.set(cmd, { label, keys: all.get(cmd)?.keys || keys, group });
  for (const [label, cmd, keys] of NOT_IN_MENUS) also(cmd, label, 'File', keys);
  // Short in their submenus, but a button needs the whole name.
  also('file.newCanvas', 'New Canvas', 'File');
  also('note.fromTemplate', 'New Note from Template', 'File');
  also('file.saveTemplate', 'Save as Template', 'File');
  also('file.exportPdf', 'Export as PDF', 'File');
  also('file.exportHtml', 'Export as HTML', 'File');
  also('file.exportWord', 'Export as Word (.docx)', 'File');
  also('file.compare', 'Compare with Saved File', 'File');
  also('file.compareWith', 'Compare with Another File', 'File');
  also('view.toggleMode', 'Source or Rendered', 'View', 'Ctrl+/');
  also('view.theme', 'Light or dark theme', 'View');
  also('file.backup', 'Sync with Remote Vault now', 'Vault');
  also('vault.choose', 'Change Vault Folder', 'Vault');
  also('format.eolCrlf', 'Windows line endings (CRLF)', 'Format');
  also('format.eolLf', 'Linux and macOS line endings (LF)', 'Format');
  // These menu labels change with what they'd do.
  also('macro.record', 'Record a macro', 'Macro');
  also('settings.remoteVault', 'Remote Sync settings', 'Settings');
  return all;
}
function renderToolbar() {
  drawToolbar(toolbarEl, settings.toolbar, toolbarCommands());
  showToolbarFor(toolbarEl, L.isMarkdown(cur()?.lang));
  refreshToggles();
}
toolbarEl.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  const b = e.target.closest('.ib'), items = [['Configure Toolbar…', 'settings.toolbar', '']];
  if (b) {
    items.unshift([`Remove “${b.getAttribute('aria-label')}”`, () => {
      const list = [...(settings.toolbar || DEFAULT_TOOLBAR)];
      list.splice(list.indexOf(b.dataset.cmd), 1);
      setSetting('toolbar', list);
    }, '']);
  }
  showPopup(items, { getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY }) });
});

/** The button that switches a pane between Source and Rendered: it shows what a click gives. */
function modeButton(b, mode, can = true) {
  const to = mode === 'rendered' ? 'source' : 'rendered', name = to === 'source' ? 'Show the source' : 'Show it rendered';
  b.innerHTML = icon('view.' + to);
  b.dataset.to = to;
  b.title = name + ' (Ctrl+/)';
  b.setAttribute('aria-label', name);
  b.disabled = !can;
}
/** Keeps the panes' buttons beside the minimap, whose width depends on the window's and is only known once it's drawn. */
const minimapSize = new ResizeObserver(() => placeTools(false));
function placeTools(watch = true) {
  if (watch) minimapSize.disconnect();
  for (const v of views()) {
    const gutter = v.dom.querySelector('.cm-minimap-gutter');
    if (watch && gutter) minimapSize.observe(gutter);
    v.requestMeasure({
      key: 'tools',
      read: () => { const s = v.scrollDOM, m = v.dom.querySelector('.cm-minimap-gutter'); return (m?.offsetWidth || 0) + s.offsetWidth - s.clientWidth; },
      write: (w) => v.dom.closest('.pane').style.setProperty('--tools-right', w + 'px')
    });
  }
}

function refreshChrome() {
  const t = cur();
  if (!t) return;
  const isMd = L.isMarkdown(t.lang);
  showToolbarFor(toolbarEl, isMd);
  for (const p of panes) {
    if (p.view && p.cur) {
      const { lang, readOnly } = p.cur, can = L.hasRendered(lang);
      modeButton(p.modeEl, placeIn(p.cur, p).mode, can && !(readOnly && L.isCanvas(lang)));
      p.modeEl.parentElement.hidden = !can;
    }
    syncCanvas(p);
  }
  placeTools();
  refreshToggles();
  document.querySelector('.side-toggle').title = (settings.side ? 'Collapse' : 'Open') + ' the side panel (Ctrl+Shift+L)';
  $('st-lang').textContent = L.displayName(t.lang);
  $('st-enc').textContent = t.binary ? 'Binary' : t.encoding;
  $('st-eol').textContent = t.eol;
  $('st-zoom').textContent = settings.zoom + '%';
  refreshTitle();
  updateStatus();
  followSearch();
}

/** The selected text: a block's lines (with the spaces past the ends of lines), or each selection's. */
const selectedTexts = (s) => blockText(s) ?? s.selection.ranges.filter((r) => !r.empty).map((r) => s.sliceDoc(r.from, r.to));

// Word count for Markdown and plain text (selection too). Counted at most every
// 300 ms on big files.
const countWords = (t) => (t.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu) || []).length;
let wordsDoc = null, wordsN = 0, wordsTimer = 0;
function updateWords(s) {
  const el = $('st-words');
  const t = cur();
  const prose = t && (L.isMarkdown(t.lang) || t.lang === 'txt');
  el.hidden = !prose;
  if (!prose) return;
  const show = () => {
    const total = wordsN;
    const sel = selectedTexts(s).reduce((n, x) => n + countWords(x), 0);
    el.textContent = sel ? `${sel.toLocaleString()} of ${total.toLocaleString()} words` : `${total.toLocaleString()} ${total === 1 ? 'word' : 'words'}`;
    const chars = s.doc.length;
    el.title = `${chars.toLocaleString()} characters · about ${Math.max(1, Math.round(total / 230))} min to read`;
  };
  if (s.doc === wordsDoc) { show(); return; }
  const run = () => { wordsDoc = s.doc; wordsN = countWords(s.doc.toString()); show(); };
  clearTimeout(wordsTimer);
  if (s.doc.length < 200000) run(); else wordsTimer = setTimeout(() => { if (view.state.doc === s.doc) run(); }, 300);
}

/** How many mistakes are marked. Apart from the rest, so that it leaves a message beside it alone. */
function updateMistakes() {
  const n = mistakesIn(view.state).length;
  $('st-mistakes').hidden = !n;
  $('st-mistakes').textContent = `⚠ ${n} ${n === 1 ? 'mistake' : 'mistakes'}`;
}

function updateStatus() {
  const s = view.state;
  const head = s.selection.main.head;
  const line = s.doc.lineAt(head);
  $('st-pos').textContent = `Ln ${line.number}, Col ${blockColumn(s) ?? head - line.from + 1}`;
  const block = blockText(s), el = $('st-sel');
  const chars = block ? block.reduce((n, x) => n + x.length, 0) : s.selection.ranges.reduce((n, r) => n + r.to - r.from, 0);
  el.textContent = block ? `(Selected: ${block.length}:${blockWidth(s)}:${chars})` : chars ? `(Selected: ${chars})` : '';
  el.title = block ? 'Lines : columns : characters selected' : 'Characters selected';
  $('st-lines').textContent = s.doc.lines + (s.doc.lines === 1 ? ' line' : ' lines');
  updateWords(s);
  updateMistakes();
  const kept = tabs.filter((t) => t.dirty).length;
  $('st-session').textContent = kept ? `${kept} unsaved` : '';
  $('st-session').title = kept ? 'Unsaved text is kept between sessions' : '';
}

// ---------------------------------------------------------------- outline

let outlineItems = [];
let outlineTimer;
function scheduleOutline() { clearTimeout(outlineTimer); outlineTimer = setTimeout(refreshOutline, 250); }

let outlineEls = [];

/** A stable key for an outline entry, so collapsed sections stay collapsed while typing. */
function outlineKeys(items) {
  const seen = new Map();
  return items.map((o) => {
    const k = o.level + '|' + o.text;
    const n = (seen.get(k) || 0) + 1;
    seen.set(k, n);
    return k + '|' + n;
  });
}

function refreshOutline() {
  const t = cur();
  if (!t) return;
  if (L.isCanvas(t.lang)) return refreshCanvasOutline(t);
  outlineItems = buildOutline(view.state, t.lang);
  const isMd = L.isMarkdown(t.lang);
  $('outline-label').textContent = isMd ? 'Outline' : isJson(t.lang) ? 'Keys' : 'Symbols';
  const list = $('outline-list');
  list.innerHTML = '';
  t.outlineCollapsed ??= new Set();
  const keys = outlineKeys(outlineItems);
  const minLvl = Math.min(...outlineItems.map((o) => o.level), 6);
  outlineEls = [];
  let hideBelow = Infinity; // level of the collapsed entry we're inside
  outlineItems.forEach((o, i) => {
    if (o.level <= hideBelow) hideBelow = Infinity;
    const hasKids = i + 1 < outlineItems.length && outlineItems[i + 1].level > o.level;
    const collapsed = hasKids && t.outlineCollapsed.has(keys[i]);
    if (hideBelow !== Infinity) { outlineEls.push(null); return; }
    const b = document.createElement('button');
    b.className = 'ol lvl' + (o.level - minLvl + 1);
    b.style.paddingLeft = 4 + (o.level - minLvl) * 16 + 'px';
    const tw = document.createElement('span');
    tw.className = 'ol-tw' + (hasKids ? '' : ' none');
    tw.textContent = hasKids ? (collapsed ? '▸' : '▾') : '';
    tw.title = hasKids ? (collapsed ? 'Expand' : 'Collapse') : '';
    const label = document.createElement('span');
    label.textContent = o.text;
    b.append(tw, label);
    b.title = o.text;
    tw.addEventListener('click', (e) => {
      if (!hasKids) return;
      e.stopPropagation();
      if (collapsed) t.outlineCollapsed.delete(keys[i]); else t.outlineCollapsed.add(keys[i]);
      refreshOutline();
    });
    b.addEventListener('click', () => {
      view.dispatch({ selection: { anchor: o.from }, effects: EditorView.scrollIntoView(o.from, { y: 'start', yMargin: 20 }) });
      view.focus();
    });
    list.appendChild(b);
    outlineEls.push(b);
    if (collapsed) hideBelow = o.level;
  });
  const empty = $('outline-empty');
  empty.hidden = outlineItems.length > 0;
  empty.textContent = isMd ? 'No headings yet. Start a line with # to add one.'
    : t.lang === 'txt' ? 'Plain text has no headings. Save as .md to get an outline.' : isJson(t.lang) ? 'No keys found.' : 'No functions found.';
  markActiveOutline();
  NU.renderBacklinks();
}

function refreshCanvasOutline(t) {
  outlineItems = [];
  outlineEls = [];
  $('outline-label').textContent = 'Cards';
  const list = $('outline-list');
  list.innerHTML = '';
  const items = canvasOutline(view.state.doc.toString());
  for (const o of items) {
    const b = document.createElement('button');
    b.className = 'ol lvl' + o.level;
    b.style.paddingLeft = 4 + (o.level - 1) * 16 + 'px';
    b.textContent = o.text;
    b.title = o.text;
    b.addEventListener('click', () => {
      if (t.mode !== 'rendered') setMode('rendered');
      pane.canvas?.focusNode(o.id);
    });
    list.appendChild(b);
  }
  const empty = $('outline-empty');
  empty.hidden = items.length > 0;
  empty.textContent = 'No cards yet. Double-click the board to add one.';
  NU.renderBacklinks();
}

/** Collapses every entry that has children, or (all = false) expands everything. */
function collapseOutline(all) {
  const t = cur();
  if (!t) return;
  const keys = outlineKeys(outlineItems);
  t.outlineCollapsed = new Set(all ? keys.filter((_, i) => i + 1 < outlineItems.length && outlineItems[i + 1].level > outlineItems[i].level) : []);
  refreshOutline();
}
$('outline-label').addEventListener('contextmenu', (e) => {
  e.preventDefault();
  e.stopPropagation();
  showPopup([['Collapse all', () => collapseOutline(true)], ['Expand all', () => collapseOutline(false)]], pointAt(e));
});
$('side-outline').addEventListener('contextmenu', (e) => {
  if (e.defaultPrevented) return;
  e.preventDefault();
  showPopup([['Collapse all', () => collapseOutline(true)], ['Expand all', () => collapseOutline(false)]], pointAt(e));
});

function markActiveOutline() {
  const head = view.state.selection.main.head;
  let idx = -1;
  for (let i = 0; i < outlineItems.length; i++) if (outlineItems[i].from <= head) idx = i; else break;
  // Inside a collapsed section, the visible parent is marked instead.
  while (idx >= 0 && !outlineEls[idx]) idx--;
  outlineEls.forEach((el, i) => el && el.classList.toggle('active', i === idx));
}

// ---------------------------------------------------------------- side panel and vault

function refreshSide() {
  const t = settings.sideTab;
  for (const k of ['outline', 'vault', 'search', 'tags']) {
    $('side-' + k).hidden = t !== k;
    $('side-' + k + '-btn').classList.toggle('on', t === k);
  }
  if (t === 'vault') refreshVault();
  if (t === 'tags') NU.renderTags();
}

/** Moves the vault. Temp notes are written to the new vault from now on. */
async function chooseVault() {
  const dir = await P.pickFolder(settings.vault || undefined);
  if (!dir) return null;
  return switchVault(dir);
}

async function switchVault(dir) {
  await saveSessionNow(); // drafts of secure files can't be written once locked
  await SEC.lock();
  await useVault(dir);
  await saveSettingsNow(); // the other windows follow
  NU.offerTemplateUpdate().catch((e) => console.warn('template update', e));
  return dir;
}

/** Moves this window to a vault, with its session and drafts. */
async function useVault(dir) {
  await saveSessionNow();
  const old = settings.vault, oldId = sessionId, held = heldRecords;
  // Another window kept in that vault may have this one's session file name.
  if (await P.exists(P.join(S.tempDir(dir), S.sessionFile(sessionId)))) sessionId = S.newUid();
  heldRecords = [];
  settings.vault = dir;
  notes.load(dir);
  await O.load(dir);
  await SEC.initSecure(dir);
  await saveSessionNow();
  // Secure tabs that weren't unlocked can't come along: they wait in the vault they belong to.
  if (held.length && old) await S.writeSessionFile(old, oldId, { v: 2, active: 0, tabs: held });
  reportTabs();
  refreshSide();
}

const VAULT_ICON = '<svg class="vlt" viewBox="0 0 24 24" aria-label="Vault file"><rect x="3" y="4" width="18" height="15" rx="2"/><circle cx="12" cy="11.5" r="3.5"/><path d="M12 8v1.2M12 13.8V15M8.5 11.5h1.2M14.3 11.5h1.2M6 19v2M18 19v2"/></svg>';

/** A saved file inside the vault (not a temp note or a stored version). */
function isVaultFile(path) {
  return !!path && !!settings.vault && P.inside(path, settings.vault)
    && !P.inside(path, S.tempDir(settings.vault)) && !P.inside(path, S.historyDir(settings.vault));
}

function fmtSize(n) {
  if (n == null) return '?';
  if (n < 1024) return n + ' bytes';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(2) + ' MB';
}
const fmtTime = (ms) => (ms ? new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '?');

/** Shortens a long path in the middle: C:\Users\…\notes\file.md */
function abbreviatePath(p, max = 64) {
  if (p.length <= max) return p;
  const s = p.includes('\\') ? '\\' : '/';
  const parts = p.split(/[\\/]/);
  const head = parts[0] === '' ? s + parts[1] : parts[0];
  let tail = parts[parts.length - 1];
  for (let i = parts.length - 2; i > 1; i--) {
    const next = parts[i] + s + tail;
    if (head.length + next.length + 3 > max) break;
    tail = next;
  }
  return head + s + '…' + s + tail;
}

/** Hover text for a vault file: where it came from, and that file's date and size. */
async function fileTipLines(path) {
  const o = O.get(path);
  if (o) {
    const [st] = await P.statFiles([o.source]).catch(() => [null]);
    if (!st) return ['Parent: ' + P.baseName(o.source)];
    return ['Parent: ' + abbreviatePath(o.source), 'Modified ' + fmtTime(st.modified) + ' · ' + fmtSize(st.size)];
  }
  const [st] = await P.statFiles([path]).catch(() => [null]);
  return [P.baseName(path), st ? 'Modified ' + fmtTime(st.modified) + ' · ' + fmtSize(st.size) : ''];
}

const tipEl = Object.assign(document.createElement('div'), { className: 'ftip', hidden: true });
document.body.appendChild(tipEl);
if (!P.isWindows) initTips();
let tipTimer = 0, tipFor = null;
function hideTip() { clearTimeout(tipTimer); tipFor = null; tipEl.hidden = true; }
function attachFileTip(el, path, extra) {
  el.addEventListener('mouseenter', () => {
    clearTimeout(tipTimer);
    tipFor = el;
    tipTimer = setTimeout(async () => {
      const lines = (await fileTipLines(path)).filter(Boolean);
      const more = extra && extra();
      if (more) lines.push(more);
      if (tipFor !== el || !el.isConnected) return;
      tipEl.replaceChildren(...lines.map((l, i) => Object.assign(document.createElement('div'), { textContent: l, className: i ? 'sub' : '' })));
      tipEl.hidden = false;
      const r = el.getBoundingClientRect();
      const w = tipEl.offsetWidth, h = tipEl.offsetHeight;
      tipEl.style.left = Math.max(4, Math.min(innerWidth - w - 4, r.left)) + 'px';
      tipEl.style.top = (r.bottom + h + 6 > innerHeight ? r.top - h - 4 : r.bottom + 4) + 'px';
    }, 450);
  });
  el.addEventListener('mouseleave', hideTip);
  el.addEventListener('mousedown', hideTip);
}

// The notes index (links, backlinks, tags) is re-read after the vault list changes,
// at most once a second.
let notesReload = 0;
function reloadNotesSoon() { clearTimeout(notesReload); notesReload = setTimeout(() => notes.load(settings.vault), 1000); }

/** After files in the vault were added, moved or deleted here: the other windows look again too. */
function vaultChanged(moved = null) { refreshVault(); P.tellWindows('vault', moved); }

// Files picked in the Vault list with Ctrl+click or Shift+click, in the order they were picked.
let picked = [], pickedFrom = null;
function setPicked(paths) {
  picked = paths;
  for (const b of $('vault-list').querySelectorAll('.ol')) b.classList.toggle('picked', picked.includes(b.dataset.path));
}
function pickInVault(e, path) {
  if (e.shiftKey) {
    const all = [...$('vault-list').querySelectorAll('.ol:not(.dir)')].map((b) => b.dataset.path);
    const i = Math.max(0, all.indexOf(pickedFrom)), j = all.indexOf(path);
    setPicked(all.slice(Math.min(i, j), Math.max(i, j) + 1));
  } else {
    pickedFrom = path;
    setPicked(picked.includes(path) ? picked.filter((p) => p !== path) : [...picked, path]);
  }
}
function pickedMenu() {
  const paths = [...picked];
  return [
    ['Diff View', () => { setPicked([]); diffFiles(...paths); }, '', null, paths.length !== 2],
    [`Open ${paths.length} Files`, () => { setPicked([]); openPaths(paths); }], '-',
    ['Clear Selection', () => setPicked([])]
  ];
}

async function refreshVault({ notesToo = true } = {}) {
  if (notesToo) reloadNotesSoon();
  const list = $('vault-list');
  const empty = $('vault-empty');
  list.innerHTML = '';
  if (!settings.vault) { empty.hidden = false; $('vault-label').textContent = 'Vault'; return; }
  empty.hidden = true;
  $('vault-label').textContent = 'Vault · ' + P.baseName(settings.vault);
  $('vault-label').title = settings.vault + ' (right-click for options)';
  let entries = [];
  try { [entries] = await Promise.all([P.listNotes(settings.vault), VC.load(settings.vault)]); } catch (e) { console.warn(e); }
  const walk = (all, depth) => {
    // Regular items first, then secure ones below a thin divider (#7).
    const plain = all.filter((it) => !it.secure), sec = all.filter((it) => it.secure);
    const items = [...plain, ...sec];
    for (const it of items) {
      if (it === sec[0] && plain.length) {
        const hr = document.createElement('div');
        hr.className = 'vault-sep';
        hr.style.marginLeft = 8 + depth * 16 + 'px';
        list.appendChild(hr);
      }
      const b = document.createElement('button');
      b.className = 'ol' + (it.dir ? ' dir' : '');
      b.style.paddingLeft = 8 + depth * 16 + 'px';
      const open = !!settings.vaultOpen[it.path];
      b.textContent = it.dir ? (open ? '▾ ' : '▸ ') + it.name : it.name.replace(/\.(md|markdown)$/i, '');
      const colour = VC.get(it.path);
      if (colour) b.style.color = `var(--vc${colour})`;
      if (it.secure) { b.insertAdjacentHTML('beforeend', SEC.LOCK_ICON); b.classList.add('secure'); }
      if (it.dir) b.title = it.path;
      else attachFileTip(b, it.path);
      b.addEventListener('click', (e) => {
        if (!it.dir && (e.ctrlKey || e.metaKey || e.shiftKey)) { pickInVault(e, it.path); return; }
        setPicked([]);
        if (!it.dir) pickedFrom = it.path;
        if (it.dir) { settings.vaultOpen[it.path] = !open; refreshVault({ notesToo: false }); scheduleSettings(); }
        else openPaths([it.path]);
      });
      b.dataset.path = it.path;
      b.dataset.dir = it.dir ? '1' : '';
      b.classList.toggle('picked', picked.includes(it.path));
      b.addEventListener('mousedown', (e) => startVaultDrag(e, it, b));
      b.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        hideTip();
        if (picked.length > 1 && picked.includes(it.path)) { showPopup(pickedMenu(), pointAt(e)); return; }
        setPicked([]);
        showPopup(it.dir ? folderMenu(it.path) : vaultFileMenu(it.path), pointAt(e));
      });
      list.appendChild(b);
      if (it.dir && open) walk(it.children, depth + 1);
    }
  };
  walk(entries, 0);
  const there = new Set([...list.querySelectorAll('.ol')].map((b) => b.dataset.path));
  picked = picked.filter((p) => there.has(p)); // not one that was deleted, or is in a folder now closed
  if (!entries.length) list.appendChild(Object.assign(document.createElement('div'), { className: 'side-empty', textContent: 'No files here yet.' }));
}

const pointAt = (e) => ({ getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY }) });

/** The Colour submenu: the theme's colours for the Vault list. */
function colourItem(path) {
  const now = VC.get(path), pick = (n) => async () => { await VC.set(path, n); vaultChanged(); };
  return ['Colour', { sub: () => [['Default', pick(0), '', now === 0, false, 'var(--tx)'], ...VC.COLOURS.map((n) => [`Colour ${n}`, pick(n), '', now === n, false, `var(--vc${n})`])] }];
}

function folderMenu(dir) {
  const isRoot = P.samePath(dir, settings.vault);
  return [
    ['New Note…', () => newVaultNote(dir)],
    ['New Note from Template…', () => NU.newFromTemplate(dir)],
    ['New Canvas…', () => newCanvas(dir)],
    ['New Folder…', () => newVaultFolder(dir)],
    ['New Secure Folder…', () => newVaultFolder(dir, true)],
    ...(isRoot ? [] : [['Make Folder Secure…', () => makeFolderSecure(dir)]]),
    ['Rename Folder…', () => renameVaultPath(dir, true), '', null, isRoot],
    ['Delete Folder…', () => deleteVaultPath(dir, true), '', null, isRoot],
    ...(isRoot ? [] : [colourItem(dir)]),
    '-',
    [P.isWindows ? 'Show in Explorer' : 'Show in file manager', () => P.revealPath(dir).catch((e) => P.showError(String(e)))],
    ['Copy folder path', () => navigator.clipboard.writeText(dir).catch(() => {})],
    ['Refresh', refreshVault],
    ...(SEC.isUnlocked() ? [['Lock Secure Folders', lockSecure]] : []),
    ...(isRoot ? ['-', ['Change vault folder…', chooseVault]] : [])
  ];
}

function vaultFileMenu(path) {
  const dir = P.dirName(path);
  return [
    ['Open', () => openPaths([path])],
    [isSplit() ? 'Open in Other Pane' : 'Open in Split View', () => openPaths([path], { to: isSplit() ? otherPane(pane) : panes[1] })],
    ['Diff View', () => {}, 'Ctrl+click two files', null, true],
    ['Save to Original…', () => saveToOriginal(path), '', null, !O.get(path)],
    '-',
    ['Rename…', () => renameVaultPath(path, false)],
    ['Delete…', () => deleteVaultPath(path, false)],
    colourItem(path),
    '-',
    ['New Note…', () => newVaultNote(dir)],
    ['New Note from Template…', () => NU.newFromTemplate(dir)],
    ['New Canvas…', () => newCanvas(dir)],
    ['New Folder…', () => newVaultFolder(dir)],
    '-',
    [P.isWindows ? 'Show in Explorer' : 'Show in file manager', () => P.revealPath(path).catch((e) => P.showError(String(e)))],
    ['Copy file path', () => navigator.clipboard.writeText(path).catch(() => {})],
    ['Refresh', refreshVault]
  ];
}

$('vault-label').addEventListener('contextmenu', (e) => {
  e.preventDefault();
  e.stopPropagation();
  if (!settings.vault) { showPopup([['Choose vault folder…', chooseVault]], pointAt(e)); return; }
  showPopup(folderMenu(settings.vault), pointAt(e));
});
$('side-vault').addEventListener('contextmenu', (e) => {
  if (e.defaultPrevented) return;
  e.preventDefault();
  if (settings.vault) showPopup(folderMenu(settings.vault), pointAt(e));
});

/** Asks for a name in a small dialog. Resolves to the trimmed name, or null. */
function askName(title, value = '', okLabel = 'OK') {
  return new Promise((resolve) => {
    const m = modal(`<h2></h2><label class="fld"><input id="an-name" spellcheck="false"></label>
      <div class="modal-actions"><button class="bt" id="an-cancel">Cancel</button><button class="bt primary" id="an-ok"></button></div>`, { onDismiss: () => resolve(null) });
    m.el.querySelector('h2').textContent = title;
    m.el.querySelector('#an-ok').textContent = okLabel;
    const input = m.el.querySelector('#an-name');
    input.value = value;
    const done = (v) => { m.close(); resolve(v); };
    m.el.querySelector('#an-cancel').onclick = () => done(null);
    m.el.querySelector('#an-ok').onclick = () => { const v = input.value.trim(); if (v) done(v); };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); const v = input.value.trim(); if (v) done(v); }
      if (e.key === 'Escape') done(null);
    });
    setTimeout(() => { input.focus(); const dot = value.lastIndexOf('.'); input.setSelectionRange(0, dot > 0 ? dot : value.length); }, 0);
  });
}
const badName = (n) => /[\\/:*?"<>|]/.test(n) || n === '.' || n === '..';

async function makeFolderSecure(dir) {
  if (!(await SEC.ensureUnlocked())) return;
  if (!(await P.confirm(`Make “${P.baseName(dir)}” a secure folder?\n\nEvery file in it, and anything added later, will be encrypted. Other programs won’t be able to open them; ForgePad opens them while secure folders are unlocked.`, 'Encrypt'))) return;
  try { const n = await P.makeSecureDir(dir); flash(`Encrypted ${n} file${n === 1 ? '' : 's'} in ${P.baseName(dir)}`); }
  catch (e) { P.showError('Could not make the folder secure.\n\n' + e); }
  for (const t of tabs) if (t.path && P.inside(t.path, dir)) t.secure = true;
  renderTabs();
  vaultChanged();
}

/** Closes this window's secure tabs, asking about unsaved changes. False when cancelled. */
async function closeSecureTabs() {
  for (let i = tabs.length - 1; i >= 0; i--) {
    if (!tabs[i]?.secure) continue;
    const before = tabs.length, tab = tabs[i];
    await closeTab(tab);
    if (tabs.length === before && tabs.includes(tab)) return false; // cancelled
  }
  await saveSessionNow();
  return true;
}

/** Closes secure tabs in every window and forgets the key. */
async function lockSecure() {
  if (!(await closeSecureTabs())) return;
  for (const w of await P.otherWindows()) {
    if (!(await P.askWindow(w.label, 'close-secure', null, 10 * 60 * 1000).catch(() => false))) return;
  }
  await SEC.lock();
  flash('Secure folders locked');
}

async function newVaultNote(dir = settings.vault) {
  if (!settings.vault) return;
  let name = await askName('New note', 'Untitled.md', 'Create');
  if (!name) return;
  if (badName(name)) { P.showError('A name can’t contain \\ / : * ? " < > |'); return; }
  if (!/\.\w+$/.test(name)) name += '.md';
  const path = P.join(dir, name);
  if (await P.exists(path)) { P.showError(name + ' already exists in this folder.'); return; }
  await P.writeText(path, '');
  settings.vaultOpen[dir] = true;
  await openPaths([path]);
  vaultChanged();
}

async function newVaultFolder(dir = settings.vault, secure = false) {
  if (secure && !(await SEC.ensureUnlocked())) return;
  const name = await askName(secure ? 'New secure folder' : 'New folder', secure ? 'Private' : 'New folder', 'Create');
  if (!name) return;
  if (badName(name)) { P.showError('A name can’t contain \\ / : * ? " < > |'); return; }
  const path = P.join(dir, name);
  if (await P.exists(path)) { P.showError(name + ' already exists.'); return; }
  try { await (secure ? P.makeSecureDir(path) : P.makeDir(path)); } catch (e) { P.showError(String(e)); return; }
  settings.vaultOpen[dir] = true;
  scheduleSettings();
  vaultChanged();
}

async function renameVaultPath(path, isDir) {
  const name = await askName(isDir ? 'Rename folder' : 'Rename file', P.baseName(path), 'Rename');
  if (!name || name === P.baseName(path)) return;
  if (badName(name)) { P.showError('A name can’t contain \\ / : * ? " < > |'); return; }
  await moveVaultPath(path, P.join(P.dirName(path), name), isDir, 'rename');
}

/** Renames or moves a vault file or folder; origins, open tabs and open folders follow. */
async function moveVaultPath(path, to, isDir, verb = 'move') {
  try { await P.renamePath(path, to); } catch (e) { P.showError(`Could not ${verb}.\n\n` + e); return false; }
  await O.move(path, to);
  await VC.move(path, to);
  // Moving into or out of a secure folder encrypts or decrypts the files.
  try { await SEC.withUnlock(() => P.secureFix(to), 'Moving files into or out of a secure folder needs it unlocked.'); }
  catch (e) { P.showError('The move worked, but the files could not be encrypted or decrypted to match the folder.\n\n' + e); }
  followMove(path, to, isDir);
  scheduleSettings();
  vaultChanged({ from: path, to, isDir });
  return true;
}

/** Open tabs and unfolded folders follow a file or folder that was renamed or moved. */
function followMove(path, to, isDir) {
  for (const t of tabs) {
    if (!t.path) continue;
    if (P.samePath(t.path, path) || (isDir && P.inside(t.path, path))) {
      t.path = to + t.path.slice(path.length);
      t.name = P.baseName(t.path);
      t.stat = null;
      P.isSecure(t.path).then((sec) => { t.secure = sec; renderTabs(); }).catch(() => {});
    }
  }
  if (isDir) {
    for (const k of Object.keys(settings.vaultOpen)) {
      if (P.samePath(k, path) || P.inside(k, path)) { settings.vaultOpen[to + k.slice(path.length)] = settings.vaultOpen[k]; delete settings.vaultOpen[k]; }
    }
  }
  renderTabs();
  refreshChrome();
  scheduleSession(0);
}

/** Drag and drop inside the vault panel: drop on a folder, or on the Vault title for the top level. */
async function dropIntoFolder(path, isDir, destDir) {
  if (P.samePath(P.dirName(path), destDir)) return;
  if (isDir && (P.samePath(destDir, path) || P.inside(destDir, path))) { flash('A folder can’t go inside itself'); return; }
  const to = P.join(destDir, P.baseName(path));
  if (await P.exists(to)) { P.showError(`${P.baseName(path)} already exists in ${P.baseName(destDir)}.`); return; }
  settings.vaultOpen[destDir] = true;
  if (await moveVaultPath(path, to, isDir)) flash(`Moved ${P.baseName(path)} to ${P.samePath(destDir, settings.vault) ? 'the vault' : P.baseName(destDir)}`);
}

/** The vault folder under a point (a folder row, or the Vault title / empty space = top level). */
function vaultDropDirAt(x, y) {
  const el = document.elementFromPoint(x, y);
  if (!el || !settings.vault) return null;
  const row = el.closest('#vault-list .ol');
  if (row) return { el: row, dir: row.dataset.dir === '1' ? row.dataset.path : P.dirName(row.dataset.path) };
  if (el.closest('#side-vault')) return { el: $('vault-label'), dir: settings.vault };
  return null;
}

// Pointer-based dragging (HTML5 drag and drop is taken over by the window's file drop on Windows).
let vaultDrag = null;
function startVaultDrag(e, it, row) {
  if (e.button !== 0) return;
  const x0 = e.clientX, y0 = e.clientY;
  let ghost = null, target = null, zone = null;
  const setTarget = (t) => {
    if (target?.el === t?.el) return;
    target?.el.classList.remove('drop-target');
    target = t;
    target?.el.classList.add('drop-target');
  };
  const move = (ev) => {
    if (!ghost) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
      ghost = Object.assign(document.createElement('div'), { className: 'drag-ghost', textContent: (it.dir ? '▸ ' : '') + it.name });
      document.body.appendChild(ghost);
      row.classList.add('dragging');
      vaultDrag = it;
      hideTip();
    }
    ghost.style.transform = `translate(${ev.clientX + 12}px, ${ev.clientY + 10}px)`;
    const t = vaultDropDirAt(ev.clientX, ev.clientY);
    zone = it.dir ? null : zoneAt({ x: ev.clientX, y: ev.clientY });
    showZone(zone);
    setTarget(t && !(it.dir && (P.samePath(t.dir, it.path) || P.inside(t.dir, it.path))) ? t : null);
  };
  const up = () => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    if (!ghost) return;
    ghost.remove();
    showZone(null);
    row.classList.remove('dragging');
    const t = target;
    setTarget(null);
    // Swallow the click that follows the drag.
    window.addEventListener('click', (ev) => { ev.stopPropagation(); ev.preventDefault(); }, { capture: true, once: true });
    setTimeout(() => { vaultDrag = null; }, 0);
    if (t) dropIntoFolder(it.path, it.dir, t.dir);
    else if (zone) openPaths([it.path], { to: zone.p });
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}

/** Files dropped from the file manager onto the vault panel are copied into that folder. */
async function copyIntoVault(paths, destDir) {
  let n = 0;
  for (const src of paths) {
    const to = P.join(destDir, P.baseName(src));
    if (P.samePath(src, to)) continue;
    if (await P.exists(to)) { P.showError(`${P.baseName(src)} already exists in ${P.baseName(destDir)}.`); continue; }
    try { await P.copyFile(src, to); } catch (e) { P.showError(`Could not copy ${P.baseName(src)}.\n\n` + e); continue; }
    try { await SEC.withUnlock(() => P.secureFix(to), 'Copying into a secure folder needs it unlocked.'); }
    catch (e) { P.showError(`${P.baseName(src)} was copied but not encrypted.\n\n` + e); }
    if (!P.inside(src, settings.vault)) await O.set(to, src);
    n++;
  }
  settings.vaultOpen[destDir] = true;
  scheduleSettings();
  vaultChanged();
  if (n) flash(`Copied ${n} file${n > 1 ? 's' : ''} into ${P.samePath(destDir, settings.vault) ? 'the vault' : P.baseName(destDir)}`);
}

async function deleteVaultPath(path, isDir) {
  const what = isDir ? `the folder “${P.baseName(path)}” and everything in it` : `“${P.baseName(path)}”`;
  if (!(await P.confirm(`Move ${what} to the ${P.isWindows ? 'Recycle Bin' : 'Trash'}?`, 'Delete'))) return;
  try { await P.trashPath(path); } catch (e) { P.showError('Could not delete.\n\n' + e); return; }
  await O.remove(path);
  await VC.move(path, null);
  if (isDir) { delete settings.vaultOpen[path]; scheduleSettings(); }
  vaultChanged();
}

/** Writes a vault file back to where it came from, after showing what will change. */
async function saveToOriginal(path) {
  const o = O.get(path);
  if (!o) return;
  const tab = tabs.find((t) => t.path && P.samePath(t.path, path));
  const text = tab ? docText(tab) : null;
  const [vst, ost] = await P.statFiles([path, o.source]).catch(() => [null, null]);
  const newSize = text != null ? new TextEncoder().encode(text).length : vst?.size;
  const vaultWhen = tab?.dirty ? 'not saved yet' : 'modified ' + fmtTime(vst?.modified);
  let msg = `Save “${P.baseName(path)}” back to its original location?\n\n${o.source}\n\n`;
  msg += `Vault copy: ${fmtSize(newSize)}, ${vaultWhen}\n`;
  if (ost) {
    const d = (newSize ?? 0) - ost.size;
    msg += `Original: ${fmtSize(ost.size)}, modified ${fmtTime(ost.modified)}\n`;
    msg += d === 0 ? 'Same size.' : `The vault copy is ${fmtSize(Math.abs(d))} ${d > 0 ? 'larger' : 'smaller'}.`;
    if (vst?.modified && ost.modified > vst.modified) msg += '\n\nThe original was changed after the vault copy. Saving replaces those changes.';
  } else {
    msg += 'The original file is no longer there. Saving will create it again.';
  }
  if (!(await P.confirm(msg, 'Save'))) return;
  try {
    const from = tab ? { text, encoding: tab.encoding } : await SEC.withUnlock(() => P.readFileText(path));
    await writeFile(o.source, from.text, false, false, from.encoding);
  } catch (e) { adminFailed('Could not save to the original location.', e); return; }
  flash('Saved to ' + abbreviatePath(o.source, 70));
}

// ---------------------------------------------------------------- settings file

// Every window has the settings in memory. Each writes only what it changed (settingsSaved is how
// they were last read or written, as JSON) and tells the others, so none puts back an old value.
// These belong to the window: a change is only what the next new window starts with.
const OWN_SETTINGS = new Set(['side', 'sideTab', 'vaultOpen', 'zoom']);
let settingsSaved = {};
let settingsTimer;
function scheduleSettings() { clearTimeout(settingsTimer); settingsTimer = setTimeout(saveSettingsNow, 500); }
async function saveSettingsNow() {
  clearTimeout(settingsTimer);
  if (!configDir) return;
  const changes = {}, before = settingsSaved, now = {};
  for (const [k, v] of Object.entries(settings)) {
    const json = JSON.stringify(v);
    if (json === undefined) continue;
    now[k] = json;
    if (json !== before[k]) changes[k] = v;
  }
  const removed = Object.keys(before).filter((k) => !(k in now));
  if (!Object.keys(changes).length && !removed.length) return;
  settingsSaved = now;
  const shared = JSON.stringify(Object.fromEntries(Object.entries(changes).filter(([k]) => !OWN_SETTINGS.has(k))));
  try { await P.mergeSettings(P.join(configDir, 'settings.json'), changes, removed, settings); }
  catch (e) {
    console.warn('settings save failed', e);
    // Tried again with the next change.
    for (const k of Object.keys(changes)) if (settingsSaved[k] === now[k]) delete settingsSaved[k];
  }
  if (shared !== '{}') P.tellWindows('settings', JSON.parse(shared));
}

/** Settings changed in another window apply here straight away. */
async function takeSettings(changes) {
  if (changes.theme && !T.themes[changes.theme]) await T.loadThemes(configDir); // one just made there
  const keys = [];
  for (const [k, v] of Object.entries(changes)) {
    const json = settingsSaved[k] = JSON.stringify(v);
    if (JSON.stringify(settings[k]) === json || k === 'vault') continue;
    // Kept as the same object: an open sync dialog or a running sync holds on to it.
    if (k === 'backup' && settings.backup) Object.assign(settings.backup, v); else settings[k] = v;
    keys.push(k);
  }
  keys.forEach(settingChanged);
  if (keys.includes('backup')) backupSettingsChanged();
  if (changes.vault && !P.samePath(changes.vault, settings.vault)) await useVault(changes.vault);
}
async function loadSettings() {
  try {
    const raw = await P.readText(P.join(configDir, 'settings.json'));
    const saved = JSON.parse(raw);
    Object.assign(settings, saved);
    settingsSaved = Object.fromEntries(Object.entries(saved).map(([k, v]) => [k, JSON.stringify(v)]));
  } catch { /* first run */ }
  // Before 1.5 this was on or off. On now asks for each note; off never loads them by itself, as before.
  if (typeof settings.remoteImages === 'boolean') settings.remoteImages = settings.remoteImages ? 'ask' : 'deny';
  if (!['always', 'ask', 'deny'].includes(settings.remoteImages)) settings.remoteImages = 'ask';
  if (!settings.pictureChoices || typeof settings.pictureChoices !== 'object') settings.pictureChoices = {};
  delete settings.splitOther; // before 1.6.3: whether split view showed the other mode. Now it always does.
  delete settings.minimapWarn; // a 1.5 preview had a warning for long notes; the minimap no longer needs it
  // Before 1.6 line spacing was a multiple of the 14 px editor text and the side panel's in px; now both are in pt.
  if (typeof settings.lineSpacing === 'number') { settings.lineGap = Math.round((settings.lineSpacing - 1) * 14 * 0.75 * 2) / 2; delete settings.lineSpacing; }
  if (typeof settings.sideSpacing === 'number') { settings.sideGap = Math.round(settings.sideSpacing * 0.75 * 4) / 4; delete settings.sideSpacing; }
  settings.recent = settings.recent.slice(0, Math.max(0, settings.recentLimit | 0));
}

// ---------------------------------------------------------------- hot exit session (in $vault/.temp)

let sessionTimer;
function scheduleSession(delay = 800) {
  if (restoring) return;
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(saveSessionNow, delay);
}

let sessionSaving = Promise.resolve();
function saveSessionNow() {
  clearTimeout(sessionTimer);
  sessionSaving = sessionSaving.then(writeSession).catch((e) => console.warn('session save failed', e));
  return sessionSaving;
}

/**
 * Untitled and unsaved tabs get their text written to $vault/.temp/<uid>-<name>; this window's
 * session file lists every tab. Drafts it no longer needs are removed, but only those it wrote or
 * reopened itself: the others there belong to other windows.
 */
let sessionId = ''; // which session file is this window's (storage.js)
let sessionAt = ''; // where it was last written
let lastSession = '';
let lastUsed = Date.now(); // of the windows open last time, the one used last comes back first
let closedAt = 0; // set when this window is closed while others stay open
let ended = false; // the session was given up; nothing may write it again
const drafts = new Set();
window.addEventListener('focus', () => { lastUsed = Date.now(); });

async function writeSession() {
  if (!settings.vault || restoring || ended) return;
  keepStates();
  for (const p of panes) if (p.view) rememberScroll(p);
  const vault = settings.vault, id = sessionId; // a change of vault meanwhile is for the next write
  const dir = S.tempDir(vault), at = P.join(dir, S.sessionFile(id));
  const keep = new Set();
  const records = [];
  for (const t of [...tabs]) {
    if (t.admin === 'read') continue; // what only an administrator may read isn't kept anywhere else
    const needsTemp = !t.readOnly && (t.dirty || !t.path);
    let temp = null;
    if (needsTemp) {
      const doc = t.state.doc;
      temp = S.tempName(t);
      const file = P.join(dir, temp);
      if (t.tempDoc !== doc || t.tempFile !== file) {
        // One draft that can't be written (say a secure tab after locking) must not
        // stop the other drafts and the session from being saved.
        try {
          await P.writeText(file, doc.toString(), !!t.secure);
          drafts.add(file);
          t.tempDoc = doc;
          t.tempFile = file;
        } catch (e) {
          console.warn('draft save failed', t.name, e);
          if (t.tempFile && P.samePath(P.dirName(t.tempFile), dir)) temp = P.baseName(t.tempFile);
        }
      }
      keep.add(t.tempFile);
    } else {
      t.tempDoc = null;
      t.tempFile = null;
    }
    records.push({
      uid: t.uid, path: t.path, name: t.name, lang: t.lang, langLocked: t.langLocked, mode: t.mode, dirty: t.dirty, eol: t.eol, encoding: t.encoding, binary: !!t.binary, readOnly: !!t.readOnly,
      baseHash: t.baseHash, selection: t.state.selection.main.head, scrollTop: t.scrollTop || 0, temp, secure: !!t.secure,
      ...(t.side ? { side: 1 } : {}), ...(t.twin ? { twin: { mode: t.twin.mode, scrollTop: t.twin.scrollTop || 0 } } : {})
    });
  }
  // Secure tabs that couldn't be reopened because the folders stayed locked: keep them.
  records.push(...heldRecords);
  // Skip the write (and its fsync) when nothing in the session changed.
  const shown = isSplit() ? { split: { shown: panes.map((p) => p.cur?.uid), used: pane.n } } : {};
  const data = { v: 2, active: Math.max(0, records.findIndex((x) => x.uid === cur()?.uid)), tabs: records, ...shown, used: lastUsed, ...(closedAt ? { closed: closedAt } : {}) };
  const json = at + JSON.stringify(data);
  if (json === lastSession) return;
  await S.writeSessionFile(vault, id, data);
  lastSession = json;
  if (sessionAt && sessionAt !== at) await P.removeFile(sessionAt).catch(() => {}); // the vault was changed
  sessionAt = at;
  for (const f of [...drafts]) if (!keep.has(f)) { drafts.delete(f); await P.removeFile(f).catch(() => {}); }
}

/** This window won't come back: its session file and drafts go. */
async function endSession() {
  ended = true;
  await sessionSaving;
  if (sessionAt) await P.removeFile(sessionAt).catch(() => {});
  for (const f of drafts) await P.removeFile(f).catch(() => {});
}

/** Tells the other windows' side (multiwindow.rs) what is open here, when that changed. */
let lastReport = '';
function reportTabs() {
  if (restoring) return;
  const r = { session: sessionId, name: cur()?.name || '', tabs: tabs.length, files: tabs.filter((t) => t.path && !t.readOnly).map((t) => t.path) };
  const json = JSON.stringify(r);
  if (json === lastReport) return;
  lastReport = json;
  P.windowReport(r).catch((e) => console.warn('window report failed', e));
}

let heldRecords = [];

/** Reopens one tab from a session file (with its unsaved text from .temp). */
async function restoreRecord(r) {
  // A window that was closed for a while: another may have the file by now. Unsaved text comes
  // back as a new file, so neither version is lost.
  if (r.path && !r.readOnly && await P.fileOwner(r.path)) {
    if (!r.dirty) return null;
    r = { ...r, path: null, name: copyName(r.name), baseHash: null };
  }
  if (r.binary && r.path) {
    try {
      const o = await P.openFile(r.path);
      if (o.kind === 'binary') { const tab = await makeTab({ ...r, text: binaryText(o), binary: true }); if (r.side) tab.side = 1; return tab; }
    } catch { return null; }
  }
  let text = null, disk = null, diskOk = false, savedEncoding, savedEol;
  if (r.path) {
    try { const f = await P.readFileText(r.path); disk = f.text.replace(/\r\n?/g, '\n'); savedEncoding = f.encoding; savedEol = eolOf(f.text); diskOk = true; } catch { /* moved or deleted */ }
  }
  if (r.temp) {
    try { text = await P.readText(P.join(S.tempDir(settings.vault), r.temp)); } catch { /* temp lost */ }
  }
  if (text == null) text = disk;
  if (text == null) return null;
  const tab = await makeTab({ ...r, text, savedEncoding, encoding: (r.temp && r.encoding) || savedEncoding, savedEol, eol: (r.temp && r.eol !== 'Mixed' && r.eol) || savedEol });
  if (r.side) tab.side = 1;
  tab.secure = !!r.secure;
  tab.scrollTop = r.scrollTop;
  tab.tempDoc = r.temp ? tab.state.doc : null;
  tab.tempFile = r.temp ? P.join(S.tempDir(settings.vault), r.temp) : null;
  if (tab.tempFile) drafts.add(tab.tempFile);
  if (r.twin && canTwin(tab)) await addTwin(tab, r.twin.mode, r.twin.scrollTop);
  // An existing file with unsaved edits from last time: offer restore / revert.
  if (r.path && r.dirty && r.temp) {
    if (diskOk) tab.saved = textOf(disk);
    if (!diskOk) tab.banner = { kind: 'missing' };
    else if (sameText(tab.saved, tab.state.doc)) tab.dirty = formatChanged(tab);
    else tab.banner = { kind: 'recovered', disk, changedOnDisk: !!r.baseHash && S.hash(disk) !== r.baseHash };
  }
  return tab;
}

/** After unlocking: reopen secure tabs that were left closed at startup. */
async function reopenHeld() {
  const held = heldRecords;
  heldRecords = [];
  for (const r of held) { const t = await restoreRecord(r); if (t) { if (!isSplit()) { t.side = 0; t.twin = null; } tabs.push(t); } }
  if (held.length) { renderTabs(); scheduleSession(0); }
}

/**
 * Fills this window: with what it was opened for (`init`), or at launch with the window used last.
 * Returns the other windows to open then.
 */
async function restoreSession(init) {
  const { list, drafts: loose, whole } = settings.vault ? await S.readSessions(settings.vault) : { list: [], drafts: [], whole: false };
  let mine = null, others = [];
  if (init) mine = init.restore == null ? null : list.find((s) => s.id === init.restore);
  else {
    // Drafts no window lists any more. Only now: later, one could belong to a window being saved.
    if (whole) for (const f of loose) await P.removeFile(f).catch(() => {});
    const open = list.filter((s) => !s.data.closed).sort((a, b) => (b.data.used || 0) - (a.data.used || 0));
    mine = open[0];
    others = open.slice(1);
    if (settings.restoreWindows === false) {
      for (const s of others) await S.writeSessionFile(settings.vault, s.id, { ...s.data, closed: s.data.used || Date.now() });
      others = [];
    }
  }
  sessionId = mine ? mine.id : init || list.some((s) => s.id === '') ? S.newUid() : '';
  const data = mine?.data;
  if (mine) sessionAt = P.join(S.tempDir(settings.vault), S.sessionFile(sessionId));
  if (data) {
    // Windows opened along with the first don't ask as well: unlocking in one unlocks them all.
    if (data.tabs.some((r) => r.secure) && !SEC.isUnlocked() && !init?.quiet) await SEC.ensureUnlocked('Some of last session’s tabs are in secure folders.');
    for (const r of data.tabs) {
      if (r.secure && !SEC.isUnlocked()) { heldRecords.push(r); continue; }
      const tab = await restoreRecord(r);
      if (tab) tabs.push(tab);
    }
  }
  const files = init ? [] : await P.startupFiles();
  if (init?.tab) await W.takeTab(init.tab);
  else if (!tabs.length && !files.length) tabs.push(await makeTab({ lang: newFileLang() }));
  if (tabs.length && !init?.tab) {
    const known = (uid) => tabs.find((t) => t.uid === uid);
    if (panes.every((p) => tabsIn(p).length)) { // it was split
      openPaneB();
      for (const p of panes) { const t = known(data?.split?.shown?.[p.n]); showIn(p, t && placeIn(t, p) ? t : tabsIn(p)[0]); }
      const p = panes[data?.split?.used] || pane;
      activate(tabs.indexOf(p.cur), { to: p });
    } else {
      for (const t of tabs) { t.side = 0; t.twin = null; }
      const t = known(data?.tabs[data.active]?.uid);
      activate(t ? tabs.indexOf(t) : Math.min(Math.max(0, data?.active ?? 0), tabs.length - 1));
    }
  }
  if (files.length) await openPaths(files);
  refreshSide();
  // A file opened while ForgePad is running (Explorer, "Open with…") comes here (#38).
  P.onOpenFiles((paths) => { if (paths?.length) openPaths(paths); });
  return others;
}

// ---------------------------------------------------------------- the other windows

let windowReady;
W.initWindows({
  settings, tabs, masterState: (t) => masterState(t), makeTab, setDiff, untitledName, insertTab, activate, flash,
  removeTab: tabMovedAway, saveSession: () => saveSessionNow(), started: new Promise((r) => { windowReady = r; })
});
P.onWindowAsk('settings', takeSettings);
P.onWindowAsk('show-file', (path) => {
  const i = tabs.findIndex((t) => t.path && samePath(t.path, path));
  if (i >= 0) activate(i);
  P.focusWindow(P.ownLabel);
});
P.onWindowAsk('saved', ({ added }) => {
  reloadNotesSoon();
  if (added && settings.sideTab === 'vault') refreshVault();
  checkDisk();
});
P.onWindowAsk('vault', async (moved) => {
  await O.load(settings.vault);
  if (moved) followMove(moved.from, moved.to, moved.isDir);
  reloadNotesSoon();
  if (settings.sideTab === 'vault') refreshVault();
  checkDisk();
});
P.onWindowAsk('config', (path) => reloadConfig(path));
P.onWindowAsk('secure', () => SEC.refresh());
P.onWindowAsk('close-secure', async () => {
  if (tabs.some((t) => t.secure && t.dirty)) await P.focusWindow(P.ownLabel);
  return closeSecureTabs();
});
P.onWindowAsk('save-session', async () => { if (!(await settleAdminTabs())) return false; await saveSettingsNow(); await saveSessionNow(); return true; });
P.onWindowAsk('quit', async () => {
  if (!(await settleAdminTabs())) return false;
  await saveSettingsNow();
  await saveSessionNow();
  setTimeout(() => P.destroyWindow(), 50); // once the answer is on its way
  return true;
});

/** File › Exit closes every window, and all of them come back next time. */
let quitting = false;
async function exitAll() {
  quitting = true;
  try {
    for (const w of await P.otherWindows()) if (!(await P.askWindow(w.label, 'quit', null, 10 * 60 * 1000))) { quitting = false; return; }
  }
  catch (e) { quitting = false; throw e; }
  await P.closeWindow();
}

/** Unsaved text that isn't kept between sessions (files read as administrator) is saved or given up. False when cancelled. */
async function settleAdminTabs() {
  for (const t of tabs.filter((x) => x.admin === 'read' && x.dirty)) {
    P.focusWindow(P.ownLabel);
    activate(tabs.indexOf(t));
    const choice = await P.askSaveChanges(t.name);
    if (choice === 'cancel' || (choice === 'save' && !(await save(t)))) return false;
    if (choice === 'discard') await removeTab(t);
  }
  return true;
}

/** Before this window closes; false keeps it open. The last one leaves its session open, to come back at the next start. */
async function beforeClose() {
  if (!(await settleAdminTabs())) { quitting = false; return false; }
  await saveSettingsNow();
  const others = quitting ? [] : await P.otherWindows();
  if (others.length) {
    if (!tabs.some((t) => (t.path || t.dirty) && t.admin !== 'read') && !heldRecords.length) { await endSession(); return true; }
    closedAt = Date.now();
    await saveSessionNow();
    await W.trimClosed();
    const n = tabs.filter((t) => t.dirty).length;
    if (n) P.askWindow(others[0].label, 'flash', `The closed window’s ${n === 1 ? 'unsaved file is' : n + ' unsaved files are'} kept: Ctrl+Shift+P › Recently Closed Windows`).catch(() => {});
    return true;
  }
  await saveSessionNow();
  await W.reopenJustClosed();
  await backupOnExit();
  await saveSettingsNow();
  return true;
}

// ---------------------------------------------------------------- recovery banner and diff

// ---------------------------------------------------------------- compare two files, macros

/** File › Compare › With Another File…: an open tab or a file on disk, against this tab. */
async function compareWith() {
  const a = cur();
  if (!a) return;
  const others = tabs.filter((t) => t !== a && !t.binary);
  const pick = await new Promise((resolve) => {
    let done = false;
    openPalette([
      ...others.map((t) => ({ label: t.name, keys: t.path ? P.dirName(t.path) : 'open tab', run: () => { done = true; resolve(comparable(t)); } })),
      { label: 'Browse for a file…', keys: '', run: async () => {
        done = true;
        const [path] = await P.pickFiles();
        if (!path) return resolve(null);
        resolve(await sideOf(path));
      } }
    ], { placeholder: `Compare ${a.name} with…`, onClose: () => { if (!done) resolve(null); } });
  });
  if (!pick) return;
  await showComparison(comparable(a), pick);
}

/** One side of a comparison: an open tab, with its unsaved text. */
const comparable = (t) => ({ name: t.name, path: t.path, text: masterState(t).doc.toString(), lang: t.lang, secure: !!t.secure, admin: t.admin });
/** One side of a comparison: a file, as it is in its tab if it's open. Null when it can't be compared. */
async function sideOf(path) {
  const name = P.baseName(path), open = tabs.find((t) => samePath(t.path, path));
  if (open && !open.binary) return comparable(open);
  const o = open ? { kind: 'binary' } : await readFile(path);
  if (!o) return null;
  if (o.kind === 'binary') { await P.showError(`${name} isn’t a text file, so it can’t be compared.`); return null; }
  return { name, path, text: o.text.replace(/\r\n?/g, '\n'), encoding: o.encoding, lang: L.detect(name), secure: !!o.secure, admin: o.admin ? 'read' : null };
}

/** Shows the differences between two files, in a tab of its own. */
async function diffFiles(one, two) {
  if (samePath(one, two)) { P.showInfo('That’s the same file twice. Pick two different ones.'); return; }
  const a = await sideOf(one), b = a && await sideOf(two);
  if (!b) return;
  // Two files with the same name are told apart by their folders.
  if (a.name === b.name) for (const x of [a, b]) x.name = P.join(P.baseName(P.dirName(x.path)), x.name);
  await showComparison(a, b);
}

/** File › Open Diff…: two files at once, or one after the other when they're in different folders. */
async function openDiff(pick = P.pickFiles) {
  const files = await pick(undefined, 'Pick two files to compare');
  if (!files.length) return;
  if (files.length === 1) files.push(...await pick(undefined, `Pick the file to compare ${P.baseName(files[0])} with`));
  if (files.length === 1) return;
  if (files.length > 2) { P.showInfo('Only two files can be compared. Pick two, or pick one and then the other.'); return; }
  await diffFiles(...files);
}


/** The first file is the original, so it's on the left and its lines are marked −. */
async function showComparison(a, b) {
  const t = await newTab({ name: `${a.name} ↔ ${b.name}`, text: b.text, lang: b.lang, dirty: false, mode: 'source' });
  // Its draft holds the text of both files: encrypted if one of them is, and none of an administrator's file.
  t.secure = !!(a.secure || b.secure);
  if (a.admin === 'read' || b.admin === 'read') t.admin = 'read';
  t.banner = { kind: 'compare2', a, b };
  setDiff(t, a.text);
  renderTabs();
  renderBanner();
  setTimeout(() => { goToNextChunk(view); view.focus(); }, 50);
}

/** Macro › Run a macro multiple times… */
function runMacroDialog() {
  const saved = settings.macros || [];
  const opts = [...(MAC.lastMacro() ? [{ name: 'Current recorded macro', steps: MAC.lastMacro() }] : []), ...saved];
  const m = modal(`<h2>Run a macro multiple times</h2>
    <label class="fld"><span>Macro</span><select id="mr-which">${opts.map((o, i) => `<option value="${i}">${o.name.replace(/[&<>"]/g, '')}</option>`).join('')}</select></label>
    <label class="chk"><input type="radio" name="mr-mode" value="n" checked> Run <input type="number" id="mr-n" min="1" max="100000" value="10" style="width:90px"> times</label>
    <label class="chk"><input type="radio" name="mr-mode" value="end"> Run until the end of the file</label>
    <p class="hint">One Undo (Ctrl+Z) takes back the whole run.</p>
    <div class="modal-actions"><button class="bt" id="mr-cancel">Cancel</button><button class="bt primary" id="mr-run">Run</button></div>`);
  m.el.querySelector('#mr-cancel').onclick = m.close;
  m.el.querySelector('#mr-run').onclick = () => {
    const o = opts[+m.el.querySelector('#mr-which').value];
    const mode = m.el.querySelector('input[name=mr-mode]:checked').value;
    m.close();
    const n = MAC.play(o.steps, mode === 'end' ? 'end' : Number(m.el.querySelector('#mr-n').value) || 1);
    if (n) flash(`Ran the macro ${n} time${n === 1 ? '' : 's'}`);
  };
}

async function saveMacro() {
  const steps = MAC.lastMacro();
  if (!steps) return;
  const name = await askName('Save macro as', 'Macro ' + ((settings.macros || []).length + 1), 'Save');
  if (!name) return;
  settings.macros = [...(settings.macros || []).filter((x) => x.name !== name), { name, steps }];
  scheduleSettings();
  flash(`Saved “${name}”: it's in the Macro menu`);
}

/** What the two sides of a tab's comparison are called. */
const diffNames = (tab) => (tab.banner?.kind === 'compare2' ? [tab.banner.a.name, tab.banner.b.name] : [`${tab.name} (saved file)`, `${tab.name} (your text)`]);

/** Shows a tab's differences from `original` in its text; null ends that. */
function setDiff(tab, original) {
  const ext = original == null ? [] : [unifiedMergeView({ original: withEndOf(textOf(original), masterState(tab).doc), mergeControls: true, highlightChanges: true, gutter: false, syntaxHighlightDeletions: true }), ...(settings.diffSideBySide ? sideBySide(...diffNames(tab)) : [diffGutters]), ignoreEnd];
  tab.diffOn = original != null;
  if (tab.diffOn) applyTo(tab, { effects: showLines() });
  if (!tab.diffOn) applyTo(tab, { effects: diffConf.reconfigure([]) });
  else {
    const p = panes[tab.side], effects = [diffConf.reconfigure(ext)];
    if (tab.mode === 'rendered') { tab.mode = 'source'; effects.push(modeConf.reconfigure(modeExtensions('source'))); }
    if (p.cur === tab) p.view.dispatch({ effects }); else tab.state = tab.state.update({ effects }).state;
  }
  refreshChrome();
}

/** A template's folder and filename lines are checked when the caret moves to another line. */
let templateLine = 0;
function checkTemplateLine(u) {
  if (u.view !== view || !(u.selectionSet || u.docChanged) || !NU.templateName(cur()?.path)) return;
  const n = u.state.doc.lineAt(u.state.selection.main.head).number;
  if (n === templateLine) return;
  templateLine = n;
  renderBanner();
}

/** The bar's text when `path` is a template, a theme or the Markdown appearance file; '' otherwise. */
function editingNote(path, status) {
  if (!path) return '';
  const template = NU.templateName(path);
  if (template) return status?.error ? `⚠ ${status.error} Fix this to save the template “${template}”.`
    : `You are editing the template “${template}”. ${status?.note || 'Saved changes are used for new notes made from it.'}`;
  if (T.themesDir && /\.json$/i.test(path) && P.inside(path, T.themesDir)) {
    const id = P.baseName(path).replace(/\.json$/i, '');
    return `You are editing the theme “${T.themes[id]?.name || id}”. Save to apply your changes.`;
  }
  if (T.mdStylePath && P.samePath(path, T.mdStylePath)) return 'You are editing the Markdown appearance used in Rendered mode. Save to apply your changes.';
  return '';
}

function renderBanner() { for (const p of panes) if (p.view && p.cur) renderBannerOf(p); }

function renderBannerOf(p) {
  const { bannerEl, cur: t } = p;
  const b = t?.banner;
  const status = b || !NU.templateName(t?.path) ? null : NU.templateStatus(t.path, p.view.state.doc.toString());
  const note = b ? '' : editingNote(t?.path, status);
  bannerEl.classList.toggle('bad', !!status?.error);
  bannerEl.hidden = !b && !note;
  bannerEl.classList.toggle('alert', !!note);
  if (note) {
    bannerEl.innerHTML = '<span class="msg"></span>';
    bannerEl.firstChild.textContent = note;
    return;
  }
  if (!b) { bannerEl.innerHTML = ''; return; }
  const btn = (label, fn, primary) => {
    const e = document.createElement('button');
    e.className = 'bt' + (primary ? ' primary' : '');
    e.textContent = label;
    e.onclick = () => { focusPane(p); fn(); };
    return e;
  };
  // How comparisons are shown is remembered, for all of them.
  const layout = btn(settings.diffSideBySide ? 'Inline' : 'Side by side', () => { setSetting('diffSideBySide', !settings.diffSideBySide); view.focus(); });
  bannerEl.innerHTML = '<span class="msg"></span>';
  const msg = bannerEl.firstChild;
  if (b.kind === 'compare2') {
    const same = sameText(textOf(b.a.text), textOf(b.b.text));
    msg.textContent = same ? `${b.a.name} and ${b.b.name} are the same${b.a.text === b.b.text ? '.' : ', except for blank space at the end.'}` : `Comparing ${b.a.name} with ${b.b.name}. Lines marked − (faded) are only in ${b.a.name}; lines marked + (bold) are only in ${b.b.name}.`;
    bannerEl.append(
      btn('◀ Previous change', () => { goToPreviousChunk(view); view.focus(); }),
      btn('Next change ▶', () => { goToNextChunk(view); view.focus(); }),
      layout,
      btn('Swap sides', async () => { await closeTabQuiet(t); showComparison(b.b, b.a); }),
      btn('Close comparison', () => closeTabQuiet(t), true)
    );
    return;
  }
  if (b.kind === 'admin') {
    msg.textContent = `${t.name} was opened as administrator. ForgePad keeps no copy of it, so save your changes before you close it.`;
    bannerEl.append(btn('Dismiss', () => { t.banner = null; renderBanner(); }));
    return;
  }
  if (b.kind === 'readonly') {
    msg.textContent = `This is a read-only copy: ${t.name} was already open in another window. It follows what is saved there.`;
    bannerEl.append(btn('Edit here', () => editHere(t)), btn('Save a copy…', () => save(t), true));
    return;
  }
  if (b.kind === 'missing' || b.kind === 'deleted') {
    msg.textContent = b.kind === 'deleted'
      ? `${t.name} was deleted or moved by another program. Your text is still here; save to recreate the file.`
      : `Unsaved changes to ${t.name} were kept, but the file is no longer on disk. Save to recreate it.`;
    bannerEl.append(btn('Dismiss', () => { t.banner = null; renderBanner(); }));
    return;
  }
  const what = b.kind === 'recovered'
    ? `${t.name} has unsaved changes from your last session.` + (b.changedOnDisk ? ' The file on disk has also changed since then.' : '')
    : b.kind === 'external' ? `${t.name} was changed by another program, and you have unsaved changes here.`
    : `Comparing your unsaved changes to ${t.name} with the saved file.`;
  msg.textContent = what + (t.diffOn ? ' Lines marked − (faded) are the saved file, lines marked + (bold) are yours. ' + (settings.diffSideBySide ? 'The arrow at a change puts the saved text back.' : 'Use the buttons on each change to keep or undo it.') : '');
  bannerEl.append(
    btn(t.diffOn ? 'Hide changes' : 'Show changes', () => { setDiff(t, t.diffOn ? null : b.disk); renderBanner(); }),
    ...(t.diffOn ? [layout] : []),
    btn(b.kind === 'compare' ? 'Done' : 'Keep my changes', () => { setDiff(t, null); t.banner = null; renderBanner(); view.focus(); }, true),
    btn(b.kind === 'external' ? 'Reload from disk' : 'Revert to saved file', () => revertToSaved(t))
  );
}

async function revertToSaved(t) {
  const disk = t.banner?.disk;
  if (disk == null) return;
  if (!(await P.confirm(`Throw away your unsaved changes to ${t.name} and reload the saved file?`, 'Revert'))) return;
  setDiff(t, null);
  t.banner = null;
  t.saved = textOf(disk);
  t.encoding = t.savedEncoding;
  t.eol = t.savedEol;
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: disk } });
  t.dirty = false;
  t.baseHash = S.hash(disk);
  renderBanner();
  renderTabs();
  refreshChrome();
  scheduleSession(0);
}

async function compareWithSaved() {
  const t = cur();
  if (!t?.path) return;
  let disk;
  try { disk = (await P.readText(t.path)).replace(/\r\n?/g, '\n'); } catch (e) { P.showError('Could not read the saved file.\n\n' + e); return; }
  t.banner = { kind: 'compare', disk };
  setDiff(t, disk);
  renderBanner();
}

// ---------------------------------------------------------------- version history

async function versionItems(t) {
  if (!t?.path || !settings.vault) return [];
  const list = await S.versionsOf(settings.vault, t.path);
  return list.map((v) => [`${v.when}   ·   ${(v.size / 1024).toFixed(1)} KB compressed`, () => openVersion(t, v)]);
}

async function showVersionHistory() {
  const t = cur();
  if (!t?.path || !settings.vault) return;
  const items = await versionItems(t);
  if (!items.length) items.push([settings.historyEnabled ? 'No saved versions of this file yet' : 'Version history is off', () => {}, '', null, true]);
  items.push('-', [settings.historyEnabled ? `Keeping the last ${settings.historyKeep} versions (change in Preferences)` : 'Turn on version history…', 'settings.prefs']);
  showPopup(items, $('menus'));
}

async function openVersion(t, v) {
  let text;
  try { text = await P.gzRead(v.path); } catch (e) { P.showError('Could not read that version.\n\n' + e); return; }
  const m = /^(.*?)(\.[^.]+)?$/.exec(t.name);
  await newTab({ name: `${m[1]} (${v.when.replace(/:/g, '-')})${m[2] || ''}`, text, lang: t.lang, encoding: t.encoding, dirty: true });
}

// ---------------------------------------------------------------- preferences, themes, Markdown style

const syncActive = () => !!(settings.backup?.enabled && settings.backup?.host && settings.backup?.user && settings.backup?.keyPath);

const themeCtx = () => ({
  current: () => settings.theme,
  apply: (id) => setSetting('theme', id),
  configDir,
  openPaths,
  editMdStyle
});

function showThemeWindow() { openThemeWindow(themeCtx()); }

function showPreferences(page) {
  openPreferences(settings, T.themes, (k, v) => setSetting(k, v), {
    editTheme, newTheme, editMdStyle, themeWindow: showThemeWindow,
    changeVault: chooseVault,
    editDaily: NU.editDailyTemplate,
    templates: () => NU.openTemplatesWindow(),
    checkUpdates: () => checkForUpdates(false),
    forgetPictures: async () => {
      if (await P.confirm('Are you sure you want to clear the picture permission history?\n\nEvery note will ask again before it shows pictures from the web or from outside the vault.', 'Clear')) setSetting('pictureChoices', {});
      return false;
    },
    pictureChoices: () => ({ ...settings.pictureChoices }),
    setPictureChoices: (all) => setSetting('pictureChoices', all),
    vault: () => (settings.vault || '').replace(/\\/g, '/').replace(/\/$/, ''),
    backupSettings: openBackupSettings,
    backupHtml: backupSettingsHtml,
    wireBackup: wireBackupSettings,
    themeCtx,
    previewTheme: (id) => T.applyTheme(id),
    version: () => __APP_VERSION__
  }, ...(page ? [page] : []));
}

async function editTheme() { await openPaths([T.themePath(settings.theme)]); }
async function editMdStyle() { await openPaths([T.mdStylePath]); }

async function newTheme() {
  const path = await P.pickSavePath(P.join(T.themesDir, 'my-theme.json'), [{ name: 'Theme (JSON)', extensions: ['json'] }]);
  if (!path) return false;
  const base = T.themes[settings.theme] || T.builtinThemes.dark;
  const id = P.baseName(path).replace(/\.json$/i, '');
  await P.writeText(path, JSON.stringify({ name: id.replace(/[-_]/g, ' '), dark: base.dark, colors: base.colors }, null, 2) + '\n');
  await T.loadThemes(configDir);
  setSetting('theme', id);
  await openPaths([path]);
}

/** Saving a theme or the Markdown style file applies it straight away. */
async function afterConfigSave(path) {
  if (!(await reloadConfig(path))) return;
  P.tellWindows('config', path);
  if (T.themeErrors.length) P.showError('There is a problem in the JSON:\n\n' + T.themeErrors.join('\n'));
}

/** Loads a theme or the Markdown style file again. False when `path` is neither. */
async function reloadConfig(path) {
  if (!configDir) return false;
  T.themeErrors.length = 0;
  if (P.inside(path, T.themesDir)) {
    await T.loadThemes(configDir);
    if (!T.themes[settings.theme]) settings.theme = Object.keys(T.themes)[0];
    applySettings();
    renderBanner(); // the theme's name may have changed
  } else if (P.samePath(path, T.mdStylePath)) {
    await T.loadMdStyle(configDir);
  } else return false;
  return true;
}

// ---------------------------------------------------------------- startup

async function start() {
  const init = await P.windowInit(); // null in the window ForgePad starts with
  const paths = await P.appPaths();
  configDir = paths.config;
  await loadSettings();
  renderToolbar();
  initBackup({
    settings, configDir: () => configDir, saveSettings: scheduleSettings, flash,
    afterSync: () => { reloadNotesSoon(); if (settings.sideTab === 'vault') refreshVault(); checkDisk(); },
    openText: (name, text) => newTab({ name, text, lang: L.detect(name) }),
    setVault: (dir) => switchVault(dir),
    firstWindow: P.isFirstWindow
  });
  await T.loadThemes(configDir);
  await T.loadMdStyle(configDir);
  applySettings();
  if (!settings.vault) {
    const first = await chooseVaultFirstRun(paths.default_vault);
    settings.vault = first.path;
    settings.historyEnabled = first.history;
    settings.historyKeep = first.keep;
    await saveSettingsNow();
  }
  applySpellLang();
  await P.makeDir(S.tempDir(settings.vault));
  await O.load(settings.vault);
  MAC.initMacros({
    view: () => view,
    isGlobalShortcut: (e) => !!shortcuts[(e.ctrlKey || e.metaKey ? 'C-' : '') + (e.altKey ? 'A-' : '') + (e.shiftKey ? 'S-' : '') + (e.key.length === 1 ? e.key.toLowerCase() : e.key)],
    onChange: () => { $('st-rec').hidden = !MAC.isRecording(); refreshToggles(); },
    flash
  });
  LK.initLinks({ settings, openPaths, cur, view: () => view, tabs: () => tabs, activate, flash });
  NU.initNotesUI({
    settings, openPaths, cur, view: () => view, refreshVault: () => vaultChanged(), askName, flash, saveSettings: scheduleSettings,
    sideTab: (k) => { setSetting('side', true); setSetting('sideTab', k); }
  });
  notes.load(settings.vault);
  let unlocked = false;
  await SEC.initSecure(settings.vault, (st) => {
    if (st.unlocked !== unlocked) { unlocked = st.unlocked; P.tellWindows('secure'); }
    reloadNotesSoon();
    if (settings.sideTab === 'vault') refreshVault();
    if (st.unlocked && heldRecords.length && !restoring) reopenHeld();
  });
  const others = await restoreSession(init);
  restoring = false;
  reportTabs();
  await saveSessionNow();
  windowReady();
  if (init?.reply) await P.answerWindow(init.from, init.reply, true); // the tab's old window can let go of it
  if (heldRecords.length && SEC.isUnlocked()) reopenHeld(); // unlocked in another window meanwhile
  if (init) return;
  // What follows is for one window to do.
  for (const s of others) await P.openWindow({ restore: s.id, quiet: true }, { session: s.id, focus: false }).catch((e) => console.warn('window not restored', e));
  if (others.length) P.focusWindow(P.ownLabel);
  NU.offerTemplateUpdate().catch((e) => console.warn('template update', e));
  if (settings.checkUpdates) setTimeout(() => checkForUpdates(true), 5000);
}

/** Spelling: our own dictionary for English, else the webview's. Linux sets WebKitGTK's language; the lang attribute helps elsewhere. */
function applySpellLang() {
  const ours = dictionaryFor(settings.spellLang, P.isWindows);
  document.documentElement.lang = ours ? ours.replace('_', '-') : settings.spellLang === 'system' ? navigator.language : 'en';
  setSpelling(settings.spell, ours, Array.isArray(settings.dictionary) ? settings.dictionary : [], views);
  P.setSpellLanguages(settings.spell && !ours, []).catch((e) => console.warn('spell languages', e));
}

// ---------------------------------------------------------------- updates

let updateShown = false;
async function checkForUpdates(silent = false) {
  if (!P.isTauri) { if (!silent) P.showInfo('Updates are only available in the desktop app.'); return false; }
  if (!(await P.canUpdate())) {
    if (!silent) P.showInfo('This copy of ForgePad was built without an update key, so it can’t update itself.\n\nThe newest version is at github.com/Asmordean/markdown-editor/releases.');
    return false;
  }
  let u;
  try { u = await findUpdate(); } catch (e) {
    console.warn('update check failed', e);
    if (!silent) P.showError(/valid release JSON/i.test(String(e))
      ? 'Could not check for updates.\n\nThe newest release has no update file yet. Right after a release is published it takes about 15 minutes to build, so try again shortly.'
      : 'Could not check for updates.\n\n' + e + '\n\nCheck your internet connection and try again.');
    return false;
  }
  if (!u) { if (!silent) P.showInfo(`ForgePad ${__APP_VERSION__} is the latest version.`); return false; }
  if (updateShown) return false;
  updateShown = true;
  const el = document.createElement('div');
  el.className = 'update-toast';
  el.innerHTML = '<div class="ut-msg"></div><div class="ut-actions"><button class="bt" data-a="later">Later</button><button class="bt primary" data-a="go">Install and restart</button></div>';
  el.querySelector('.ut-msg').textContent = `ForgePad ${u.version.replace(/\.0$/, '')} is available (you have ${__APP_VERSION__}).`;
  noticeBox().appendChild(el);
  el.querySelector('[data-a=later]').onclick = () => { el.remove(); updateShown = false; };
  el.querySelector('[data-a=go]').onclick = async () => {
    el.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    const msg = el.querySelector('.ut-msg');
    if (!(await settleAdminTabs())) { el.remove(); updateShown = false; return; }
    msg.textContent = 'Downloading the update…';
    await saveSettingsNow();
    await saveSessionNow();
    try {
      for (const w of await P.otherWindows()) if (!(await P.askWindow(w.label, 'save-session', null, 10 * 60 * 1000))) { el.remove(); updateShown = false; return; }
      await u.install((f) => { if (f != null) msg.textContent = `Downloading the update… ${Math.round(f * 100)}%`; });
    } catch (e) {
      el.remove(); updateShown = false;
      P.showError('The update could not be installed.\n\n' + e);
    }
  };
  return false;
}

function addWord(word) {
  if (!word) { flash('Put the caret in a word first'); return; }
  const words = Array.isArray(settings.dictionary) ? settings.dictionary : [];
  if (!words.includes(word)) setSetting('dictionary', [...words, word].sort((a, b) => a.localeCompare(b)));
  flash(`“${word}” is in your dictionary`);
}
// A right-click on a misspelled word (see spell.js).
window.addEventListener('fp-spell', ({ detail }) => {
  const { view: v, word, was, x, y } = detail;
  const list = v.state.readOnly ? [] : suggestions(word), sel = v.state.selection.main;
  const items = list.map((s) => [s, () => {
    replaceWord(v, detail, word.includes('’') ? s.replace(/'/g, '’') : s);
    v.focus();
  }, '']);
  if (!list.length) items.push(['No suggestions', () => {}, '', null, true]);
  items.push('-', ['Add to Dictionary', () => { v.dispatch({ selection: was }); addWord(word); }, '']);
  if (v === ev() && !v.state.readOnly) items.push('-', ['Cut', 'edit.cut', 'Ctrl+X', null, sel.empty], ['Copy', 'edit.copy', 'Ctrl+C', null, sel.empty], ['Paste', 'edit.paste', 'Ctrl+V']);
  const convert = v === ev() ? convertItems(v, detail.from) : [];
  if (convert.length) items.push('-', ...convert);
  showPopup(items, { getBoundingClientRect: () => ({ left: x, right: x, top: y, bottom: y }) });
});

/**
 * What fits a right-click at `pos`: converting the table or CSV there, or the path of what's there in JSON. In
 * a note, CSV is the selection if it was clicked, or else the lines around the click, when they look like it.
 */
function convertItems(v, pos) {
  const tab = tabOfView(v), { state } = v, { main } = state.selection;
  if (!tab || tab.binary || L.isCanvas(tab.lang)) return [];
  const inside = !main.empty && pos >= main.from && pos <= main.to;
  const at = inside ? state : state.update({ selection: { anchor: pos } }).state;
  const item = (label, cmd) => [label, () => { if (v !== ev()) return; if (!inside) v.dispatch({ selection: { anchor: pos } }); run(cmd); }, ''];
  // The path of what was clicked, also inside a selection.
  if (isJson(tab.lang)) return [['Copy JSON path', () => copyJsonPath(state, pos), '']];
  if (inTable(at)) return [item('Convert table to CSV', 'table.toCsv'), item('Convert table to JSON', 'table.toJson')];
  const file = /\.(csv|tsv)$/i.test(tab.name);
  if (!file && !L.isMarkdown(tab.lang) && !(tab.lang === 'txt' && inside)) return [];
  return (file && state.doc.length) || looksLikeCsv(textHere(at).text) ? [item('Convert CSV to table', 'csv.toTable'), item('Convert CSV to JSON', 'csv.toJson')] : [];
}

// A right-click on a table, CSV or JSON: a menu of ForgePad's own, with what the webview's has. (Items added to
// the webview's menu, as Paste as image is, can't depend on what was clicked: it doesn't wait for the page.)
document.addEventListener('contextmenu', async (e) => {
  const v = ev();
  if (e.defaultPrevented || !v?.contentDOM.contains(e.target)) return;
  const m = v.state.selection.main, table = e.target.closest('.cm-lp-block');
  let { clientX: x, clientY: y } = e, pos = m.head;
  if (e.button === 2) pos = table?.querySelector('table') ? v.posAtDOM(table) : v.posAtCoords({ x, y });
  else { const c = v.coordsAtPos(pos); if (c) { x = c.left; y = c.bottom; } } // the menu key
  const convert = pos === null ? [] : convertItems(v, pos);
  if (!convert.length) return;
  e.preventDefault();
  const fixed = v.state.readOnly;
  const picture = !fixed && L.isMarkdown(tabOfView(v).lang) && await P.pictureClip(false);
  const empty = v.state.selection.main.empty;
  showPopup([['Cut', 'edit.cut', 'Ctrl+X', null, empty || fixed], ['Copy', 'edit.copy', 'Ctrl+C', null, empty], ['Paste', 'edit.paste', 'Ctrl+V', null, fixed],
    ['Paste as plain text', 'edit.pastePlain', 'Ctrl+Shift+V', null, fixed],
    ...(picture ? [['Paste as image', async () => pasteAsImage(await P.pictureClip(true)), '']] : []),
    ['Select All', 'edit.selectAll', 'Ctrl+A'], '-', ...convert], { getBoundingClientRect: () => ({ left: x, right: x, top: y, bottom: y }) });
});

// The webview's own right-click menu (Back, Forward, Stop, Reload) means nothing in an
// app, so it only stays where text is edited (spelling suggestions, cut/copy/paste).
document.addEventListener('contextmenu', (e) => {
  if (e.defaultPrevented) return;
  if (e.target.closest && e.target.closest('.cm-content, input, textarea, [contenteditable="true"]')) return;
  e.preventDefault();
});

P.onCloseRequested(beforeClose);
setInterval(() => { if (!restoring) saveSessionNow(); }, 30000);
document.addEventListener('visibilitychange', () => { if (document.hidden && !restoring) saveSessionNow(); });

onOverwriteChange((on) => {
  $('st-ovr').textContent = on ? 'OVR' : 'INS';
  $('st-ovr').classList.toggle('on', on);
  refreshToggles();
  appEl.classList.toggle('overwrite', on);
  for (const v of views()) v.dispatch({}); // redraw block carets and classes
});

onBlockModeChange((on) => {
  $('st-block').classList.toggle('on', on);
  refreshToggles();
  appEl.classList.toggle('block-mode', on);
  flash(on ? 'Block selection mode on: drag or Shift+arrows select a block (Ctrl+Shift+B to turn off)' : 'Block selection mode off');
});

// ---------------------------------------------------------------- doc helpers

/** Replace a tab's text with a minimal change (keeps the caret where it can). */
function replaceDoc(tab, text) {
  const old = masterState(tab).doc.toString();
  if (old === text) return;
  let a = 0;
  while (a < old.length && a < text.length && old[a] === text[a]) a++;
  let b = 0;
  while (b < old.length - a && b < text.length - a && old[old.length - 1 - b] === text[text.length - 1 - b]) b++;
  const changes = { from: a, to: old.length - b, insert: text.slice(a, text.length - b) };
  const p = panes[tab.side], spec = { changes, annotations: allowEdit.of(true) };
  if (p.cur === tab) {
    const hiding = isHiding(p.view.state);
    p.view.dispatch(spec);
    if (hiding) hideLines(p.view, true, tab.name); // the new text's comments too
    return;
  }
  const tr = tab.state.update(spec);
  tab.state = tr.state;
  mirror(tab, p, tr.changes);
}

function flash(msg) {
  const el = $('st-session');
  el.textContent = msg;
  el.title = msg;
  el.classList.add('flash');
  clearTimeout(flash.t);
  flash.t = setTimeout(() => { el.classList.remove('flash'); updateStatus(); }, 5000);
}

// ---------------------------------------------------------------- split view

function openPaneB() {
  const b = panes[1];
  if (b.view) return;
  openEditor(b);
  b.el.hidden = false;
  $('editor-host').classList.add('split');
}

/** Takes the second pane away, whatever is in it. */
function closePaneB() {
  const b = panes[1];
  if (!b.view) return;
  if (b.canvas?.visible) b.canvas.hide();
  cancelAnimationFrame(b.scrollRestore);
  b.view.destroy();
  b.view = b.cur = null;
  b.el.hidden = true;
  $('editor-host').classList.remove('split');
  [pane] = panes;
  view = pane.view;
}

/** Back to one pane, with the tabs of both. The file being used stays in front, as it looks now. */
function closeSplit() {
  if (!isSplit()) return;
  keepStates();
  const [a] = panes, from = tabsIn(pane).length ? pane : otherPane(pane), shown = from.cur;
  takeOver(shown, from);
  const inA = tabsIn(a), order = [...inA, ...tabs.filter((t) => !inA.includes(t))];
  for (const t of order) {
    if (t !== shown) takeOver(t, a);
    t.twin = null;
    t.side = 0;
  }
  tabs.splice(0, tabs.length, ...order);
  a.cur = null; // what it showed has been put away
  closePaneB();
  activate(tabs.indexOf(shown));
}

/** Can a file be in both panes? A comparison belongs to its bar, which only one can have. */
const canTwin = (tab) => tab.banner?.kind !== 'compare2';

/** Puts a tab in the other pane too, with its undo history. */
async function addTwin(tab, mode = tab.mode, scrollTop = 0) {
  if (tab.twin) return;
  const state = await stateFor(tab, mode, { from: packState(masterState(tab)) });
  const now = masterState(tab).doc; // it may have been typed in meanwhile
  tab.twin = { mode, scrollTop, state: state.doc.eq(now) ? state : state.update({ changes: { from: 0, to: state.doc.length, insert: now }, annotations: mirrored }).state };
}

/** Opens a tab in pane `p` as well as in the one it's in. */
async function openBeside(tab, p) {
  if (!canTwin(tab)) { moveToPane(tab, otherPane(p), p); return; }
  // Two boards of one canvas would only be in each other's way.
  await addTwin(tab, L.isCanvas(tab.lang) ? 'source' : tab.mode, tab.scrollTop);
  if (!tabs.includes(tab) || !placeIn(tab, p)) return;
  openPaneB();
  activate(tabs.indexOf(tab), { to: p });
}

/**
 * Split view for a tab. The one being shown is then in both panes, a Markdown file as source and
 * rendered (Preferences › General says which side); any other moves to the second pane.
 */
async function openSplit(tab, both = tab === cur()) {
  if (!tab) return;
  const from = placeIn(tab, pane) ? pane : otherPane(pane), to = isSplit() ? otherPane(from) : panes[1];
  if (!both || !canTwin(tab)) {
    if (tabsIn(from).length > 1) moveToPane(tab, from, to); else flash('Open another file to split the view');
    return;
  }
  await openBeside(tab, to);
  if (from.cur !== tab || to.cur !== tab || !L.isMarkdown(tab.lang)) return;
  const right = settings.splitRendered === 'left' ? 'source' : 'rendered';
  setPaneMode(panes[0], right === 'rendered' ? 'source' : 'rendered');
  setPaneMode(panes[1], right);
  refreshChrome();
  scheduleSession();
}

/** Moves a tab from one pane to the other, which opens if need be. A pane left without tabs closes. */
function moveToPane(tab, from, to, place = -1) {
  if (!placeIn(tab, from) || from === to) return;
  if (!to.view && tabsIn(from).length < 2) { openSplit(tab, true); return; }
  keepStates();
  openPaneB();
  const i = tabsIn(from).indexOf(tab);
  if (!tab.twin) {
    const after = to.cur ? tabsIn(to).indexOf(to.cur) + 1 : 0;
    tab.side = to.n;
    orderTab(tab, place >= 0 ? place : after, to);
  }
  showIn(to, tab);
  if (tab.twin) leavePane(tab, from); else if (from.cur === tab) showNext(from, i);
  activate(tabs.indexOf(tab), { to });
}

for (const p of panes) p.modeEl.addEventListener('click', (e) => { focusPane(p); setMode(e.currentTarget.dataset.to); });
new ResizeObserver(() => placeTools()).observe($('editor-host'));
$('pane-b-close').addEventListener('click', () => { focusPane(panes[0]); closeSplit(); });

// ---------------------------------------------------------------- images: paste and drop

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif|jxl)$/i;
const isImagePath = (p) => IMAGE_EXT.test(p);

function assetsDir(tab) {
  return P.join(tab.path ? P.dirName(tab.path) : settings.vault, 'assets');
}
function imageLink(tab, full) {
  if (tab.path) return 'assets/' + P.baseName(full);
  return full.replace(/\\/g, '/');
}
async function uniquePath(dir, stem, ext) {
  let p = P.join(dir, `${stem}.${ext}`);
  for (let i = 2; await P.exists(p); i++) p = P.join(dir, `${stem}-${i}.${ext}`);
  return p;
}
const imageStem = (tab) => ((tab.path ? P.baseName(tab.path).replace(/\.[^.]+$/, '') : 'image').replace(/[^\w.-]+/g, '-') + '-' + S.stamp());

function insertLinks(v, links) {
  const text = links.map((l) => `![](${l})`).join(inTable(v.state) ? ' ' : '\n'); // a line break would split the row
  v.dispatch(v.state.replaceSelection(text));
  v.focus();
}

// ---------------------------------------------------------------- paste web pages and documents as Markdown

/** Whether pasted HTML becomes Markdown where the caret is. */
function takesMarkdown(v) {
  const tab = tabOfView(v);
  return !!tab && L.isMarkdown(tab.lang) && settings.pasteMarkdown !== false
    && v.state.selection.ranges.length === 1 && !inCodeAt(syntaxTree(v.state), v.state.selection.main.from);
}
/** Markdown for pasted HTML in a Markdown note, or null when the plain text should go in as it is. */
const markdownPaste = (v, html, base) => (takesMarkdown(v) ? htmlToMarkdown(html, base) : null);
/** markdownPaste with the page's partial links made full, when the clipboard says which page it was. */
async function completePaste(v, html) {
  const page = hasPartialLinks(html) ? await P.clipboardSource() : null;
  return page ? markdownPaste(v, page.html || html, page.url) : markdownPaste(v, html);
}
/** Puts pasted text in place of the selection. A heading, list or table pasted into the middle of a line gets lines of its own. */
function insertPasted(v, text, markdown = false) {
  const { from, to } = v.state.selection.main;
  if (markdown && isBlockMarkdown(text)) {
    const before = v.state.doc.lineAt(from), after = v.state.doc.lineAt(to);
    if (v.state.sliceDoc(before.from, from).trim()) text = '\n\n' + text;
    if (v.state.sliceDoc(to, after.to).trim()) text += '\n\n';
  }
  v.dispatch(v.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true });
}

// Before the picture paste: Word and Excel put a picture of the copied text on the clipboard too.
const htmlPaste = Prec.high(EditorView.domEventHandlers({
  paste(e, v) {
    const html = e.clipboardData?.getData('text/html') || '', text = e.clipboardData?.getData('text/plain') || '';
    if (!html) return false;
    if (text && pasteLink(v, text)) { e.preventDefault(); return true; }
    const md = markdownPaste(v, html);
    // Links such as "/wiki/Markdown" need the page's address, which only the Rust side can read. They can
    // be all the formatting there is, so this comes before deciding on plain text.
    if (text.trim() && takesMarkdown(v) && hasPartialLinks(html)) {
      e.preventDefault();
      completePaste(v, html).then((full) => insertPasted(v, full || text.replace(/\r\n?/g, '\n'), !!full));
      return true;
    }
    if (md) { e.preventDefault(); insertPasted(v, md, true); return true; }
    // Not converted, but text with a picture of itself (Word, Excel): the text, not the picture.
    const pictured = [...(e.clipboardData?.items || [])].some((i) => i.kind === 'file' && i.type.startsWith('image/'));
    if (pictured && text.trim() && !/^\s*(<[^>]+>\s*)*<img\b[^>]*>(\s*<[^>]+>)*\s*$/i.test(html.replace(/<!--[\s\S]*?-->/g, ''))) {
      e.preventDefault();
      insertPasted(v, text.replace(/\r\n?/g, '\n'));
      return true;
    }
    return false;
  }
}));

const pictureExt = (type) => (type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace('svg+xml', 'svg');
const base64Of = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });

/** Saves pasted pictures ({ ext, data } in base64) in the note's assets folder and links them. */
async function savePictures(v, tab, pics) {
  const links = [];
  for (const { ext, data } of pics) {
    const path = await uniquePath(assetsDir(tab), imageStem(tab), ext);
    try { await P.writeBase64(path, data); links.push(imageLink(tab, path)); }
    catch (err) { P.showError('Could not save the pasted image.\n\n' + err); }
  }
  if (links.length) { insertLinks(v, links); flash(`Image saved to ${assetsDir(tab)}`); }
}

const imagePaste = EditorView.domEventHandlers({
  paste(e, v) {
    const tab = tabOfView(v);
    if (!tab || !L.isMarkdown(tab.lang)) return false;
    const files = [...(e.clipboardData?.items || [])].filter((i) => i.kind === 'file' && i.type.startsWith('image/')).map((i) => i.getAsFile()).filter(Boolean);
    if (!files.length) return false;
    e.preventDefault();
    (async () => savePictures(v, tab, await Promise.all(files.map(async (f) => ({ ext: pictureExt(f.type), data: await base64Of(f) })))))();
    return true;
  }
});

// ---------------------------------------------------------------- Paste as image (right-click menu)

// The right-click menu is the web view's own, so ForgePad (lib.rs) adds the item: it is told
// whether the focused editor holds a Markdown note, and looks at the clipboard itself.
let picturePasteOn = null;
function syncPicturePaste() {
  const el = document.activeElement;
  const v = el?.closest?.('.cm-editor') ? EditorView.findFromDOM(el.closest('.cm-editor')) : null;
  const tab = v && paneOf(v) ? tabOfView(v) : null;
  const on = !!tab && L.isMarkdown(tab.lang) && !tab.binary && !v.state.readOnly;
  if (on !== picturePasteOn) { picturePasteOn = on; P.setPicturePaste(on); }
}
document.addEventListener('focusin', syncPicturePaste);
document.addEventListener('focusout', () => setTimeout(syncPicturePaste, 0));

/**
 * Puts what Paste as image found on the clipboard in the note: picture files are copied to the
 * assets folder (or linked where they are, beside the note); a picture is saved there; a web
 * address is linked. Pasting a web picture says yes to it: a note that hasn't been asked yet
 * keeps "load them", and otherwise this one picture loads.
 */
async function pasteAsImage(clip) {
  const v = ev(), tab = cur();
  if (!v || !tab || !L.isMarkdown(tab.lang) || v.state.readOnly) return;
  if (clip?.kind === 'files') return insertImageFiles(clip.paths);
  if (clip?.kind === 'web') {
    const url = clip.url.replace(/\(/g, '%28').replace(/\)/g, '%29'); // a bracket would end the link
    insertLinks(v, [url]);
    const d = pictureRule(tab.path || '', 'web', url);
    if (d === 'ask') answerPictures(tab.path, 'web', true);
    else if (d === 'hold') loadPicture(v, url);
    return;
  }
  if (clip?.kind !== 'image') return;
  let pic = clip.png ? { ext: 'png', data: clip.png } : null;
  if (!pic) { // Windows: the web view reads the picture
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => /^image\/(png|jpeg|gif|webp|bmp|avif|jxl|svg\+xml)$/.test(t));
        if (type) { pic = { ext: pictureExt(type), data: await base64Of(await item.getType(type)) }; break; }
      }
    } catch { /* below */ }
  }
  if (pic) await savePictures(v, tab, [pic]);
  else P.showError('The clipboard no longer holds a picture.');
}
P.onPasteAsImage(pasteAsImage);

async function insertImageFiles(paths, v = ev()) {
  const tab = tabOfView(v);
  const links = [];
  for (const src of paths) {
    // Images already next to the document are linked where they are.
    if (tab.path && P.inside(src, P.dirName(tab.path))) {
      links.push(src.slice(P.dirName(tab.path).length + 1).replace(/\\/g, '/'));
      continue;
    }
    const name = P.baseName(src).replace(/[^\w.-]+/g, '-');
    const dot = name.lastIndexOf('.');
    const path = await uniquePath(assetsDir(tab), name.slice(0, dot), name.slice(dot + 1));
    try { await P.copyFile(src, path); links.push(imageLink(tab, path)); }
    catch (err) { P.showError('Could not copy the image.\n\n' + err); }
  }
  if (links.length) insertLinks(v, links);
}

// ---------------------------------------------------------------- watch for changes on disk

let checking = false;
async function checkDisk() {
  if (checking || restoring) return;
  checking = true;
  try {
    const list = tabs.filter((t) => t.path && t.admin !== 'read'); // those can't be looked at
    if (!list.length) return;
    const stats = await P.statFiles(list.map((t) => t.path));
    for (let i = 0; i < list.length; i++) {
      const t = list[i], st = stats[i];
      if (!tabs.includes(t)) continue;
      if (!st) {
        if (!t.goneNotified) {
          t.goneNotified = true;
          t.banner = { kind: 'deleted' };
          t.saved = null; // there's no saved file to get back to
          if (!t.dirty && !t.readOnly) { t.dirty = true; renderTabs(); refreshTitle(); scheduleSession(); }
          renderBanner();
        }
        continue;
      }
      t.goneNotified = false;
      if (!t.stat) { t.stat = st; continue; }
      if (st.modified === t.stat.modified && st.size === t.stat.size) continue;
      t.stat = st;
      if (t.binary) {
        try { const o = await P.openFile(t.path); if (o.kind === 'binary') { replaceDoc(t, binaryText(o)); flash(`Reloaded ${t.name}`); } } catch { /* ignore */ }
        continue;
      }
      let disk;
      try {
        const f = await P.readFileText(t.path);
        disk = f.text.replace(/\r\n?/g, '\n');
        if (f.encoding !== t.savedEncoding) {
          if (t.encoding === t.savedEncoding) t.encoding = f.encoding;
          t.savedEncoding = f.encoding;
          if (t === cur()) refreshChrome();
        }
        const eol = eolOf(f.text);
        if (eol !== t.savedEol) {
          if (t.eol === t.savedEol) t.eol = eol;
          t.savedEol = eol;
          if (t === cur()) refreshChrome();
        }
      } catch { continue; }
      const h = S.hash(disk);
      const wasDirty = t.dirty, before = t.saved;
      if (wasDirty) { t.saved = textOf(disk); refreshDirty(t); if (!t.dirty) scheduleSession(); }
      if (h === t.baseHash) continue;
      if (!wasDirty) {
        t.saved = textOf(disk);
        replaceDoc(t, disk);
        t.dirty = false;
        t.baseHash = h;
        renderTabs(); refreshTitle();
        if (t === cur()) refreshOutline();
        flash(t.readOnly ? `Updated ${t.name}: it was saved in another window` : `Reloaded ${t.name}: it was changed by another program`);
        scheduleSession();
      } else if (before && sameText(before, t.saved)) {
        t.baseHash = h; // only the blank space at its end changed
      } else {
        t.banner = { kind: 'external', disk };
        renderBanner();
      }
    }
  } finally { checking = false; }
}
setInterval(() => { if (document.hasFocus()) checkDisk(); }, 2000);
window.addEventListener('focus', () => checkDisk());

// ---------------------------------------------------------------- command palette

/** Every item of the menus: { menu, prefix (of its submenu), label, cmd, keys, disabled }. */
function menuItems() {
  const out = [];
  const walk = (menu, prefix, items) => {
    for (const it of items) {
      if (it === '-' || !Array.isArray(it)) continue;
      const [label, cmd, keys, , disabled] = it;
      if (cmd && typeof cmd === 'object' && cmd.sub) {
        const sub = disabled ? null : cmd.sub();
        if (Array.isArray(sub)) walk(menu, prefix + label.replace(/…$/, '') + ' › ', sub);
      } else out.push({ menu, prefix, label, cmd, keys, disabled });
    }
  };
  for (const [name, m] of Object.entries(menus)) walk(name, '', typeof m === 'function' ? m() : m);
  return out;
}

function paletteItems() {
  const go = (cmd) => () => (typeof cmd === 'function' ? cmd() : run(cmd));
  const out = menuItems().filter((it) => !it.disabled).map((it) => ({ label: it.menu + ': ' + it.prefix + it.label, keys: it.keys, run: go(it.cmd) }));
  const add = (prefix, items) => { for (const [label, cmd, keys] of items) out.push({ label: prefix + label, keys, run: go(cmd) }); };
  add('File: ', NOT_IN_MENUS);
  add('Theme: ', Object.entries(T.themes).map(([id, t]) => [t.name, () => setSetting('theme', id), '']));
  tabs.forEach((t, i) => out.push({ label: 'Go to tab: ' + t.name, keys: t.path ? P.dirName(t.path) : '', run: () => activate(i) }));
  return out;
}
function showPalette() { closePopup(); openPalette(paletteItems()); }

// ---------------------------------------------------------------- find in files hookup

initSearch({ settings, setSetting });
initSearchWindow({
  settings, setSetting, flash, views,
  view: ev,
  /** The file being searched, and why its text can't be searched or its lines filtered, if so. */
  file: () => {
    const tab = cur(), board = L.isCanvas(tab?.lang) && modeNow() === 'rendered';
    return {
      tab, side: pane.n,
      noSearch: board ? 'Switch to Source mode (Ctrl+/) to search a canvas' : '',
      noFilter: tab?.diffOn ? 'Close the comparison to filter its lines' : modeNow() === 'rendered' ? 'Switch to Source mode to see the filter in the text' : ''
    };
  },
  toSource: () => setMode('source'),
  usePaneOf: (v) => { const p = paneOf(v); if (p) focusPane(p); },
  /** The lines a filter kept, in a new tab: as private as the file they're from. */
  async openKept(text) {
    const from = cur(), dot = from.name.lastIndexOf('.'), end = dot > 0 ? from.name.slice(dot) : '';
    const tab = await makeTab({ name: `${end ? from.name.slice(0, dot) : from.name} filtered${end}`, text, dirty: true, lang: from.lang, langLocked: from.langLocked, mode: 'source', eol: from.eol });
    tab.secure = !!from.secure;
    if (from.admin === 'read') tab.admin = 'read';
    addTab(tab);
  }
});
initFindInFiles({
  settings,
  currentPath: () => cur()?.path,
  async openAt(path, line, col, len) {
    await openPaths([path]);
    const t = cur();
    if (!t || !P.samePath(t.path, path)) return;
    const doc = view.state.doc;
    if (line > doc.lines) return;
    const from = Math.min(doc.line(line).from + col, doc.length);
    view.dispatch({ selection: { anchor: from, head: Math.min(from + len, doc.length) }, effects: EditorView.scrollIntoView(from, { y: 'center' }) });
    view.focus();
  },
  replaceInTab(path, fn) {
    const t = tabs.find((x) => x.path && !x.readOnly && P.samePath(x.path, path));
    if (!t) return null;
    const before = masterState(t).doc.toString();
    const after = fn(before);
    if (after === before) return false;
    replaceDoc(t, after);
    refreshDirty(t);
    scheduleSession();
    return true;
  }
});

/** Pictures dropped on the text of a Markdown note are linked there. Everything else opens, wherever it's dropped. */
function dropFiles(paths, x, y) {
  const over = vaultDropDirAt(x, y);
  if (over && settings.sideTab === 'vault') { copyIntoVault(paths, over.dir); return; }
  const text = document.elementFromPoint(x, y)?.closest('.cm-editor');
  const v = text && views().find((one) => one.dom.contains(text)), tab = v && tabOfView(v);
  const link = tab && L.isMarkdown(tab.lang) && !v.state.readOnly ? paths.filter(isImagePath) : [];
  const open = paths.filter((p) => !link.includes(p));
  if (link.length) insertImageFiles(link, v);
  if (open.length) openPaths(open, { to: isSplit() ? zoneAt({ x, y })?.p : null });
}

// Files dropped onto the window.
if (P.isTauri) {
  getCurrentWebview().onDragDropEvent((e) => {
    if (e.payload.type !== 'drop' || !e.payload.paths?.length) return;
    // Windows gives the place in screen pixels. On Linux it's in the page's own already, whatever the type says.
    const { x, y } = e.payload.position, scale = P.isWindows ? devicePixelRatio : 1;
    dropFiles(e.payload.paths, x / scale, y / scale);
  }).catch(() => {});
}

start().catch((e) => { console.error(e); P.showError('ForgePad could not start.\n\n' + (e?.message || e)); });

// Handy for debugging from devtools.
window.forgePad = window.forgeNotes = { get view() { return view; }, tabs, session: () => sessionId, settings, openPaths, save, run, lineTools, ev: () => ev(), pasteAsImage, openDiff, standaloneHtml, exportPdf: cmdPrint, suggestedName: () => suggestedName(cur()) };
