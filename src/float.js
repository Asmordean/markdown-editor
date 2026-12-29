// Dialogs in windows of their own, so they can be dragged off the text and to another screen. The page opens an
// empty window (window.open; multiwindow.rs makes it a ForgePad one) and moves the dialog's elements there. That
// window shares this page's process and JavaScript, so the dialogs' code works on them as if they were still here.
// Where that can't be done, or Preferences turn it off, a dialog shows over the page as before.
import { invoke, isTauri as runsInTauri } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { initTips } from './tips.js';

const isTauri = runsInTauri(); // not in the browser preview
let app; // see initFloats in main.js
const floats = []; // the open ones, oldest first
let made = 0;

const tell = (f, set) => invoke('float_set', { name: f.name, set }).catch((e) => console.error(e));

/**
 * Shows a dialog's element. Returns { focus, close }; close takes the element out again.
 * `onClose` runs for the window's X and for Esc; without it neither does anything.
 * `modeless`: the rest of ForgePad can be used meanwhile. `beside`: opens next to the page's window if there's room.
 * `key`: the name under which its place is remembered.
 */
export function showDialog(el, { onClose = null, modeless = false, beside = false, key = '', title = '' } = {}) {
  // The dialog it's asked from. Before opening the window, as that takes the focus.
  const from = floats.find((o) => o.shown && o.win.document.hasFocus()) || top();
  const win = isTauri && app && app.settings.floatWindows !== false ? openWindow(++made) : null;
  if (!win) {
    document.body.append(el);
    return { focus() {}, close: () => el.remove() };
  }
  const f = { name: 'f' + made, win, el, onClose, modeless, beside, key, title, doc: null, asked: null, sized: false, shown: false, closed: false, at: null, from };
  floats.push(f);
  win.document.body.append(el); // for now, so that the dialog can already be measured and get the focus
  f.late = setTimeout(() => fill(f), 1500); // in case 'float-loaded' doesn't come
  shade();
  return { focus: () => { if (f.shown) tell(f, { focus: true }); }, close: () => close(f) };
}
function openWindow(n) {
  try { return window.open('about:blank#f' + n, 'f' + n, 'width=940,height=700'); } catch { return null; }
}

/** Is this element in a window of its own? */
export const isFloating = (el) => el.ownerDocument !== document;

/** Moves the dialog into the window's page. That page can be replaced while it loads, so this may run again. */
async function fill(f) {
  if (f.closed || f.doc === f.win.document) return;
  clearTimeout(f.late);
  const { win, el } = f, focus = focused(f), doc = f.doc = win.document;
  el.remove(); // open() takes the event listeners off everything in the page
  // An empty page has no doctype, which lays things out by older rules.
  doc.open();
  doc.write('<!doctype html><html><head><title>ForgePad</title></head><body></body></html>');
  doc.close();
  dress(f);
  doc.documentElement.classList.add('measure');
  const loads = [];
  for (const s of document.querySelectorAll('link[rel=stylesheet], style')) {
    const copy = s.cloneNode(true);
    if (s.href) { copy.href = s.href; loads.push(new Promise((r) => { copy.onload = copy.onerror = r; setTimeout(r, 1500); })); }
    doc.head.append(copy);
  }
  doc.body.append(el);
  listen(f, doc);
  if (!app.isWindows) initTips(doc);
  await Promise.all(loads);
  if (f.closed || f.doc !== doc) return;

  // Its natural size. The window has none yet, so nothing can depend on that.
  const box = f.box = el.querySelector('.modal') || el;
  f.most = Math.round(screen.availHeight * 0.85);
  el.style.setProperty('--float-most', f.most + 'px');
  const size = { w: Math.ceil(box.getBoundingClientRect().width), h: Math.ceil(box.getBoundingClientRect().height) };
  f.fills = box.matches('.pf-modal, .hp-modal'); // these have parts that scroll, and use all the room there is
  doc.documentElement.classList.remove('measure');
  doc.documentElement.classList.toggle('fills', f.fills);
  const kept = f.key && app.settings.floatPlaces?.[f.key];
  if (Array.isArray(kept?.size) && kept.size.every((n) => n >= 120 && n < 10000)) { [size.w, size.h] = kept.size; f.sized = true; }
  const over = f.from && !f.from.closed ? f.from.name : null;
  f.shown = true;
  f.asked = { ...size, time: Date.now() };
  await tell(f, { title: f.title = titleOf(f), colour: colourOf(doc), size: [size.w, size.h], show: true, beside: f.beside, over, place: Array.isArray(kept?.at) && kept.at.every(Number.isInteger) ? kept.at : null });
  if (f.closed) return;
  tell(f, { focus: true }); // on its own: GTK ignores it for a window that isn't up yet
  focus();
  new MutationObserver(() => fit(f)).observe(el, { subtree: true, childList: true, characterData: true, attributes: true });
  new win.ResizeObserver(() => fit(f)).observe(box);
  fit(f);
  if (f.key) setTimeout(async () => { if (!f.closed) f.at = await invoke('float_place', { name: f.name }).catch(() => null); }, 500);
}

