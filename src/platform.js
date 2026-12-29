// Thin wrapper over Tauri so the rest of the app never touches it directly.
// In a plain browser (npm run dev, for UI work) a small localStorage-backed
// fake file system stands in, so every feature can be clicked through.
import { frameDialog } from './dialog.js';
import { showDialog } from './float.js';
import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { emit, emitTo } from '@tauri-apps/api/event';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import * as dialog from '@tauri-apps/plugin-dialog';

export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
export const isWindows = typeof navigator !== 'undefined' && /Win/.test(navigator.platform);
/** Keeps or removes Windows' Emoji item in the right-click menu. */
export const setEmojiMenu = (on) => (isTauri && isWindows ? invoke('set_emoji_menu', { on }).catch(() => {}) : Promise.resolve());

const FILTERS = [
  { name: 'All files', extensions: ['*'] },
  { name: 'Markdown', extensions: ['md', 'markdown', 'mdown', 'mkd'] },
  { name: 'Text', extensions: ['txt', 'log'] },
  { name: 'JavaScript', extensions: ['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx'] },
  { name: 'PHP', extensions: ['php', 'phtml'] },
  { name: 'Shell', extensions: ['sh', 'bash', 'zsh'] },
  { name: 'JSON', extensions: ['json'] }
];

export const sep = isWindows ? '\\' : '/';
export const baseName = (p) => p.split(/[\\/]/).pop();
export const dirName = (p) => p.slice(0, Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')));
export const join = (...parts) => parts.filter(Boolean).join(sep).replace(/[\\/]+/g, sep);
export const samePath = (a, b) => !!a && !!b && (isWindows || /^[a-zA-Z]:/.test(a) ? a.toLowerCase() === b.toLowerCase() : a === b);
/** A path with its "." and ".." steps worked out, as text: "/a/b/../c" is "/a/c". Links in it aren't followed. */
export function resolvePath(p) {
  const s = p.replace(/\\/g, '/'), root = /^([a-zA-Z]:)?\//.exec(s)?.[0] || '', out = [];
  for (const part of s.slice(root.length).split('/')) {
    if (part === '..') { if (out.length && out[out.length - 1] !== '..') out.pop(); else if (!root) out.push('..'); }
    else if (part && part !== '.') out.push(part);
  }
  return root + out.join('/');
}
/** True when `p` is inside folder `dir`. */
export const inside = (p, dir) => {
  if (!p || !dir) return false;
  const norm = (s) => (isWindows ? s.toLowerCase() : s).replace(/[\\/]+/g, '/').replace(/\/$/, '');
  return norm(p).startsWith(norm(dir) + '/');
};

// ------------------------------------------------------------ browser fake FS
const mem = {
  get: (p) => localStorage.getItem('fs:' + p),
  set: (p, v) => { localStorage.setItem('fs:' + p, v); localStorage.setItem('mt:' + p, String(Date.now())); },
  del: (p) => localStorage.removeItem('fs:' + p),
  keys: () => Object.keys(localStorage).filter((k) => k.startsWith('fs:')).map((k) => k.slice(3))
};

// ------------------------------------------------------------ files
export async function readText(path) {
  if (!isTauri) { const v = mem.get(path); if (v == null) throw new Error('not found'); return v; }
  return invoke('read_text', { path });
}
/** A file's text and the encoding it's in: { text, encoding }. */
export async function readFileText(path) {
  if (!isTauri) return { text: await readText(path), encoding: 'UTF-8' };
  return invoke('read_file_text', { path });
}
/** The encodings a file can be saved in (src-tauri/src/encoding.rs). */
export const ENCODINGS = ['UTF-8', 'UTF-8 BOM', 'UTF-16 LE', 'UTF-16 BE', 'Windows-1252'];
/** The character that an encoding lacks, if that's why a file wasn't written. */
export const cantEncode = (e) => /CANT_ENCODE:(.)/su.exec(String(e?.message || e))?.[1];
export async function writeText(path, contents, secure = false, encoding = 'UTF-8') {
  if (!isTauri) { mem.set(path, contents); return; }
  return invoke('write_text', { path, contents, secure, encoding });
}
// Files only an administrator may read or change (src-tauri/src/elevated.rs). The system asks for the
// password, or on Windows for permission; ForgePad itself never runs with more rights.
export const canWriteAsAdmin = isTauri;
export const canReadAsAdmin = isTauri && !isWindows;
export const ADMIN_CANCELLED = 'ADMIN_CANCELLED'; // the person gave up at the password
export const writeTextAsAdmin = (path, contents, secure = false, encoding = 'UTF-8') => invoke('write_text_as_admin', { path, contents, secure, encoding });
export const openFileAsAdmin = (path) => invoke('open_file_as_admin', { path });
/** Did reading or writing fail for lack of permission? The number is the system's own, whatever its language. */
export const isDenied = (e) => (isWindows ? /\(os error 5\)/ : /\(os error (1|13)\)/).test(String(e?.message || e));
export async function removeFile(path) {
  if (!isTauri) { mem.del(path); return; }
  return invoke('remove_file', { path });
}
export async function makeDir(path) {
  if (!isTauri) { localStorage.setItem('dir:' + path, '1'); return; }
  return invoke('make_dir', { path });
}
export async function exists(path) {
  if (!isTauri) return mem.get(path) != null || mem.keys().some((k) => k.startsWith(path + '/'));
  return invoke('path_exists', { path });
}
/** [{ name, path, dir, size, modified }] for one folder level. */
export async function listDir(path) {
  if (!isTauri) {
    return mem.keys().filter((k) => k.startsWith(path + '/') && !k.slice(path.length + 1).includes('/'))
      .map((k) => ({ name: baseName(k), path: k, dir: false, size: mem.get(k).length, modified: 0 }));
  }
  return invoke('list_dir', { path });
}
export async function appPaths() {
  if (!isTauri) return { config: '/config', default_vault: '/vault' };
  return invoke('app_paths');
}
export async function gzWrite(path, contents, original, secure = false) {
  if (!isTauri) { mem.set(path, JSON.stringify({ original, contents })); return; }
  return invoke('gz_write', { path, contents, original, secure });
}
export async function gzRead(path) {
  if (!isTauri) return JSON.parse(mem.get(path)).contents;
  return invoke('gz_read', { path });
}
/** Saved versions of `original` in `dir`, oldest first. */
export async function listVersions(dir, stem, original) {
  if (!isTauri) {
    return (await listDir(dir)).filter((f) => f.name.startsWith(stem + '_') && JSON.parse(mem.get(f.path)).original === original)
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  return invoke('list_versions', { dir, stem, original });
}
/**
 * The address a picture file is shown from. JPEG XL goes through ForgePad's own decoder
 * (the fpimg scheme, see src-tauri/src/jxl.rs), as not every webview draws it.
 */
export function pictureUrl(file) {
  return convertFileSrc(file, /\.jxl$/i.test(file) ? 'fpimg' : 'asset');
}
/** A picture from the web as { mime, data } (base64). Only for notes that may show web pictures. */
export const fetchPicture = (url) => invoke('fetch_picture', { url });
/** The web page the clipboard's HTML came from, { url, html }, or null. `html` is null where the paste itself has it in full. */
export const clipboardSource = () => (isTauri ? invoke('clipboard_source').catch(() => null) : Promise.resolve(null));
/** A file address from pictureUrl(), from either scheme. */
export const isFileUrl = (url) => /^(https?:\/\/(asset|fpimg)\.localhost\/|(asset|fpimg):)/i.test(url || '');

/** A picture drawn on white and saved as JPEG: base64, for exports of JPEG XL pictures. */
export async function jpegBase64(url, quality = 0.92) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = url;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.naturalWidth || 1; c.height = img.naturalHeight || 1;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); // JPEG has no transparency
  g.drawImage(img, 0, 0);
  return c.toDataURL('image/jpeg', quality).split(',')[1];
}

