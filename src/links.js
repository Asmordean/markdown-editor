// Following Markdown links (#20): [text](other.md#heading) opens the file (or
// switches to its tab) and scrolls to the heading; web links open in the browser,
// other files in their default app. Back / Forward (Alt+← / Alt+→) walk through
// the places links took you, like a browser.
import { syntaxTree, ensureSyntaxTree } from '@codemirror/language';
import { StateEffect, StateField } from '@codemirror/state';
import { EditorView, Decoration } from '@codemirror/view';
import * as P from './platform.js';

let ctx = null;

// ---------------------------------------------------------------- finding links

/** The Markdown link (or bare / <auto> URL) at a document position: its destination, or null. */
export function linkAt(state, pos) {
  const tree = syntaxTree(state);
  for (const side of [1, -1]) {
    for (let n = tree.resolveInner(pos, side); n; n = n.parent) {
      if (n.name === 'Image') return null;
      if (n.name === 'Link') {
        // [[wiki]] parses as a Link inside brackets: the wiki code handles those.
        if (state.sliceDoc(n.from - 1, n.from) === '[' && state.sliceDoc(n.to, n.to + 1) === ']') return null;
        const url = n.node.getChild('URL');
        if (url) return { url: state.sliceDoc(url.from, url.to), from: n.from, to: n.to };
        const label = n.node.getChild('LinkLabel');
        if (label) return refLink(state, state.sliceDoc(label.from + 1, label.to - 1), n);
        // [text][] / [text]: a reference link named by its text
        const marks = n.node.getChildren('LinkMark');
        if (marks.length >= 2) return refLink(state, state.sliceDoc(marks[0].to, marks[1].from), n);
        return null;
      }
      if (n.name === 'URL' && n.parent?.name !== 'LinkReference') return { url: state.sliceDoc(n.from, n.to), from: n.from, to: n.to };
      if (n.name === 'Autolink') {
        const u = n.node.getChild('URL');
        if (u) return { url: state.sliceDoc(u.from, u.to), from: n.from, to: n.to };
      }
    }
  }
  return null;
}

/** [text][label]: the URL from the matching "[label]: url" line. */
function refLink(state, label, n) {
  const want = label.trim().toLowerCase().replace(/\s+/g, ' ');
  let found = null;
  syntaxTree(state).iterate({
    enter: (c) => {
      if (found) return false;
      if (c.name !== 'LinkReference') return;
      const l = c.node.getChild('LinkLabel'), u = c.node.getChild('URL');
      if (l && u && state.sliceDoc(l.from + 1, l.to - 1).trim().toLowerCase().replace(/\s+/g, ' ') === want) found = state.sliceDoc(u.from, u.to);
      return false;
    }
  });
  return found ? { url: found, from: n.from, to: n.to } : null;
}

// ---------------------------------------------------------------- resolving

const isWeb = (u) => /^https?:\/\//i.test(u);
const isAbs = (p) => /^([a-zA-Z]:[\\/]|[\\/])/.test(p);
const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

/** "a/./b/../c" → "a/c", keeping a drive letter or leading slash. */
function normalize(p) {
  const sep = p.includes('\\') && !p.includes('/') ? '\\' : /^[a-zA-Z]:/.test(p) ? '\\' : '/';
  const lead = /^[a-zA-Z]:[\\/]?/.exec(p)?.[0] || (/^[\\/]/.test(p) ? sep : '');
  const out = [];
  for (const part of p.slice(lead.length).split(/[\\/]+/)) {
    if (!part || part === '.') continue;
    if (part === '..') { if (out.length) out.pop(); continue; }
    out.push(part);
  }
  return lead.replace(/[\\/]$/, '') + (lead ? sep : '') + out.join(sep);
}