const titleOf = (f) => f.el.querySelector('h2')?.textContent || f.title || 'ForgePad';
/** The colour behind a page, as [r, g, b]. */
function colourOf(doc) {
  const rgb = doc.defaultView.getComputedStyle(doc.body).backgroundColor.match(/\d+/g)?.slice(0, 3).map(Number);
  return rgb?.length === 3 ? rgb : null;
}

/** What has the focus in the dialog. Returns a function that puts it back, in the page it's then in. */
function focused(f) {
  const a = f.el.ownerDocument.activeElement, on = a && f.el.contains(a) ? a : null;
  let sel = null;
  try { if (on?.selectionStart != null) sel = [on.selectionStart, on.selectionEnd]; } catch { /* not a text field */ }
  return () => {
    const now = f.doc.activeElement;
    if (now && f.el.contains(now)) return; // the dialog's own code did it
    (on || f.el.querySelector('button:not(.dlg-x), input, select, textarea'))?.focus();
    if (sel) on.setSelectionRange(...sel);
  };
}

/** Gives a window's page the theme, sizes and language of this one. */
function dress(f) {
  const from = document.documentElement, to = f.doc.documentElement;
  to.style.cssText = from.style.cssText;
  to.dataset.theme = from.dataset.theme || '';
  to.lang = from.lang;
  to.classList.add('float');
}

/** Makes the window as high as the dialog needs, until the person gives it a size of their own. */
function fit(f) {
  if (f.closed || !f.shown) return;
  const title = titleOf(f);
  if (title !== f.title) tell(f, { title: f.title = title });
  if (f.fills || f.sized || f.fitting) return;
  f.fitting = true;
  // After the dialog has drawn all of a change.
  setTimeout(() => {
    f.fitting = false;
    if (f.closed || f.sized) return;
    const body = f.box.querySelector('.dlg-body, .sw-body');
    const h = Math.min(f.most, Math.ceil(f.box.getBoundingClientRect().height + (body ? body.scrollHeight - body.clientHeight : 0)));
    if (Math.abs(h - f.asked.h) > 1) resize(f, f.asked.w, h);
  }, 0);
}
function resize(f, w, h) {
  f.asked = { w, h, time: Date.now() };
  tell(f, { size: [w, h] });
}

function listen(f, doc) {
  const { win } = f;
  win.addEventListener('keydown', (e) => {
    const other = inFront(f);
    if (other) { stop(e); tell(other, { focus: true }); }
    else if (f.modeless || e.key === 'F1') app.keys(e);
  }, true);
  doc.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); f.onClose?.(); } });
  doc.addEventListener('contextmenu', (e) => { if (!e.target.closest?.('input, textarea')) e.preventDefault(); });
  doc.addEventListener('wheel', (e) => { if (e.ctrlKey || e.metaKey) e.preventDefault(); }, { passive: false, capture: true });
  // The Help panel opens beside the dialog (dialog.js).
  doc.addEventListener('dlg-help', (e) => { if (f.asked) resize(f, Math.max(240, win.innerWidth + e.detail), f.sized || f.fills ? win.innerHeight : f.asked.h); });
  win.addEventListener('resize', () => {
    if (!f.asked || Date.now() - f.asked.time < 500) return;
    if (Math.abs(win.innerWidth - f.asked.w) > 2 || Math.abs(win.innerHeight - f.asked.h) > 2) f.sized = true;
  });
  win.addEventListener('blur', () => { if (f.key && f.at) invoke('float_place', { name: f.name }).then((at) => keepPlace(f, at), () => {}); });
}
const stop = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };

/** Remembers where a window was put, and the size it was given. */
function keepPlace(f, at) {
  const moved = at && f.at && (Math.abs(at[0] - f.at[0]) > 2 || Math.abs(at[1] - f.at[1]) > 2);
  if (!moved && !f.sized) return;
  const all = app.settings.floatPlaces || {}, now = { ...all[f.key] };
  if (moved) now.at = f.at = at;
  if (f.sized && f.win.innerWidth) now.size = [f.win.innerWidth, f.win.innerHeight];
  if (JSON.stringify(now) !== JSON.stringify(all[f.key])) app.setSetting('floatPlaces', { ...all, [f.key]: now });
}

function close(f) {
  if (f.closed) return;
  f.closed = true;
  clearTimeout(f.late);
  const focus = f.win.document?.hasFocus() , size = f.sized && [f.win.innerWidth, f.win.innerHeight];
  floats.splice(floats.indexOf(f), 1);
  f.el.remove();
  shade();
  // Back to the dialog it came from, else to the page.
  const back = focus ? (top() || (f.from?.closed ? null : f.from))?.name || '' : null;
  invoke('float_close', { name: f.name, back }).then((at) => {
    if (f.key && f.shown) keepPlace({ ...f, win: { innerWidth: size[0], innerHeight: size[1] } }, at);
  }, (e) => console.error(e));
}

// ---------------------------------------------------------------- one thing at a time

/** The last dialog that has to be answered. */
const top = () => floats.filter((o) => !o.modeless).at(-1);
/** The dialog that has to be answered before `f` (or the page, for null) can be used again. */
function inFront(f) {
  const last = top();
  return last && last !== f && (!f || floats.indexOf(f) < floats.indexOf(last)) ? last : null;
}
/** Covers what can't be used now. A click there brings the dialog to the front. */
function shade() {
  for (const f of [null, ...floats]) {
    const doc = f ? f.doc : document;
    if (!doc) continue;
    let el = doc.querySelector('.float-shade');
    if (!inFront(f)) { el?.remove(); continue; }
    if (el) continue;
    el = Object.assign(doc.createElement('div'), { className: 'float-shade' });
    el.addEventListener('pointerdown', (e) => { e.preventDefault(); const other = inFront(f); if (other) tell(other, { focus: true }); });
    doc.body.append(el);
  }
}
// Here, so that it runs before the page's own shortcuts.
window.addEventListener('keydown', (e) => {
  const other = inFront(null);
  if (other) { stop(e); tell(other, { focus: true }); }
}, true);

/** `deps`: { settings, setSetting, isWindows, keys(event): the shortcuts that work everywhere }. */
export function initFloats(deps) {
  app = deps;
  if (!isTauri) return;
  const here = getCurrentWebviewWindow();
  here.listen('float-loaded', (e) => { const f = floats.find((x) => x.name === e.payload); if (f) fill(f); });
  here.listen('float-close', (e) => { const f = floats.find((x) => x.name === e.payload); if (f && !inFront(f)) f.onClose?.(); });
  new MutationObserver(() => { for (const f of floats) if (f.doc) dress(f); }).observe(document.documentElement, { attributes: true });
}

/** Moves a dialog's window off a place in the page (a found match), given in the page's pixels. */
export function keepOff(el, { left, top, right, bottom }) {
  const f = floats.find((x) => x.el === el);
  if (f?.shown) invoke('float_keep_off', { name: f.name, area: [left, top, right, bottom] }).catch(() => {});
}