export async function startupFiles() {
  return isTauri ? invoke('startup_files') : [];
}
export async function listNotes(path) {
  if (!isTauri) {
    // Build a tree from the fake FS: file keys plus folder markers ("dir:" keys).
    const dirs = Object.keys(localStorage).filter((k) => k.startsWith('dir:')).map((k) => k.slice(4));
    const root = { children: [] };
    const nodes = new Map([[path, root]]);
    const ensure = (dir) => {
      if (nodes.has(dir)) return nodes.get(dir);
      const parent = ensure(dirName(dir));
      const n = { name: baseName(dir), path: dir, dir: true, secure: fakeSecure(dir), children: [] };
      parent.children.push(n);
      nodes.set(dir, n);
      return n;
    };
    for (const d of dirs) if (d.startsWith(path + '/') && !d.slice(path.length).includes('/.')) ensure(d);
    for (const k of mem.keys()) {
      if (!k.startsWith(path + '/') || k.slice(path.length).includes('/.')) continue;
      ensure(dirName(k)).children.push({ name: baseName(k), path: k, dir: false, secure: fakeSecure(k), children: [] });
    }
    const sort = (n) => { n.children.sort((a, b) => (b.dir - a.dir) || a.name.toLowerCase().localeCompare(b.name.toLowerCase())); n.children.forEach(sort); };
    sort(root);
    return root.children;
  }
  return invoke('list_notes', { path });
}
/** Spell-check languages (Hunspell names like en_CA); [] = system default. Linux only. */
export async function setSpellLanguages(enabled, langs) {
  if (!isTauri) return;
  return invoke('set_spell_languages', { enabled, langs });
}
/** Renames or moves a file or folder; fails if the target exists. */
export async function renamePath(from, to) {
  if (!isTauri) {
    if (mem.get(to) != null || localStorage.getItem('dir:' + to) != null) throw new Error(to + ' already exists');
    if (mem.get(from) != null) { mem.set(to, mem.get(from)); mem.del(from); return; }
    for (const k of mem.keys()) if (k.startsWith(from + '/')) { mem.set(to + k.slice(from.length), mem.get(k)); mem.del(k); }
    for (const k of Object.keys(localStorage)) if (k === 'dir:' + from || k.startsWith('dir:' + from + '/')) { localStorage.setItem('dir:' + to + k.slice(4 + from.length), '1'); localStorage.removeItem(k); }
    return;
  }
  return invoke('rename_path', { from, to });
}
/** Moves a file or folder to the Recycle Bin / Trash. */
export async function trashPath(path) {
  if (!isTauri) {
    mem.del(path);
    for (const k of mem.keys()) if (k.startsWith(path + '/')) mem.del(k);
    for (const k of Object.keys(localStorage)) if (k === 'dir:' + path || k.startsWith('dir:' + path + '/')) localStorage.removeItem(k);
    return;
  }
  return invoke('trash_path', { path });
}
/** Shows a file or folder in the system file manager. */
export async function revealPath(path) {
  if (!isTauri) { console.log('reveal', path); return; }
  return invoke('reveal_path', { path });
}

