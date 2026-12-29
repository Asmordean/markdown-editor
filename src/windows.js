// Several windows (#45): moving tabs between them, closed windows that can come back, and Exit.
// Each window is a page of its own with its own tabs. They ask each other for things with
// P.askWindow, and what they all need to know (who has which file) is kept in src-tauri/src/multiwindow.rs.
import * as P from './platform.js';
import * as S from './storage.js';
import { packState } from './editor.js';

let ctx; // { settings, tabs, masterState(tab), makeTab(opts), setDiff(tab, text), untitledName(), insertTab(tab, at), removeTab(tab), activate(i), saveSession(), started, flash(msg) }

const KEEP_CLOSED = 10; // closed windows kept without unsaved text; those with some are never dropped

export function initWindows(c) {
  ctx = c;
  P.onWindowAsk('take-tab', async ({ tab, at }) => {
    await ctx.started;
    await takeTab(tab, at);
    P.focusWindow(P.ownLabel);
    return true;
  });
  P.onWindowAsk('tab-over', ({ id }, from) => offerPlace(id, from));
  P.onWindowAsk('flash', (msg) => ctx.flash(msg));
}

// ---------------------------------------------------------------- moving a tab

/** A comparison belongs to the two files beside it, so it stays. */
export const canMove = (tab) => !!tab && tab.banner?.kind !== 'compare2';

function pack(tab) {
  if (tab.diffOn) ctx.setDiff(tab, null);
  const { path, name, lang, langLocked, mode, eol, savedEol, encoding, savedEncoding, dirty, binary, readOnly, secure, admin, baseHash, scrollTop, stat } = tab;
  return {
    path, name, lang, langLocked, mode, eol, savedEol, encoding, savedEncoding, dirty, binary, readOnly, baseHash,
    extra: { secure, admin, scrollTop, stat, banner: tab.banner?.kind === 'compare' ? null : tab.banner },
    saved: dirty ? tab.saved?.toString() ?? null : undefined, // not dirty: as good as the text (sametext.js)
    from: packState(ctx.masterState(tab))
  };
}

/** Puts a tab from another window here, with its undo history and unsaved text. */
export async function takeTab({ extra, saved, ...data }, at) {
  const same = data.path ? ctx.tabs.find((t) => P.samePath(t.path, data.path)) : null;
  if (same && data.readOnly) { ctx.activate(ctx.tabs.indexOf(same)); return; }
  // Two windows can each have a "new 1".
  if (!data.path && /^new \d+$/.test(data.name) && ctx.tabs.some((t) => t.name === data.name)) data.name = ctx.untitledName();
  const tab = await ctx.makeTab(data);
  Object.assign(tab, extra);
  if (saved !== undefined) tab.saved = saved == null ? null : tab.state.toText(saved);
  ctx.insertTab(tab, at);
  if (same) await ctx.removeTab(same); // the read-only copy of it
  // The draft is on the disk here before the other window lets go of it.
  await ctx.saveSession();
}

let moving = false;
/** Sends a tab off; it leaves this window only once the other one has it. */
async function handOver(tab, send) {
  if (moving || !canMove(tab)) return;
  moving = true;
  const app = document.getElementById('app');
  app.inert = true; // nothing typed now would go along
  try { await send(pack(tab)); }
  catch (e) { P.showError(`${tab.name} could not be moved, so it stays here.\n\n${e?.message || e}`); return; }
  finally { app.inert = false; moving = false; }
  await ctx.removeTab(tab);
}

/** Opens a tab in a window of its own. Not the only tab: that would swap one window for another. */
export function toNewWindow(tab, atCursor = false) {
  if (ctx.tabs.length < 2) return undefined;
  return handOver(tab, async (data) => {
    const { from, id, answer } = P.expectAnswer(20000);
    await P.openWindow({ tab: data, from, reply: id }, { atCursor });
    await answer;
  });
}

const toWindow = (tab, label, at = null) => handOver(tab, (data) => P.askWindow(label, 'take-tab', { tab: data, at }));