/** Splits a link destination into { web } or { file, anchor } (file '' = this document). */
export function parseDest(raw) {
  let u = raw.trim();
  if (u.startsWith('<') && u.endsWith('>')) u = u.slice(1, -1);
  if (isWeb(u)) return { web: u };
  if (/^mailto:/i.test(u)) return { other: u };
  if (/^file:\/\//i.test(u)) u = decode(u.replace(/^file:\/\/(localhost)?/i, '')).replace(/^\/([a-zA-Z]:)/, '$1');
  else if (/^[a-z][a-z0-9+.-]+:/i.test(u) && !/^[a-zA-Z]:[\\/]/.test(u)) return { other: u };
  const hash = u.indexOf('#');
  const file = decode(hash >= 0 ? u.slice(0, hash) : u);
  const anchor = hash >= 0 ? decode(u.slice(hash + 1)) : '';
  return { file, anchor };
}

/** Where a relative link points, before checking the disk (for the hover). */
export function targetPath(file, fromPath) {
  if (!file) return fromPath || '';
  if (isAbs(file)) return normalize(file);
  if (!fromPath) return '';
  return normalize(P.dirName(fromPath) + '/' + file);
}

/** The file on disk: exact name first, then each part matched ignoring case. */
async function findOnDisk(path) {
  if (await P.exists(path)) return path;
  const lead = /^[a-zA-Z]:[\\/]?/.exec(path)?.[0] || (/^[\\/]/.test(path) ? path[0] : '');
  const parts = path.slice(lead.length).split(/[\\/]+/).filter(Boolean);
  let cur = lead.replace(/[\\/]$/, '');
  for (let i = 0; i < parts.length; i++) {
    const next = P.join(cur || lead, parts[i]);
    if (await P.exists(next)) { cur = next; continue; }
    let list = [];
    try { list = await P.listDir(cur || lead); } catch { return null; }
    const hit = list.find((e) => e.name.toLowerCase() === parts[i].toLowerCase());
    if (!hit) return null;
    cur = hit.path;
  }
  return cur;
}

/** Shown on the hover: the target relative to the vault, or as a full path. */
export function describeTarget(raw, fromPath) {
  const d = parseDest(raw);
  if (d.web || d.other) return d.web || d.other;
  if (!d.file) return '#' + d.anchor;
  const t = targetPath(d.file, fromPath);
  if (!t) return d.file + (d.anchor ? '#' + d.anchor : '') + ' (save this note first)';
  const vault = ctx?.settings.vault;
  const shown = vault && P.inside(t, vault) ? t.slice(vault.length).replace(/^[\\/]+/, '').replace(/\\/g, '/') : t;
  return shown + (d.anchor ? '#' + d.anchor : '');
}

// ---------------------------------------------------------------- headings

/** GitHub's heading ids: lower case, punctuation (but - and _) dropped, spaces to -. */
export function slug(text) {
  return text.trim().toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .replace(/ /g, '-');
}

/** Plain text of a heading's Markdown (no emphasis markers, links shown as their text). */
function headingText(src) {
  return src
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/(\*\*|__|\*|_|~~|`)/g, '');
}

/** [{ id, line, from }] for every heading, ids made unique the GitHub way (x, x-1, x-2). */
export function headingIds(state) {
  const tree = ensureSyntaxTree(state, state.doc.length, 400) || syntaxTree(state);
  const out = [], seen = new Map();
  tree.iterate({
    enter: (n) => {
      const m = /^(ATX|Setext)Heading\d$/.exec(n.name);
      if (!m) return /^(Document|BulletList|OrderedList|ListItem|Blockquote)$/.test(n.name) ? undefined : false;
      let text;
      if (m[1] === 'ATX') text = state.sliceDoc(n.from, n.to).replace(/^\s*#{1,6}\s*/, '').replace(/\s+#+\s*$/, '');
      else text = state.doc.lineAt(n.from).text;
      const base = slug(headingText(text));
      const k = seen.get(base) || 0;
      seen.set(base, k + 1);
      out.push({ id: k ? base + '-' + k : base, from: n.from });
      return false;
    }
  });
  return out;
}

// ---------------------------------------------------------------- arrival highlight

const flashEffect = StateEffect.define();
const flashLine = Decoration.line({ class: 'cm-nav-flash' });
const flashField = StateField.define({
  create: () => Decoration.none,
  update(v, tr) {
    v = v.map(tr.changes);
    for (const e of tr.effects) if (e.is(flashEffect)) v = e.value == null ? Decoration.none : Decoration.set([flashLine.range(e.value)]);
    return v;
  },
  provide: (f) => EditorView.decorations.from(f)
});
const flashTheme = EditorView.baseTheme({
  '@keyframes cm-nav-flash': { '0%, 33%, 66%, 100%': { backgroundColor: 'transparent' }, '16%, 50%, 83%': { backgroundColor: 'color-mix(in srgb, var(--ac) 30%, transparent)' } },
  '.cm-line.cm-nav-flash': { animation: 'cm-nav-flash 1.5s ease-in-out', outline: '1px dashed color-mix(in srgb, var(--ac) 60%, transparent)', outlineOffset: '-1px' }
});
export const linkNavExtension = () => [flashField, flashTheme];

function showAt(pos, highlight) {
  const v = ctx.view();
  if (!v) return;
  pos = Math.min(pos, v.state.doc.length);
  const line = v.state.doc.lineAt(pos);
  const effects = [EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 40 })];
  if (highlight && v.state.field(flashField, false) !== undefined) effects.push(flashEffect.of(line.from));
  v.dispatch({ selection: { anchor: line.from }, effects });
  v.focus();
  if (highlight) setTimeout(() => { const w = ctx.view(); if (w && w.state.field(flashField, false) !== undefined) w.dispatch({ effects: flashEffect.of(null) }); }, 1600);
}

// ---------------------------------------------------------------- history

const back = [], fwd = [];
const MAX_HISTORY = 100;

function here() {
  const v = ctx.view(), tab = ctx.cur();
  if (!v || !tab) return null;
  return { tab, path: tab.path || '', pos: v.state.selection.main.head, top: v.scrollDOM.scrollTop };
}

/** Call before jumping somewhere, so Back can return here. */
export function remember() {
  const h = here();
  if (!h) return;
  const last = back[back.length - 1];
  if (last && last.tab === h.tab && last.pos === h.pos) back.pop(); // same place, maybe scrolled since
  back.push(h);
  if (back.length > MAX_HISTORY) back.shift();
  fwd.length = 0;
}

async function goTo(loc) {
  const i = ctx.tabs().indexOf(loc.tab);
  if (i >= 0) ctx.activate(i);
  else if (loc.path && await P.exists(loc.path)) await ctx.openPaths([loc.path]);
  else return false;
  const v = ctx.view();
  if (!v) return false;
  v.dispatch({ selection: { anchor: Math.min(loc.pos, v.state.doc.length) } });
  requestAnimationFrame(() => { v.scrollDOM.scrollTop = loc.top; });
  v.focus();
  return true;
}

export async function goBack() {
  while (back.length) {
    const loc = back.pop();
    const h = here();
    if (await goTo(loc)) { if (h) fwd.push(h); return; }
  }
  ctx.flash('Nothing to go back to');
}
export async function goForward() {
  while (fwd.length) {
    const loc = fwd.pop();
    const h = here();
    if (await goTo(loc)) { if (h) back.push(h); return; }
  }
  ctx.flash('Nothing to go forward to');
}
export const canGoBack = () => back.length > 0;
export const canGoForward = () => fwd.length > 0;

// ---------------------------------------------------------------- following

const OWN_EXT = /\.(md|markdown|mdown|mkd|txt|text|log|canvas|json|js|mjs|ts|css|html?|xml|ya?ml|toml|ini|conf|cfg|csv|php|sh|py|rs|c|h|cpp|java|go|rb|sql|bat|ps1)$/i;

/** Follows a link destination as written in the note. */
export async function followLink(raw) {
  const d = parseDest(raw);
  if (d.web) { P.openUrl(d.web).catch((e) => ctx.flash(String(e))); return; }
  if (d.other) { ctx.flash('ForgePad can only follow web links and links to files: ' + d.other); return; }
  const from = ctx.cur()?.path || '';
  if (!d.file) { if (d.anchor) { remember(); jumpToAnchor(d.anchor); } return; }
  const target = targetPath(d.file, from);
  if (!target) { ctx.flash('Save this note first: links are found from its folder. (' + d.file + ')'); return; }
  const path = await findOnDisk(target);
  if (!path) { ctx.flash('File not found: ' + d.file); return; }
  if (!OWN_EXT.test(path)) {
    try { await P.openFileDefault(path); } catch (e) { ctx.flash(String(e).replace(/^Error: /, '')); }
    return;
  }
  remember();
  await ctx.openPaths([path]);
  if (!P.samePath(ctx.cur()?.path || '', path)) return;
  if (d.anchor) jumpToAnchor(d.anchor);
  else showAt(0, false);
}

function jumpToAnchor(anchor) {
  const v = ctx.view();
  if (!v) return;
  const want = anchor.toLowerCase();
  const ids = headingIds(v.state);
  const h = ids.find((x) => x.id === anchor) || ids.find((x) => x.id === want) || ids.find((x) => x.id === slug(anchor));
  if (!h) { showAt(0, false); ctx.flash('Heading not found: #' + anchor); return; }
  showAt(h.from, ctx.settings.highlightOnNavigate !== false);
}

export function initLinks(c) {
  ctx = c;
  window.addEventListener('fp-link', (e) => followLink(e.detail.url));
}