// ------------------------------------------------------------ dialogs
export async function pickFiles(filters = FILTERS, title = undefined) {
  if (!isTauri) return [];
  const r = await dialog.open({ multiple: true, directory: false, filters, title });
  if (!r) return [];
  return Array.isArray(r) ? r : [r];
}
export async function pickFolder(defaultPath) {
  if (!isTauri) return window.prompt('Folder path', defaultPath || '/vault');
  return dialog.open({ directory: true, multiple: false, defaultPath });
}
export async function pickSavePath(defaultPath, filters = FILTERS) {
  if (!isTauri) return window.prompt('Save as', defaultPath);
  return dialog.save({ defaultPath, filters });
}
// Message boxes are drawn by ForgePad (themed, and the same on every desktop);
// only file and folder pickers use the system's own dialogs.
function box(msg, buttons, { kind = 'info', title = 'ForgePad' } = {}) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'modal-wrap';
    const m = document.createElement('div');
    m.className = 'modal msgbox ' + kind;
    m.setAttribute('role', 'alertdialog');
    m.innerHTML = '<h2></h2><p class="mb-text"></p><div class="modal-actions"></div>';
    m.querySelector('h2').textContent = title;
    m.querySelector('.mb-text').textContent = String(msg);
    const acts = m.querySelector('.modal-actions');
    const prev = document.activeElement;
    const done = (v) => { shown.close(); document.removeEventListener('keydown', key, true); prev?.focus?.(); resolve(v); };
    let primary;
    for (const b of buttons) {
      const el = acts.appendChild(document.createElement('button'));
      el.className = 'bt' + (b.primary ? ' primary' : '');
      el.textContent = b.label;
      el.onclick = () => done(b.value);
      if (b.primary) primary = el;
    }
    const cancel = buttons.find((b) => b.cancel) || buttons[buttons.length - 1];
    const key = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(cancel.value); }
    };
    document.addEventListener('keydown', key, true);
    wrap.appendChild(m);
    frameDialog(m, () => done(cancel.value));
    const shown = showDialog(wrap, { onClose: () => done(cancel.value) });
    (primary || acts.lastChild).focus();
  });
}
/** Three-way prompt used when closing a dirty tab: 'save' | 'discard' | 'cancel'. */
export function askSaveChanges(name) {
  return box(`Save changes to “${name}” before closing?`, [
    { label: "Don't save", value: 'discard' },
    { label: 'Cancel', value: 'cancel', cancel: true },
    { label: 'Save', value: 'save', primary: true }
  ], { kind: 'warning' });
}
/** For a file that's open in another window: 'go' to it, open it 'read' only here, or 'cancel'. */
export function askOpenElsewhere(name) {
  return box(`“${name}” is open in another ForgePad window.\n\nGo to that window, or open a read-only copy here? The copy follows what is saved there.`, [
    { label: 'Cancel', value: 'cancel', cancel: true },
    { label: 'Read-only', value: 'read' },
    { label: 'Go to it', value: 'go', primary: true }
  ]);
}
export function confirm(msg, okLabel = 'OK') {
  return box(msg, [{ label: 'Cancel', value: false, cancel: true }, { label: okLabel, value: true, primary: true }], { kind: 'warning' });
}
export async function showError(msg) {
  await box(msg, [{ label: 'OK', value: true, primary: true, cancel: true }], { kind: 'error' });
}
export async function showInfo(msg) {
  await box(msg, [{ label: 'OK', value: true, primary: true, cancel: true }]);
}