/** The other windows, for the tab menu. */
export const windowItems = (tab, others) => others.map((w) => [
  w.name + (w.tabs > 1 ? ` and ${w.tabs - 1} more` : ''), () => toWindow(tab, w.label)
]);

// ---------------------------------------------------------------- dropping a tab outside its window

// Wayland doesn't say where windows are. But once the button is let go, the window under the
// pointer hears from the mouse, and none of the others do: that's the one the tab was dropped on.
let pointer = null; // where the mouse last was in this window, and when
for (const type of ['pointermove', 'pointerover']) {
  window.addEventListener(type, (e) => { pointer = { x: e.clientX, y: e.clientY, time: performance.now() }; }, { capture: true, passive: true });
}
document.documentElement.addEventListener('pointerleave', () => { pointer = null; });

function offerPlace(id, from) {
  const until = performance.now() + 450;
  const look = () => {
    const now = performance.now();
    if (pointer && now - pointer.time < 300) P.answerWindow(from, id, { label: P.ownLabel, x: pointer.x, y: pointer.y });
    else if (now < until) setTimeout(look, 25);
  };
  look();
}

async function windowUnderPointer() {
  const w = await P.windowUnderCursor();
  if (w.known) return w.label ? w : null;
  if (!(await P.otherWindows()).length) return null;
  const { id, answer } = P.expectAnswer(600);
  P.tellWindows('tab-over', { id });
  return answer.catch(() => null);
}

/** The desktop carried the tab (tabdrag.rs), and says which window it was dropped on, if any. */
export async function carried(tab, { label, x, y }) {
  if (label) await toWindow(tab, label, { x, y });
  else await toNewWindow(tab, true);
}

/** A tab was let go away from the tab bar: on another window it moves there, else it gets its own. */
export async function dropped(tab, inThisWindow) {
  const w = inThisWindow ? null : await windowUnderPointer();
  if (w) await toWindow(tab, w.label, { x: w.x, y: w.y });
  else await toNewWindow(tab, true);
}

// ---------------------------------------------------------------- closed windows

const worthKeeping = (r) => r.path || r.dirty; // not an empty new tab
const unsaved = (s) => s.data.tabs.filter((r) => r.dirty).length;

async function closedWindows() {
  if (!ctx.settings.vault) return [];
  const { list } = await S.readSessions(ctx.settings.vault);
  return list.filter((s) => s.data.closed).sort((a, b) => b.data.closed - a.data.closed);
}

/** The closed windows as menu items: Recently Closed Windows in the command palette and on the toolbar. */
export async function closedItems() {
  const list = await closedWindows();
  if (!list.length) return [];
  const items = list.map((s) => {
    const names = s.data.tabs.filter(worthKeeping).map((r) => r.name);
    const n = unsaved(s);
    const when = new Date(s.data.closed).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
    const label = names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');
    return [`${label}  ·  ${n ? n + ' unsaved  ·  ' : ''}${when}`, () => P.openWindow({ restore: s.id }, { session: s.id })];
  });
  return [...items, '-', ['Clear recently closed windows', () => clearClosed(list)]];
}

async function clearClosed(list) {
  const n = list.reduce((sum, s) => sum + unsaved(s), 0);
  if (n && !(await P.confirm(`These windows hold ${n} file${n === 1 ? '' : 's'} with unsaved text, which would be lost.\n\nClear the list anyway?`, 'Clear'))) return;
  for (const s of list) await S.removeSession(ctx.settings.vault, s);
}

/** Keeps the list short. Windows with unsaved text stay until they're reopened or cleared. */
export async function trimClosed() {
  const plain = (await closedWindows()).filter((s) => !unsaved(s));
  for (const s of plain.slice(KEEP_CLOSED)) await S.removeSession(ctx.settings.vault, s);
}

/**
 * When the last window closes: windows closed moments before it were closed along with it (logging
 * out closes them one after another), so they count as open and come back next time.
 */
export async function reopenJustClosed() {
  for (const s of await closedWindows()) {
    if (Date.now() - s.data.closed > 3000) continue;
    const { closed, ...data } = s.data;
    await S.writeSessionFile(ctx.settings.vault, s.id, data);
  }
}
