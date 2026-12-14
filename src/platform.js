// Thin wrapper over Tauri so the rest of the app never touches it directly.
// When opened in a plain browser (npm run dev, for UI work) it falls back to
// localStorage and browser dialogs.
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import * as dialog from '@tauri-apps/plugin-dialog';

export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

const FILTERS = [
  { name: 'All files', extensions: ['*'] },
  { name: 'Markdown', extensions: ['md', 'markdown', 'mdown', 'mkd'] },
  { name: 'Text', extensions: ['txt', 'log'] },
  { name: 'JavaScript', extensions: ['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx'] },
  { name: 'PHP', extensions: ['php', 'phtml'] },
  { name: 'Shell', extensions: ['sh', 'bash', 'zsh'] }
];

export const sep = typeof navigator !== 'undefined' && /Win/.test(navigator.platform) ? '\\' : '/';
export const baseName = (p) => p.split(/[\\/]/).pop();
export const dirName = (p) => p.slice(0, Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')));

export async function readText(path) {
  return invoke('read_text', { path });
}

export async function writeText(path, contents) {
  if (!isTauri) throw new Error('Saving to disk needs the desktop app.');
  return invoke('write_text', { path, contents });
}

export async function loadSession() {
  if (!isTauri) return localStorage.getItem('fieldnotes-session');
  return invoke('load_session');
}

export async function saveSession(json) {
  if (!isTauri) { localStorage.setItem('fieldnotes-session', json); return; }
  return invoke('save_session', { json });
}

export async function startupFiles() {
  return isTauri ? invoke('startup_files') : [];
}

export async function listNotes(path) {
  return isTauri ? invoke('list_notes', { path }) : [];
}

/** Returns an array of paths (possibly empty). */
export async function pickFiles() {
  if (!isTauri) return [];
  const r = await dialog.open({ multiple: true, directory: false, filters: FILTERS });
  if (!r) return [];
  return Array.isArray(r) ? r : [r];
}

export async function pickFolder() {
  if (!isTauri) return null;
  return dialog.open({ directory: true, multiple: false });
}

export async function pickSavePath(defaultPath, filters = FILTERS) {
  if (!isTauri) return null;
  return dialog.save({ defaultPath, filters });
}

/** Three-way prompt used when closing a dirty tab: 'save' | 'discard' | 'cancel'. */
export async function askSaveChanges(name) {
  if (!isTauri) {
    if (window.confirm(`Save changes to ${name}?`)) return 'save';
    return window.confirm('Discard changes?') ? 'discard' : 'cancel';
  }
  const r = await dialog.message(`Save changes to “${name}” before closing?`, {
    title: 'Field Notes',
    kind: 'warning',
    buttons: { yes: 'Save', no: "Don't save", cancel: 'Cancel' }
  });
  if (r === 'Yes' || r === 'Save') return 'save';
  if (r === 'No' || r === "Don't save") return 'discard';
  return 'cancel';
}

export async function showError(msg) {
  if (!isTauri) { window.alert(msg); return; }
  await dialog.message(String(msg), { title: 'Field Notes', kind: 'error' });
}

export async function printWindow() {
  if (!isTauri) { window.print(); return; }
  return invoke('print_window');
}

export function setTitle(title) {
  document.title = title;
  if (isTauri) getCurrentWindow().setTitle(title).catch(() => {});
}

/** cb runs before the window closes; the session is flushed there. */
export function onCloseRequested(cb) {
  if (isTauri) {
    getCurrentWindow().onCloseRequested(async () => { await cb(); });
  } else {
    window.addEventListener('beforeunload', () => { cb(); });
  }
}