// ------------------------------------------------------------ window
export async function printWindow() {
  if (!isTauri) { window.print(); return; }
  return invoke('print_window');
}
/** Writes what printing would give to a PDF file, without a print window. `page` in inches. */
export async function printPdf(path, page) {
  if (!isTauri) { window.print(); return; }
  return invoke('print_pdf', { path, page });
}
export function setTitle(title) {
  document.title = title;
  if (isTauri) getCurrentWindow().setTitle(title).catch(() => {});
}
/** Matches the system-drawn title bar to the app theme ('dark' or 'light'). */
export function setWindowTheme(theme) {
  if (!isTauri) return;
  // On Windows a Rust command also redraws the title bar when the window isn't active.
  if (isWindows) invoke('set_title_bar_theme', { dark: theme === 'dark' }).catch(() => {});
  else getCurrentWindow().setTheme(theme).catch(() => {});
}
/** Closes this window, as its X does. */
export const closeWindow = () => (isTauri ? getCurrentWindow().close() : window.close());
/** Closes this window at once, without onCloseRequested. */
export const destroyWindow = () => (isTauri ? getCurrentWindow().destroy() : window.close());

// ------------------------------------------------------------ several windows (src-tauri/src/multiwindow.rs)
// The browser preview has one window, so there these say that it's alone.
export const ownLabel = isTauri ? getCurrentWindow().label : 'main';
/** What this window starts with: null for the first one, else { tab, from, reply } | { restore } | {}. */
export const windowInit = () => (isTauri ? invoke('window_init') : Promise.resolve(null));
/** Tells the other windows' side what is open here. */
export const windowReport = (r) => (isTauri ? invoke('window_report', r) : Promise.resolve());
/** The other windows, the one used last first: [{ label, name, tabs, session, first }]. */
export const otherWindows = async () => (isTauri ? (await invoke('window_list')).filter((w) => !w.own) : []);
/** Is this the oldest window? It does what only one should do, such as the scheduled sync. */
export const isFirstWindow = async () => !isTauri || (await invoke('window_list')).some((w) => w.own && w.first);
/** The other window that has `path` open for editing, or null. */
export const fileOwner = (path) => (isTauri ? invoke('file_owner', { path }) : Promise.resolve(null));
export const focusWindow = (label) => (isTauri ? invoke('window_focus', { label }) : Promise.resolve());
export const openWindow = (init, { session = null, atCursor = false, focus = true } = {}) => {
  if (!isTauri) throw new Error('More windows work only in the desktop app.');
  return invoke('window_open', { init, session, atCursor, focus });
};
/**
 * Hands a tab being dragged to the desktop, with a picture of it under the pointer (tabdrag.rs).
 * False where that can't be done. onTabDrag({ over(place | null), end({ what, label, x, y }) }) hears the rest.
 */
export const startTabDrag = (preview) => (isTauri && !isWindows ? invoke('tab_drag_start', { preview }).catch(() => false) : Promise.resolve(false));
export function onTabDrag({ over, end }) {
  if (!isTauri) return;
  listenHere('tab-drag-over', over);
  listenHere('tab-drag-end', end);
}
/** The other window under the mouse: { known, label, x, y }. Not known on Wayland. */
export const windowUnderCursor = () => invoke('window_under_cursor');

const answers = new Map(); // requests waiting for a reply
const asked = new Map(); // what other windows can ask of this one
let nextAsk = 1;
/** A reply that another window will send with answerWindow(from, id, value). Rejects after `ms`. */
export function expectAnswer(ms) {
  const id = ownLabel + ':' + nextAsk++;
  const answer = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { answers.delete(id); reject(new Error('The other window didn’t answer.')); }, ms);
    answers.set(id, (m) => { clearTimeout(timer); answers.delete(id); if (m.error) reject(new Error(m.error)); else resolve(m.value); });
  });
  answer.catch(() => {}); // whoever waits for it handles it; without this a late one is an uncaught error
  return { from: ownLabel, id, answer };
}
export const answerWindow = (to, id, value, error) => emitTo(to, 'fp-answer', { id, value, error });
/** Asks another window to do something (see onWindowAsk) and waits for its answer. */
export function askWindow(to, what, data = null, ms = 10000) {
  const { from, id, answer } = expectAnswer(ms);
  return emitTo(to, 'fp-ask', { from, id, what, data }).then(() => answer);
}
/** Tells every other window something, without waiting. */
export const tellWindows = (what, data = null) => (isTauri ? emit('fp-ask', { from: ownLabel, id: null, what, data }).catch(() => {}) : Promise.resolve());
/** fn(data, from) does what other windows ask or tell under the name `what`; its result is the answer. */
export const onWindowAsk = (what, fn) => { asked.set(what, fn); };
if (isTauri) {
  listenHere('fp-answer', (m) => answers.get(m.id)?.(m));
  listenHere('fp-ask', async ({ from, id, what, data }) => {
    if (from === ownLabel || !asked.has(what)) return;
    try { const value = await asked.get(what)(data, from); if (id) await answerWindow(from, id, value ?? null); }
    catch (e) { console.warn('window request failed', what, e); if (id) answerWindow(from, id, null, String(e?.message || e)); }
  });
}
/** Writes this window's changed settings into settings.json, leaving other windows' changes alone. */
export async function mergeSettings(path, changes, removed, all) {
  if (!isTauri) { mem.set(path, JSON.stringify(all, null, 2)); return; }
  return invoke('merge_settings', { path, changes, removed, all });
}

/** cb runs before the window closes; the session is flushed there. When it gives false, the window stays. */
export function onCloseRequested(cb) {
  if (isTauri) getCurrentWindow().onCloseRequested(async (e) => { if ((await cb()) === false) e.preventDefault(); });
  else window.addEventListener('beforeunload', () => { cb(); });
}

/**
 * Every Markdown note under root: [{ path, text, modified, stamp }]. `known` is { path: stamp } from
 * the last time; a note that hasn't changed since comes with `text` null. A secure note has no stamp.
 */
export async function readNotes(root, known = {}) {
  if (isTauri) return invoke('read_notes', { root, known });
  const out = [];
  for (const k of Object.keys(localStorage)) {
    if (!k.startsWith('fs:')) continue;
    const path = k.slice(3);
    if (!/\.(md|markdown)$/i.test(path) || !inside(path, root) || /\/\./.test(path.slice(root.length))) continue;
    out.push({ path, text: localStorage.getItem(k), modified: Number(localStorage.getItem('mt:' + path)) || 0 });
  }
  return out;
}

// ------------------------------------------------------------ search, watching, images
/** Find in Files. Returns { files: [{ path, hits: [{ line, col, len, text }] }], total, scanned, truncated }. */
export async function searchFiles(root, query, { regex = false, caseSensitive = false, wholeWord = false, exts = [], maxHits = 5000 } = {}) {
  if (isTauri) return invoke('search_files', { root, query, regex, caseSensitive, wholeWord, exts, maxHits });
  let src = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (wholeWord) src = `\\b(?:${src})\\b`;
  const re = new RegExp(src, caseSensitive ? 'g' : 'gi');
  const files = [];
  let total = 0, scanned = 0;
  for (const k of mem.keys().filter((k) => k.startsWith(root + '/') && !k.slice(root.length).includes('/.')).sort()) {
    const ext = (k.split('.').pop() || '').toLowerCase();
    if (exts.length && !exts.includes(ext)) continue;
    scanned++;
    const hits = [];
    mem.get(k).split('\n').forEach((line, i) => {
      for (const m of line.matchAll(re)) if (m[0]) { hits.push({ line: i + 1, col: m.index, len: m[0].length, text: line }); total++; }
    });
    if (hits.length) files.push({ path: k, hits });
  }
  return { files, total, scanned, truncated: false };
}
/** [{ modified, size } | null] per path. */
export async function statFiles(paths) {
  if (isTauri) return invoke('stat_files', { paths });
  return paths.map((p) => { const v = mem.get(p); return v == null ? null : { modified: Number(localStorage.getItem('mt:' + p) || 0), size: v.length }; });
}
export async function writeBase64(path, data) {
  if (!isTauri) { mem.set(path, 'data:image/png;base64,' + data); return; }
  return invoke('write_base64', { path, data });
}
export async function copyFile(from, to) {
  if (!isTauri) { mem.set(to, mem.get(from) || ''); return; }
  return invoke('copy_file', { from, to });
}

/** Opens a file: { kind: 'text', text } or, for binary files, { kind: 'binary', hex, size, shown }. */
export async function openFile(path) {
  if (isTauri) return invoke('open_file', { path });
  const v = mem.get(path);
  if (v == null) throw new Error('not found');
  if (!v.includes('\u0000')) return { kind: 'text', text: v, secure: fakeSecure(path) };
  const bytes = [...v].map((c) => c.charCodeAt(0) & 0xff);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 16) {
    const ch = bytes.slice(i, i + 16);
    let h = '';
    for (let j = 0; j < 16; j++) { if (j === 8) h += ' '; h += j < ch.length ? ch[j].toString(16).toUpperCase().padStart(2, '0') + ' ' : '   '; }
    hex += i.toString(16).toUpperCase().padStart(8, '0') + '  ' + h + ' ' + ch.map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.')).join('') + '\n';
  }
  return { kind: 'binary', hex, size: bytes.length, shown: bytes.length };
}

// ------------------------------------------------------------ vault backup (SFTP)
const needApp = () => { throw new Error('Backup works only in the desktop app.'); };
export async function pickKeyFile(defaultPath) {
  if (!isTauri) return window.prompt('Key file', defaultPath || '~/.ssh/id_ed25519');
  return dialog.open({ multiple: false, directory: false, defaultPath });
}
export async function backupTest(config, passphrase) {
  if (!isTauri) needApp();
  return invoke('backup_test', { config, passphrase: passphrase || null });
}
export async function backupRun(config, vault, stateDir, passphrase, full = false, device, closing = false, allowDeletes = false) {
  if (!isTauri) needApp();
  return invoke('backup_run', { config, vault, stateDir, passphrase: passphrase || null, full, device, closing, allowDeletes });
}
export async function savePassphrase(config, passphrase) {
  if (!isTauri) needApp();
  return invoke('backup_save_passphrase', { config, passphrase });
}
export async function forgetPassphrase(config) {
  if (!isTauri) return;
  return invoke('backup_forget_passphrase', { config });
}
export async function hasPassphrase(config) {
  return isTauri ? invoke('backup_has_passphrase', { config }) : false;
}
/** Whether the right-click menu may offer Paste as image (a Markdown note has the focus). */
export const setPicturePaste = (on) => (isTauri ? invoke('set_picture_paste', { on }).catch(() => {}) : Promise.resolve());
/** The picture on the clipboard as onPasteAsImage gets it, or null; without `read`, only what kind it is. */
export const pictureClip = (read) => (isTauri ? invoke('picture_clip', { read }).catch(() => null) : Promise.resolve(null));
/** Events for this window. (The API's own listen() would also hear those meant for the others.) */
function listenHere(name, cb) { return getCurrentWebviewWindow().listen(name, (e) => cb(e.payload)); }
/** cb(clip) when Paste as image is chosen: { kind: 'files', paths } | { kind: 'image', png } | { kind: 'web', url }. */
export function onPasteAsImage(cb) {
  if (!isTauri) return;
  listenHere('paste-as-image', cb);
}
/** cb(paths) when ForgePad is started again with files that should open in this window. */
export function onOpenFiles(cb) {
  if (!isTauri) return;
  listenHere('open-files', cb);
}
/** cb({ done, total, file }) while a backup runs. */
export function onBackupProgress(cb) {
  if (!isTauri) return;
  listenHere('backup-progress', cb);
}

// ------------------------------------------------------------ secure folders (age)
// The browser preview fakes them: a "sec:" key marks a secure folder, nothing is encrypted.
const fakeSecure = (p) => Object.keys(localStorage).some((k) => k.startsWith('sec:') && (p === k.slice(4) || inside(p, k.slice(4))));
let fakeUnlocked = false;
export async function secureStatus(vault) {
  if (!isTauri) return { configured: !!localStorage.getItem('seckey'), unlocked: fakeUnlocked };
  return invoke('secure_status', { vault });
}
export async function secureSetup(vault, passphrase) {
  if (!isTauri) { localStorage.setItem('seckey', passphrase); fakeUnlocked = true; return; }
  return invoke('secure_setup', { vault, passphrase });
}
export async function secureUnlock(vault, passphrase) {
  if (!isTauri) { if (passphrase !== localStorage.getItem('seckey')) throw 'SECURE_WRONG'; fakeUnlocked = true; return; }
  return invoke('secure_unlock', { vault, passphrase });
}
export async function secureLock() { if (!isTauri) { fakeUnlocked = false; return; } return invoke('secure_lock'); }
export async function secureRemember(vault, passphrase) { if (isTauri) return invoke('secure_remember', { vault, passphrase }); }
export async function secureUnlockSaved(vault) { return isTauri ? invoke('secure_unlock_saved', { vault }) : false; }
export async function secureHasSaved(vault) { return isTauri ? invoke('secure_has_saved', { vault }) : false; }
export async function makeSecureDir(path) {
  if (!isTauri) { if (!fakeUnlocked) throw 'SECURE_LOCKED'; localStorage.setItem('dir:' + path, '1'); localStorage.setItem('sec:' + path, '1'); return 0; }
  return invoke('make_secure_dir', { path });
}
export async function secureFix(path) { return isTauri ? invoke('secure_fix', { path }) : 0; }
export async function isSecure(path) { return isTauri ? invoke('is_secure', { path }) : fakeSecure(path); }
export async function backupListRemote(config, passphrase) {
  if (!isTauri) needApp();
  return invoke('backup_list_remote', { config, passphrase: passphrase || null });
}
export async function backupFetch(config, passphrase, rel, trashed = false) {
  if (!isTauri) needApp();
  return invoke('backup_fetch', { config, passphrase: passphrase || null, rel, trashed });
}
export async function backupRestore(config, passphrase, dest, rels, trashed = false, all = false) {
  if (!isTauri) needApp();
  return invoke('backup_restore', { config, passphrase: passphrase || null, dest, rels, trashed, all });
}
export async function deviceName() { return isTauri ? invoke('device_name') : 'this browser'; }
/** False in builds without an update key (local and dev builds), which can't install updates. */
export async function canUpdate() { return isTauri ? invoke('can_update') : false; }
/** Whether `path` is really in the vault: no "..", and no link on the way that leads out. */
export async function insideVault(vault, path) {
  if (path.split(/[\\/]/).includes('..') || !inside(path, vault)) return false;
  return isTauri ? invoke('inside_vault', { vault, path }) : true;
}
/** Opens an http(s) link in the default browser. */
export async function openUrl(url) {
  if (!/^https?:\/\//i.test(url)) throw new Error('Only web links (http/https) can be opened.');
  if (!isTauri) { window.open(url, '_blank', 'noopener'); return; }
  return invoke('open_url', { url });
}
/** Opens a document (image, PDF, ...) in the system's default app. Program files are refused. */
export async function openFileDefault(path) {
  if (!isTauri) { console.log('open default', path); return; }
  return invoke('open_file_default', { path });
}
