// Typora-style "Rendered" mode: the document stays plain Markdown in CodeMirror,
// but markup is hidden and styled everywhere except the lines you're editing.
// Tables, rules, images and task boxes become widgets until the cursor enters them.
import { StateField, StateEffect, RangeSetBuilder, Facet } from '@codemirror/state';
import { EditorView, ViewPlugin, Decoration, WidgetType } from '@codemirror/view';
import { syntaxTree, ensureSyntaxTree } from '@codemirror/language';
import MarkdownIt from 'markdown-it';
import { exists, inside, isTauri, pictureUrl, resolvePath } from './platform.js';
import { notes, WIKI_RE, TAG_RE, splitWiki } from './notes.js';
import { listKeys } from './lists.js';
import { mathHtml, loadKatex, mermaidSvg, INLINE_MATH } from './mathdiag.js';
import { CodeHeader, LivePreview, codeBlocks, fenceInfo, inQuote, quoteMarks } from './codeblock.js';
import { ALERTS, ALERT_COLOURS, alertKind, extendedMarkdown } from './extended.js';
import { footnoteLabel } from './footnotes.js';
import { TEXT_TAGS, blockHtml, htmlTags, imgTag, sizeStyle, tagOf } from './html.js';
import { linkAt } from './links.js';
import { destination, forMarkdownIt, hasReferences, keepReferences, references, setUnescape } from './references.js';
import { TableWidget, cellMode, drawnWhileActive, setTablesInPlace, showTableSource, spannedTables, tableEditing, tablesInPlace } from './tableedit.js';

/** Folder of the current file, used to resolve relative image paths. */
export const docDir = Facet.define({ combine: (v) => v[0] || '' });
/** Full path of the current file, so [[links]] prefer notes in the same folder. */
export const docPath = Facet.define({ combine: (v) => v[0] || '' });
// When the vault's notes change, links may switch between found and missing.
notes.onChange(() => { remoteGen++; for (const [file, abs] of rooted) lookFor(file, abs); });

const md = new MarkdownIt({ html: false, linkify: true });
setUnescape(md.utils.unescapeAll);
md.use(htmlTags).use(extendedMarkdown);
// Canvas cards take the boxes' colours from here too.
document.head.append(Object.assign(document.createElement('style'), { textContent: Object.entries(ALERT_COLOURS).map(([k, c]) => `.alert-${k},.cm-lp-alert-${k}{--alert:${c}}`).join('') }));

/** The address the window loads a picture from. `src` is the address in the note, `dir` the note's folder. */
export function pictureSrc(src, dir) {
  if (/^(https?:|data:)/i.test(src)) return src;
  if (src.startsWith('//')) return 'https:' + src; // a web address without its scheme
  const file = isTauri && picturePath(src, dir);
  return file ? pictureUrl(file) : src;
}

const isWeb = (src) => /^(https?:|\/\/)/i.test(src);

/** The file a picture address in a note points at, or '' when it isn't a file (web, data). */
export function picturePath(src, dir) {
  if (isWeb(src) || (/^[a-z][\w+.-]*:/i.test(src) && !/^[a-zA-Z]:[\\/]/.test(src))) return '';
  const p = readable(src);
  const abs = /^([a-zA-Z]:[\\/]|\/)/.test(p) ? p : dir ? dir + '/' + p : '';
  // ".." worked out here: the file server doesn't take it.
  return abs ? fromVault(p) || resolvePath(abs) : '';
}

// "/images/cat.png" starts at the top of a website, which for a note is the vault. It can also be
// a file's full path, on Linux: that counts when the vault has no such file and the disk does.
const rooted = new Map(); // the file in the vault → the full path it could be instead
const elsewhere = new Set(); // those that turned out to be full paths
const looking = new Map();
function fromVault(p) {
  if (!isTauri || !notes.vault || !/^\/(?!\/)/.test(p)) return '';
  const vault = resolvePath(notes.vault), abs = resolvePath(p), file = resolvePath(vault + p);
  if (inside(abs, vault)) return '';
  if (!rooted.has(file)) { rooted.set(file, abs); lookFor(file, abs); }
  return elsewhere.has(file) ? '' : file;
}
function lookFor(file, abs) {
  if (looking.has(file)) return;
  looking.set(file, (async () => {
    const full = !(await exists(file)) && await exists(abs);
    looking.delete(file);
    if (full === elsewhere.has(file)) return;
    if (full) elsewhere.add(file); else elsewhere.delete(file);
    pictureRules.redraw?.();
  })().catch(() => { looking.delete(file); }));
}
/** picturePath, once it's known whether a "/…" address is in the vault. */
export async function findPicture(src, dir) {
  picturePath(src, dir);
  await Promise.all(looking.values());
  return picturePath(src, dir);
}

// Which pictures a note may show, set by main.js. decide(notePath, kind, where) is 'show', 'ask'
// (not answered for this note yet) or 'hold' (a placeholder to click); kind 'web' with the
// address, or 'local' with the file (main.js lets files in the vault and beside the note through).
// answer(notePath, kind, yes) keeps the answer, kind 'web' or 'outside'. redraw() draws the notes again.
let pictureRules = { decide: () => 'show', answer: () => {} };
export function setPictureRule(rules) { pictureRules = rules; picturesChanged(); }
export const pictureDecision = (path, kind, where) => pictureRules.decide(path, kind, where);
/** The answers changed: pictures are looked at again when the notes are next drawn. */
export function picturesChanged() { tableCache.clear(); remoteGen++; }
// Pictures the user clicked to show, where they don't show by themselves.
const clicked = new Set();
/** Why a picture doesn't show: 'web' or 'outside', with '?' when the note still has to be asked; '' when it shows. */
export function waitReason(src, dir, path) {
  if (clicked.has(src)) return '';
  const file = isWeb(src) ? '' : picturePath(src, dir);
  if (!isWeb(src) && !file) return '';
  const d = pictureRules.decide(path, isWeb(src) ? 'web' : 'local', isWeb(src) ? src : file);
  return d === 'show' ? '' : (isWeb(src) ? 'web' : 'outside') + (d === 'ask' ? '?' : '');
}

const escHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/**
 * The box shown where a picture would be, until the note's answer is known: what the picture is,
 * why it's asked about, and the two answers. `why` is 'web' or 'outside'.
 */
export function askHtml(src, alt, why) {
  const web = why === 'web';
  let host = src;
  try { host = new URL(pictureSrc(src)).host; } catch { /* keep the address */ }
  const what = (web ? `Picture from ${host}` : `Picture from outside the vault: ${readable(src)}`) + (alt ? ` (${alt})` : '');
  const reason = web
    ? 'Loading pictures from the web lets their websites see that this note was opened.'
    : 'Files outside the vault aren’t tracked, so the picture breaks if the file is moved or renamed.';
  return `<span class="cm-lp-picask" data-pic-kind="${web ? 'web' : 'outside'}" title="${escHtml(src)}">`
    + `<span class="pa-what">${escHtml(what)}</span><span class="pa-why">${reason} Your answer is kept for this note.</span>`
    + `<span class="pa-actions"><button type="button" class="bt" data-pic-answer="no">${web ? 'Don’t load' : 'Don’t show'}</button>`
    + `<button type="button" class="bt primary" data-pic-answer="yes">${web ? 'Load them' : 'Show them'}</button></span></span>`;
}

/** A press on one of askHtml's buttons: keeps the answer for the note at `path`. True if it was one. */
export function pictureAnswerClick(e, path) {
  const b = e.button === 0 && e.target.closest?.('[data-pic-answer]');
  if (!b) return false;
  e.preventDefault();
  e.stopPropagation();
  pictureRules.answer(path, b.closest('[data-pic-kind]').dataset.picKind, b.dataset.picAnswer === 'yes');
  return true;
}

/** Shows one picture that was waiting for a click, wherever it shows. */
export function loadPicture(view, src) {
  clicked.add(src);
  picturesChanged();
  view.dispatch({}); // draw it again
  window.dispatchEvent(new CustomEvent('fp-redraw')); // in the other pane, and around a table cell
}

/** A picture's address as people write it: "my%20cat.png" is "my cat.png". */
const readable = (src) => { try { return decodeURI(src); } catch { return src; } };

const waitingText = (src, alt, why) => {
  if (why === 'outside') return `[image outside the vault: ${alt ? `${alt} (${readable(src)})` : readable(src)}, click to show]`;
  let host = src;
  try { host = new URL(pictureSrc(src)).host; } catch { /* keep the address */ }
  return `[image from ${host}${alt ? ': ' + alt : ''}, click to load]`;
};

/** What shows in place of a picture that can't be drawn. `src` is the address in the note. */
export function noPicture(src, alt, dir) {
  const s = document.createElement('span'), name = readable(src);
  s.className = 'cm-lp-imgalt';
  s.textContent = `[image ${isWeb(src) ? 'can’t be loaded' : 'not found'}: ${alt ? `${alt} (${name})` : name}]`;
  const file = isWeb(src) ? '' : picturePath(src, dir);
  if (file) s.title = 'Looked for ' + file;
  return s;
}

/** A picture as HTML, for drawn tables and blocks of HTML: itself, its question or its placeholder. */
function pictureHtml(p, dir, path) {
  const esc = md.utils.escapeHtml, why = waitReason(p.src, dir, path), size = sizeStyle(p);
  if (why.endsWith('?')) return askHtml(p.src, p.alt, why.slice(0, -1));
  if (why) return `<span class="cm-lp-imgalt cm-lp-remote" data-src="${esc(p.src)}" title="${esc(p.src)}">${esc(waitingText(p.src, p.alt, why))}</span>`;
  return `<img class="cm-lp-img" src="${esc(pictureSrc(p.src, dir))}" alt="${esc(p.alt)}"${p.title ? ` title="${esc(p.title)}"` : ''}${size ? ` style="${size}"` : ''} data-src="${esc(p.src)}">`;
}

// Pictures in drawn tables: found from the note's folder, and shown when the note may show them.
md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const t = tokens[idx];
  return pictureHtml({ ...t.meta, src: t.attrGet('src') || '', title: t.attrGet('title') || '', alt: self.renderInlineAsText(t.children || [], options, env) }, env.dir, env.path);
};

// Footnotes in drawn tables, when the note has them.
md.inline.ruler.before('link', 'footnote', (state, silent) => {
  const label = state.src[state.pos] === '[' && footnoteLabel(state.src.slice(state.pos));
  if (!label || !state.env.footnotes?.has(label) || state.src[state.pos + label.length + 3] === '(') return false;
  if (!silent) state.push('footnote', 'sup', 0).content = String(state.env.footnotes.get(label) || label);
  state.pos += label.length + 3;
  return true;
});
md.renderer.rules.footnote = (tokens, i) => `<sup class="cm-lp-fnref">${md.utils.escapeHtml(tokens[i].content)}</sup>`;

// A table cell can only hold a line break as <br>. (Other HTML in a note stays text.)
export const BR = /^<br\s*\/?>$/i;
md.inline.ruler.before('autolink', 'br', (state, silent) => {
  const m = /^<br\s*\/?>/i.exec(state.src.slice(state.pos, state.pos + 12));
  if (!m) return false;
  state.pos += m[0].length;
  // Browsers leave out a break that ends a cell: a second one shows the empty line it starts.
  if (!silent) { state.push('hardbreak', 'br', 0); if (state.pos >= state.posMax) state.push('hardbreak', 'br', 0); }
  return true;
});
md.renderer.rules.hardbreak = () => '<br>'; // the line feed after it would show as another line

// Widgets look up their position from the DOM when clicked: decorations are mapped
// through edits rather than rebuilt, so a position stored at creation would go stale.
/** Clicking a drawn formula or diagram puts the caret in its source. */
function toSource(view, el, e) {
  e.preventDefault();
  view.dispatch({ selection: { anchor: view.posAtDOM(el) } });
  view.focus();
}

class MathWidget extends WidgetType {
  constructor(tex, display) { super(); this.tex = tex; this.display = display; }
  eq(o) { return o.tex === this.tex && o.display === this.display; }
  toDOM(view) {
    const el = document.createElement(this.display ? 'div' : 'span');
    el.className = this.display ? 'cm-lp-math cm-lp-mathblock' : 'cm-lp-math';
    const html = mathHtml(this.tex, this.display);
    if (html != null) el.innerHTML = html;
    else { el.textContent = this.tex; loadKatex().then(() => { el.innerHTML = mathHtml(this.tex, this.display); view.requestMeasure(); }); }
    el.addEventListener('mousedown', (e) => toSource(view, el, e));
    return el;
  }
  ignoreEvent() { return false; }
}

class MermaidWidget extends WidgetType {
  constructor(code, theme) { super(); this.code = code; this.theme = theme; }
  eq(o) { return o.code === this.code && o.theme === this.theme; }
  toDOM(view) {
    const el = document.createElement('div');
    el.className = 'cm-lp-mermaid';
    el.textContent = 'Drawing diagram…';
    mermaidSvg(this.code).then((svg) => { el.innerHTML = svg; view.requestMeasure(); })
      .catch((e) => { el.innerHTML = ''; const pre = document.createElement('pre'); pre.className = 'cm-lp-mmd-err'; pre.textContent = '⚠ Diagram error (click to edit)\n' + (e?.message || e); el.appendChild(pre); });
    el.addEventListener('mousedown', (e) => toSource(view, el, e));
    return el;
  }
  ignoreEvent() { return false; }
}

/** The name of a coloured box, in place of its "[!NOTE]". */
class AlertTitle extends WidgetType {
  constructor(kind) { super(); this.kind = kind; }
  eq(o) { return o.kind === this.kind; }
  toDOM() { return Object.assign(document.createElement('span'), { className: 'cm-lp-alerttitle', textContent: ALERTS[this.kind] }); }
  ignoreEvent() { return false; }
}

/** The number an item of a list has, where it's typed as another. */
class ListNumber extends WidgetType {
  constructor(label) { super(); this.label = label; }
  eq(o) { return o.label === this.label; }
  toDOM() { return Object.assign(document.createElement('span'), { textContent: this.label }); }
  ignoreEvent() { return false; }
}

/** <br>: a line break. */
class Break extends WidgetType {
  eq() { return true; }
  toDOM() { return document.createElement('br'); }
}

/** A block of HTML, as blockHtml() made it. Clicking it shows its source. */
class HtmlBlock extends WidgetType {
  constructor(html, dir) { super(); this.html = html; this.dir = dir; }
  eq(o) { return o.html === this.html && o.dir === this.dir; }
  toDOM(view) {
    const d = document.createElement('div');
    d.className = 'cm-lp-block cm-lp-html';
    d.innerHTML = this.html;
    d.addEventListener('error', (e) => { if (e.target.tagName === 'IMG') e.target.replaceWith(noPicture(e.target.dataset.src, e.target.alt, this.dir)); }, true);
    // <details> opens and closes with the page not told: the block's height has changed.
    d.addEventListener('toggle', () => view.requestMeasure(), true);
    const linkOf = (e) => e.target.closest?.('a[href]');
    d.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('summary')) { e.stopPropagation(); return; }
      if (pictureAnswerClick(e, view.state.facet(docPath))) return;
      const held = e.target.closest('.cm-lp-remote'), a = (e.ctrlKey || e.metaKey) && linkOf(e);
      if (e.target.closest('.cm-lp-picask')) { e.preventDefault(); return; }
      if (held) { e.preventDefault(); loadPicture(view, held.dataset.src); return; }
      if (a) { e.preventDefault(); window.dispatchEvent(new CustomEvent('fp-link', { detail: { url: a.getAttribute('href') } })); return; }
      toSource(view, d, e);
    });
    // These are real links: never let the window itself go to one.
    for (const type of ['click', 'auxclick']) d.addEventListener(type, (e) => { if (linkOf(e)) e.preventDefault(); });
    return d;
  }
  ignoreEvent(e) { return e.type !== 'mouseover'; }
}

/** A footnote's number: raised in the text, or "1." in front of the footnote itself. */
class NoteNumber extends WidgetType {
  constructor(text, own) { super(); this.text = text; this.own = own; }
  eq(o) { return o.text === this.text && o.own === this.own; }
  toDOM() {
    const s = document.createElement('span');
    s.className = this.own ? 'cm-lp-fnnum' : 'cm-lp-fnref';
    s.textContent = this.own ? this.text + '.' : this.text;
    return s;
  }
  ignoreEvent() { return false; }
}
/** After a footnote: back to where it's used. */
class NoteBack extends WidgetType {
  eq() { return true; }
  toDOM(view) {
    const b = document.createElement('span');
    b.className = 'cm-lp-fnback';
    b.textContent = '\u21a9\ufe0e';
    b.title = 'Back to where it’s used';
    b.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      // Looked up when pressed: the note may have changed since it was drawn.
      const pos = view.posAtDOM(b);
      for (let n = syntaxTree(view.state).resolveInner(pos, -1); n; n = n.parent) if (n.name === 'FootnoteDefinition') {
        const link = linkAt(view.state, n.from + 1);
        if (link) window.dispatchEvent(new CustomEvent('fp-link', { detail: { ...link, view } }));
        return;
      }
    });
    return b;
  }
  ignoreEvent() { return true; }
}

/** The character an entity such as &copy; stands for. */
class Entity extends WidgetType {
  constructor(text) { super(); this.text = text; }
  eq(o) { return o.text === this.text; }
  toDOM() { const s = document.createElement('span'); s.textContent = this.text; return s; }
  ignoreEvent() { return false; }
}

class Rule extends WidgetType {
  eq() { return true; }
  toDOM() { const d = document.createElement('div'); d.className = 'cm-lp-hr'; return d; }
}

class Bullet extends WidgetType {
  constructor(depth) { super(); this.depth = depth; }
  eq(o) { return o.depth === this.depth; }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'cm-lp-bullet';
    s.textContent = ['•', '◦', '▪'][this.depth % 3];
    return s;
  }
}

// A list item's start (indent, bullet or number, checkbox) drawn as one box of a
// known width, so the line can hang: wrapped text lines up under the item's text (#19).
const LEVEL_EM = 1.6;
const numEm = (chars) => chars * 0.62;
function markerEm(kind, label, chars = label.length) {
  if (kind === 'bullet') return 1.1;
  const num = label ? numEm(chars) + 0.45 : 0;
  return num + (kind === 'task' || kind === 'otask' ? 1.55 : 0);
}
class ListPrefix extends WidgetType {
  constructor(depth, kind, label, checked, taskAt, chars) { super(); Object.assign(this, { depth, kind, label, checked, taskAt, chars }); }
  eq(o) { return o.depth === this.depth && o.kind === this.kind && o.label === this.label && o.checked === this.checked && o.taskAt === this.taskAt && o.chars === this.chars; }
  toDOM(view) {
    const s = document.createElement('span');
    s.className = 'cm-lp-prefix';
    s.style.paddingLeft = this.depth * LEVEL_EM + 'em';
    s.style.width = (this.depth * LEVEL_EM + markerEm(this.kind, this.label, this.chars)) + 'em';
    if (this.kind === 'bullet') {
      const b = document.createElement('span');
      b.className = 'cm-lp-bullet';
      b.textContent = ['•', '◦', '▪'][this.depth % 3];
      s.append(b);
    }
    if (this.label) {
      const n = document.createElement('span');
      n.className = 'cm-lp-num';
      n.textContent = this.label;
      n.style.width = numEm(this.chars) + 'em';
      s.append(n);
    }
    if (this.kind === 'task' || this.kind === 'otask') {
      const b = document.createElement('input');
      b.type = 'checkbox';
      b.className = 'cm-lp-task';
      b.checked = this.checked;
      b.addEventListener('click', (e) => { if (view.state.readOnly) e.preventDefault(); }); // no tick without a change
      b.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const pos = view.posAtDOM(s) + this.taskAt;
        view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: this.checked ? ' ' : 'x' } });
      });
      s.append(b);
    }
    return s;
  }
  ignoreEvent(e) { return e.type === 'mousedown' && e.target?.tagName === 'INPUT'; }
}
const hang = (em, first) => Decoration.line({ class: 'cm-lp-li', attributes: { style: `--hang:${em}em;--hang-first:${first ? em : 0}em` } });

class Task extends WidgetType {
  constructor(checked) { super(); this.checked = checked; }
  eq(o) { return o.checked === this.checked; }
  toDOM(view) {
    const b = document.createElement('input');
    b.type = 'checkbox';
    b.className = 'cm-lp-task';
    b.checked = this.checked;
    b.addEventListener('click', (e) => { if (view.state.readOnly) e.preventDefault(); }); // no tick without a change
    b.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const pos = view.posAtDOM(b);
      view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: this.checked ? ' ' : 'x' } });
    });
    return b;
  }
  ignoreEvent() { return false; }
}

// Bumped when what pictures may show changes, so the notes are drawn again.
let remoteGen = 0;

/** Stay rendered while editing (#25), or show a table's Markdown when the caret enters it. */
export function setStayRendered(on) { setTablesInPlace(on); remoteGen++; }
/** Do Markdown symbols show only where the caret is (true), or on its whole line? */
export const stayRendered = (state) => state.facet(cellMode) || tablesInPlace(state);

class Img extends WidgetType {
  /** `src` is the address in the note. Only that tells a web picture from a file: on Windows, files are served over http too. */
  constructor(src, alt, title, dir, path, size = '') { super(); this.src = src; this.alt = alt; this.title = title; this.dir = dir; this.size = size; this.held = waitReason(src, dir, path); }
  eq(o) { return o.src === this.src && o.alt === this.alt && o.title === this.title && o.size === this.size && o.dir === this.dir && o.held === this.held; }
  // The picture may be swapped for a placeholder or back, but only inside this box: if the widget's own
  // element goes, the editor takes it for typing and writes the placeholder over the link in the note.
  toDOM(view) {
    const box = document.createElement('span');
    if (this.held.endsWith('?')) {
      box.innerHTML = askHtml(this.src, this.alt, this.held.slice(0, -1));
      const path = view.state.facet(docPath);
      box.addEventListener('mousedown', (e) => { if (!pictureAnswerClick(e, path)) e.preventDefault(); });
    } else box.append(this.held ? this.waiting(view) : this.img());
    return box;
  }
  waiting(view) {
    const b = document.createElement('span');
    b.className = 'cm-lp-imgalt cm-lp-remote';
    b.textContent = waitingText(this.src, this.alt, this.held);
    b.title = this.src;
    b.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      loadPicture(view, this.src);
    });
    return b;
  }
  ignoreEvent(e) { return !!this.held && e.type === 'mousedown'; }
  img() {
    const i = document.createElement('img');
    i.className = 'cm-lp-img';
    i.src = pictureSrc(this.src, this.dir);
    i.alt = this.alt;
    if (this.title) i.title = this.title;
    if (this.size) i.style.cssText = this.size;
    i.onerror = () => i.replaceWith(noPicture(this.src, this.alt, this.dir));
    return i;
  }
}

const hide = Decoration.replace({});
const line = (cls) => Decoration.line({ class: cls });
const mark = (cls) => Decoration.mark({ class: cls });
// Markup characters shown on the line being edited (#8): own theme colours.
const syn = Decoration.mark({ class: 'cm-lp-mark' });

// Rendered tables, by their Markdown source: re-rendering every table on each
// keystroke was the slowest part of a rebuild.
const tableCache = new Map();
const TABLE_CLASS = { a: 'link', code: 'code', strong: 'strong', em: 'em', s: 'strike' };
function tableHtml(src, dir, path, refs) {
  const key = path + '\n' + dir + '\n' + refs.key + '\n' + src;
  let h = tableCache.get(key);
  if (h == null) {
    // The same classes as the rest of the note, so links and code look alike everywhere.
    h = md.render(src, { dir, path, references: forMarkdownIt(refs), footnotes: refs.notes }).replace(/<(a|code|strong|em|s)(?=[ >])/g, (m, tag) => `<${tag} class="cm-lp-${TABLE_CLASS[tag]}"`);
    if (tableCache.size > 300) tableCache.delete(tableCache.keys().next().value);
    tableCache.set(key, h);
  }
  return h;
}

/** blockHtml(), kept like the tables. */
function noteHtml(raw, dir, path) {
  const key = 'html\n' + path + '\n' + dir + '\n' + raw;
  let h = tableCache.get(key);
  if (h == null) {
    h = blockHtml(raw, (p) => pictureHtml(p, dir, path));
    if (tableCache.size > 300) tableCache.delete(tableCache.keys().next().value);
    tableCache.set(key, h);
  }
  return h;
}

/** The closing tag for an opening one: a later tag beside it, past others of the same name. */
function closingTag(doc, node, name) {
  let deep = 0;
  for (let c = node.nextSibling; c; c = c.nextSibling) {
    const t = c.name === 'HTMLTag' && tagOf(doc.sliceString(c.from, c.to));
    if (!t || t.name !== name) continue;
    if (!t.close) deep++;
    else if (!deep--) return c;
  }
  return null;
}

const getTree = (state) => ensureSyntaxTree(state, state.doc.length, 200) || syntaxTree(state);

/** Line numbers touched by any selection range: they show their raw markup. */
function activeLines(state) {
  const doc = state.doc, active = new Set();
  for (const r of state.selection.ranges) {
    const a = doc.lineAt(r.from).number, b = doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) active.add(n);
  }
  return active;
}

/** The mouse button went down (true) or up (false) in the text. */
const press = StateEffect.define();
/** For an editor that opens under a mouse button that is already down. */
export const startPressed = Facet.define({ combine: (v) => v.some(Boolean) });

/**
 * What to show as Markdown: { active: line numbers, carets: positions or null, spans: tables (see
 * spannedTables), held }.
 * With `carets`, only the markup a caret touches shows; otherwise all of the active lines do.
 * While the mouse button is down nothing changes, so the text can't move away under the pointer.
 */
function reveal(state, v, tr) {
  if (!stayRendered(state)) return { active: activeLines(state), carets: null, spans: [], held: false };
  let held = v ? v.held : state.facet(startPressed);
  if (tr) {
    if (tr.docChanged || (tr.selection && !tr.isUserEvent('select.pointer'))) held = false;
    for (const e of tr.effects) if (e.is(press)) held = e.value;
  }
  if (held) return v?.carets ? { active: v.active, carets: v.carets, spans: v.spans, held } : { active: new Set(), carets: [], spans: [], held };
  const carets = state.selection.ranges.map((r) => r.head);
  return { active: new Set(carets.map((p) => state.doc.lineAt(p).number)), carets, spans: spannedTables(state), held };
}

const pressing = ViewPlugin.fromClass(class {
  constructor(view) {
    this.up = () => { if (view.state.field(field, false)?.held) view.dispatch({ effects: press.of(false) }); };
    for (const t of ['mouseup', 'dragend', 'blur']) window.addEventListener(t, this.up);
  }
  destroy() { for (const t of ['mouseup', 'dragend', 'blur']) window.removeEventListener(t, this.up); }
}, {
  eventObservers: {
    mousedown(e, view) { if (e.button === 0 && stayRendered(view.state)) view.dispatch({ effects: press.of(true) }); }
  }
});

/**
 * Decorations for the whole document, or (with `ranges`) only for the top-level
 * blocks that start inside those ranges. Returns an unsorted array of ranges.
 */
function collect(state, tree, { active, carets, spans }, ranges = null) {
  const doc = state.doc;
  const dir = state.facet(docDir), path = state.facet(docPath);
  const cell = state.facet(cellMode);
  const refs = references(state, tree);
  const lineActive = (pos) => active.has(doc.lineAt(pos).number);
  /** Does this piece of markup show? When a caret touches it, or is on its line (see reveal). */
  const shows = (from, to) => (carets ? carets.some((p) => p >= from && p <= to) : lineActive(from));
  /** The same for what starts a line ("- ", "> "): not with the caret right after it, where the text begins. */
  const prefixShows = (from, to) => (carets ? carets.some((p) => p >= from && (p < to || (p === to && !/\s/.test(doc.sliceString(to - 1, to))))) : lineActive(from));
  const blockActive = (from, to) => {
    const a = doc.lineAt(from).number, b = doc.lineAt(to).number;
    for (let n = a; n <= b; n++) if (active.has(n)) return true;
    return false;
  };

  const decos = [];
  const add = (from, to, d) => decos.push(d.range(from, to));
  // Link / image punctuation and the URL, while the line is being edited.
  const markup = (n) => {
    for (let c = n.node.firstChild; c; c = c.nextSibling) {
      if (['LinkMark', 'URL', 'LinkTitle', 'LinkLabel'].includes(c.name)) add(c.from, c.to, syn);
    }
  };
  let listDepth = -1;
  // List items drawn with a ListPrefix: their marks need no decorations of their own.
  const prefixed = new Set();
  const itemHang = new Map();
  // Lists count up from their first number, whatever the others are typed as, as in print.
  const numbers = new Map();
  const numberOf = (item) => {
    if (!numbers.has(item.from)) {
      let count = null, chars = 0;
      const items = [];
      for (let c = item.parent.firstChild; c; c = c.nextSibling) {
        const m = c.name === 'ListItem' && c.firstChild;
        if (m?.name !== 'ListMark') continue;
        const typed = doc.sliceString(m.from, m.to);
        count = count === null ? parseInt(typed, 10) : count + 1;
        const label = count + typed.slice(-1);
        chars = Math.max(chars, label.length);
        items.push([c.from, label]);
      }
      for (const [from, label] of items) numbers.set(from, { label, chars });
    }
    return numbers.get(item.from);
  };

  let range = null;
  const enter = (n) => {
      const name = n.name;
      // Partial rebuild: only top-level blocks that start inside the range.
      if (range && n.node.parent && !n.node.parent.parent && (n.from < range.from || n.from > range.to)) return false;
      let m;
      if ((m = /^ATXHeading(\d)$/.exec(name)) || (m = /^SetextHeading(\d)$/.exec(name))) {
        add(doc.lineAt(n.from).from, doc.lineAt(n.from).from, line('cm-lp-h' + m[1]));
        return;
      }
      switch (name) {
        case 'HeaderMark': {
          let end = n.to;
          if (doc.sliceString(end, end + 1) === ' ') end++;
          if (shows(n.from, end)) { add(n.from, n.to, syn); return; }
          const parent = n.node.parent?.name || '';
          if (parent.startsWith('SetextHeading')) { add(doc.lineAt(n.from).from, doc.lineAt(n.from).from, line('cm-lp-faint')); return; }
          add(n.from, end, hide);
          return;
        }
        case 'EmphasisMark': case 'StrikethroughMark': case 'HighlightMark': case 'SubscriptMark': case 'SuperscriptMark':
          add(n.from, n.to, shows(n.node.parent.from, n.node.parent.to) ? syn : hide);
          return;
        case 'CodeMark': {
          const p = n.node.parent?.name;
          if (p === 'InlineCode') add(n.from, n.to, shows(n.node.parent.from, n.node.parent.to) ? syn : hide);
          return;
        }
        case 'StrongEmphasis': add(n.from, n.to, mark('cm-lp-strong')); return;
        case 'Emphasis': add(n.from, n.to, mark('cm-lp-em')); return;
        case 'Strikethrough': add(n.from, n.to, mark('cm-lp-strike')); return;
        case 'Subscript': add(n.from, n.to, mark('cm-lp-sub')); return;
        case 'Superscript': add(n.from, n.to, mark('cm-lp-sup')); return;
        case 'Highlight': add(n.from, n.to, mark('cm-lp-hl')); return;
        case 'InlineCode': add(n.from, n.to, mark('cm-lp-code')); return;
        case 'Link': {
          // [[wiki links]] parse as a Link inside brackets: the wiki pass below draws them.
          if (doc.sliceString(n.from - 1, n.from) === '[' && doc.sliceString(n.to, n.to + 1) === ']') return false;
          if (!destination(state, n.node, refs)) { add(n.from, n.to, mark('cm-lp-plain')); return; } // just text in brackets, such as list[0]
          if (shows(n.from, n.to)) { markup(n); return; }
          const marks = n.node.getChildren('LinkMark');
          if (marks.length >= 2) {
            add(marks[0].from, marks[0].to, hide);
            if (marks[1].from > marks[0].to) add(marks[0].to, marks[1].from, mark('cm-lp-link'));
            add(marks[1].from, n.to, hide);
          }
          return; // on to what's in its text: bold, code, a picture
        }
        case 'Autolink': {
          const show = shows(n.from, n.to);
          for (const c of n.node.getChildren('LinkMark')) add(c.from, c.to, show ? syn : hide);
          return;
        }
        case 'URL': // an address by itself
          if (!/^(Link|Image|LinkReference)$/.test(n.node.parent?.name)) add(n.from, n.to, mark('cm-lp-link'));
          return;
        case 'FootnoteRef': {
          if (!refs.notes.has(footnoteLabel(doc.sliceString(n.from, n.to)))) { add(n.from, n.to, mark('cm-lp-plain')); return; } // no such footnote: text
          if (shows(n.from, n.to)) { add(n.from, n.from + 2, syn); add(n.to - 1, n.to, syn); return; }
          const label = footnoteLabel(doc.sliceString(n.from, n.to));
          add(n.from, n.to, Decoration.replace({ widget: new NoteNumber(String(refs.notes.get(label) || label), false) }));
          return;
        }
        case 'FootnoteDefinition': {
          // The first of a group has a line above it.
          const a = doc.lineAt(n.from).number, first = n.node.prevSibling?.name !== 'FootnoteDefinition';
          for (let l = a; l <= doc.lineAt(n.to).number; l++) add(doc.line(l).from, doc.line(l).from, line('cm-lp-fndef' + (l === a && first ? ' cm-lp-fnfirst' : '')));
          const m = n.node.getChild('FootnoteMark'), last = n.node.lastChild;
          if (m && refs.notes.get(footnoteLabel(doc.sliceString(m.from, m.to))) && /^(Paragraph|BulletList|OrderedList|Blockquote)$/.test(last?.name)) add(n.to, n.to, Decoration.widget({ widget: new NoteBack(), side: 1 }));
          return;
        }
        case 'FootnoteMark': {
          let end = n.to;
          if (doc.sliceString(end, end + 1) === ' ') end++;
          if (prefixShows(n.from, end)) { add(n.from, end, mark('cm-lp-mark cm-lp-fnraw')); return; }
          const label = footnoteLabel(doc.sliceString(n.from, n.to));
          add(n.from, end, Decoration.replace({ widget: new NoteNumber(String(refs.notes.get(label) || label), true) }));
          return;
        }
        case 'Escape': // \* shows as *
          if (!shows(n.from, n.to)) { add(n.from, n.from + 1, hide); add(n.from + 1, n.to, mark('cm-lp-plain')); }
          return;
        case 'Entity': {
          const raw = doc.sliceString(n.from, n.to), ch = md.utils.unescapeAll(raw);
          if (ch !== raw && !shows(n.from, n.to)) add(n.from, n.to, Decoration.replace({ widget: new Entity(ch) }));
          return;
        }
        case 'HardBreak': // a \ that ends a line
          if (doc.sliceString(n.from, n.from + 1) === '\\' && !shows(n.from, n.from + 1)) add(n.from, n.from + 1, hide);
          return;
        case 'Image': {
          const to = destination(state, n.node, refs), m = n.node.getChildren('LinkMark');
          if (!to) { add(n.from, n.to, mark('cm-lp-plain')); return; } // names a label the note doesn't have: text
          const img = to.url && m.length > 1 && new Img(to.url, md.utils.unescapeAll(doc.sliceString(m[0].to, m[1].from)), to.title, dir, path);
          if (shows(n.from, n.to)) {
            markup(n);
            if (img && carets) add(n.to, n.to, Decoration.widget({ widget: img, side: 1 })); // the picture stays, after its Markdown
            return;
          }
          if (img) add(n.from, n.to, Decoration.replace({ widget: img }));
          return false;
        }
        case 'HTMLTag': {
          const raw = doc.sliceString(n.from, n.to), tag = tagOf(raw);
          if (!tag || tag.close) return;
          if (tag.name === 'br') {
            if (!cell && !shows(n.from, n.to)) add(n.from, n.to, Decoration.replace({ widget: new Break() })); // a cell draws its own
            return;
          }
          const p = imgTag(raw);
          if (p) {
            const img = new Img(p.src, p.alt, p.title, dir, path, sizeStyle(p));
            if (!shows(n.from, n.to)) add(n.from, n.to, Decoration.replace({ widget: img }));
            else if (carets) add(n.to, n.to, Decoration.widget({ widget: img, side: 1 }));
            return;
          }
          const cls = TEXT_TAGS[tag.name], end = cls && closingTag(doc, n.node, tag.name);
          if (!end) return;
          const show = shows(n.from, end.to);
          add(n.from, n.to, show ? syn : hide);
          if (end.from > n.to) add(n.to, end.from, mark(cls));
          add(end.from, end.to, show ? syn : hide);
          return;
        }
        case 'HTMLBlock': {
          if (cell) return;
          const raw = doc.sliceString(n.from, n.to);
          if (n.node.parent?.parent) { // in a list or a quote: only a picture by itself
            const p = imgTag(raw.trim());
            if (p && !shows(n.from, n.to)) add(n.from, n.to, Decoration.replace({ widget: new Img(p.src, p.alt, p.title, dir, path, sizeStyle(p)) }));
            return;
          }
          if (blockActive(n.from, n.to)) return;
          const html = noteHtml(raw, dir, path);
          if (html) add(doc.lineAt(n.from).from, doc.lineAt(n.to).to, Decoration.replace({ widget: new HtmlBlock(html, dir), block: true }));
          return false;
        }
        case 'Blockquote': {
          let depth = 1;
          for (let p = n.node.parent; p; p = p.parent) if (p.name === 'Blockquote') depth++;
          let alert = '';
          if (n.node.parent?.name === 'Document') {
            const ln = doc.lineAt(n.from), m = /^( {0,3}> ?)(\S.*)$/.exec(ln.text);
            alert = m ? alertKind(m[2]) : '';
            const from = ln.from + (m?.[1].length || 0);
            if (alert && !shows(ln.from, ln.to)) add(from, ln.to, Decoration.replace({ widget: new AlertTitle(alert) }));
          }
          const cls = depth === 1 ? line('cm-lp-quote' + (alert && ` cm-lp-alert cm-lp-alert-${alert}`)) : Decoration.line({ class: 'cm-lp-quotein', attributes: { style: `--quotes:${depth}` } });
          for (let l = doc.lineAt(n.from).number; l <= doc.lineAt(n.to).number; l++) add(doc.line(l).from, doc.line(l).from, cls);
          return;
        }
        case 'QuoteMark': {
          let end = n.to;
          if (doc.sliceString(end, end + 1) === ' ') end++;
          if (prefixShows(n.from, end)) { add(n.from, n.to, syn); return; }
          add(n.from, end, hide);
          return;
        }
        case 'BulletList': case 'OrderedList': listDepth++; return;
        case 'ListItem': {
          const ln = doc.lineAt(n.from);
          const lead = doc.sliceString(ln.from, n.from);
          const mk = n.node.firstChild;
          if (!/^[ \t]*$/.test(lead) || !mk || mk.name !== 'ListMark') return;
          const bullet = n.node.parent?.name === 'BulletList';
          let end = mk.to;
          if (doc.sliceString(end, end + 1) === ' ') end++;
          const task = mk.nextSibling?.name === 'Task' ? mk.nextSibling.firstChild : null;
          let taskAt = 0, checked = false;
          if (task && task.name === 'TaskMarker' && doc.lineAt(task.from).number === ln.number) {
            taskAt = task.from - ln.from;
            checked = /x/i.test(doc.sliceString(task.from, task.to));
            end = task.to;
            if (doc.sliceString(end, end + 1) === ' ') end++;
          }
          const depth = Math.max(0, listDepth);
          // Numbers line up on the right, sized for the longest in the list ("9." and "10.").
          const { label, chars } = bullet ? { label: '', chars: 0 } : numberOf(n.node);
          const kind = task && taskAt ? (bullet ? 'task' : 'otask') : bullet ? 'bullet' : 'num';
          const em = depth * LEVEL_EM + markerEm(kind, label, chars);
          itemHang.set(n.from, em);
          add(ln.from, ln.from, hang(em, true));
          if (prefixShows(ln.from, end)) {
            // Being edited: the raw "- [ ] " shows, in a box as wide as the drawn one.
            add(ln.from, end, Decoration.mark({ class: 'cm-lp-rawprefix', attributes: { style: `min-width:${em}em` } }));
            return;
          }
          prefixed.add(mk.from);
          if (task && taskAt) prefixed.add(task.from);
          add(ln.from, end, Decoration.replace({ widget: new ListPrefix(depth, kind, label, checked, taskAt, chars) }));
          if (checked) { const e2 = ln.to; if (end < e2) add(end, e2, mark('cm-lp-done')); }
          return;
        }
        case 'Paragraph': {
          // Lines after the first in a list item: in line with the item's text.
          const item = n.node.parent;
          if (item?.name === 'FootnoteDefinition' && !inQuote(item)) {
            // More paragraphs of a footnote, without the indent the Markdown needs.
            for (let l = Math.max(doc.lineAt(item.from).number + 1, doc.lineAt(n.from).number); l <= doc.lineAt(n.to).number; l++) {
              const L = doc.line(l), ws = /^[ \t]*/.exec(L.text)[0].length;
              if (ws && !prefixShows(L.from, L.from + ws)) add(L.from, L.from + ws, hide);
            }
            return;
          }
          if (item?.name !== 'ListItem' || !itemHang.has(item.from)) return;
          const em = itemHang.get(item.from);
          const first = doc.lineAt(item.from).number;
          for (let l = Math.max(first + 1, doc.lineAt(n.from).number); l <= doc.lineAt(n.to).number; l++) {
            const L = doc.line(l);
            add(L.from, L.from, hang(em, false));
            const ws = /^[ \t]*/.exec(L.text)[0].length;
            if (ws && !prefixShows(L.from, L.from + ws)) add(L.from, L.from + ws, hide);
          }
          return;
        }
        case 'ListMark': {
          if (prefixed.has(n.from)) return;
          if (prefixShows(n.from, n.to + (doc.sliceString(n.to, n.to + 1) === ' ' ? 1 : 0))) { add(n.from, n.to, syn); return; }
          if (n.node.parent?.parent?.name === 'BulletList') {
            const task = n.node.nextSibling?.name === 'Task';
            let end = n.to;
            if (doc.sliceString(end, end + 1) === ' ') end++;
            add(n.from, end, task ? hide : Decoration.replace({ widget: new Bullet(Math.max(0, listDepth)) }));
          } else if (n.node.parent?.name === 'ListItem') {
            const { label } = numberOf(n.node.parent);
            if (label !== doc.sliceString(n.from, n.to)) add(n.from, n.to, Decoration.replace({ widget: new ListNumber(label) }));
          }
          return;
        }
        case 'TaskMarker': {
          if (prefixed.has(n.from)) return;
          if (shows(n.from, n.to)) { add(n.from, n.to, syn); return; }
          const checked = /x/i.test(doc.sliceString(n.from, n.to));
          add(n.from, n.to, Decoration.replace({ widget: new Task(checked) }));
          if (checked) {
            const end = doc.lineAt(n.from).to;
            if (n.to + 1 < end) add(n.to + 1, end, mark('cm-lp-done'));
          }
          return;
        }
        case 'HorizontalRule':
          add(n.from, n.to, shows(n.from, n.to) ? syn : Decoration.replace({ widget: new Rule() }));
          return;
        case 'FencedCode': case 'CodeBlock': {
          const a = doc.lineAt(n.from).number, b = doc.lineAt(n.to).number;
          const show = blockActive(n.from, n.to), quoted = inQuote(n.node);
          if (name === 'FencedCode' && !show && b > a && !quoted) {
            const info = doc.line(a).text.replace(/^\s*(```+|~~~+)\s*/, '').trim().split(/\s/)[0].toLowerCase();
            const closed = /^\s*(```|~~~)/.test(doc.line(b).text);
            if (closed && (info === 'mermaid' || info === 'math')) {
              const body = doc.sliceString(doc.line(a + 1).from, doc.line(b).from).replace(/\n$/, '');
              const w = info === 'math' ? new MathWidget(body.trim(), true) : new MermaidWidget(body, document.documentElement.dataset.theme || '');
              add(doc.line(a).from, doc.line(b).to, Decoration.replace({ widget: w, block: true }));
              return false;
            }
          }
          if (name === 'FencedCode' && show && b > a && !quoted) {
            // Being edited: the drawing shows under its source and follows it.
            const info = fenceInfo(doc.line(a).text);
            if ((info === 'mermaid' || info === 'math') && /^\s*(```|~~~)/.test(doc.line(b).text)) {
              const body = doc.sliceString(doc.line(a + 1).from, doc.line(b).from).replace(/\n$/, '');
              add(doc.line(b).to, doc.line(b).to, Decoration.widget({ widget: new LivePreview(info, info === 'math' ? body.trim() : body, document.documentElement.dataset.theme || ''), block: true, side: 1 }));
            }
          }
          // Inside a list item: in line with the item's text, without the indent the Markdown needs.
          const item = n.node.parent?.name === 'ListItem' && itemHang.has(n.node.parent.from) ? n.node.parent : null;
          const nest = item ? Decoration.line({ attributes: { style: `margin-left:calc(6px + ${itemHang.get(item.from)} * var(--rd-size, 15.5px))` } }) : null;
          // The same for a footnote's four spaces; its lines are moved in already.
          const inNote = n.node.parent?.name === 'FootnoteDefinition' && !quoted;
          const cut = item ? /^[ \t]*/.exec(doc.line(a).text)[0].length : 0;
          for (let l = a; l <= b; l++) {
            const ln = doc.line(l);
            const q = quoted ? quoteMarks(ln.text) : 0; // the quote's own "> ", which isn't code
            const fence = name === 'FencedCode' && (l === a || (l === b && /^\s*(```|~~~)/.test(ln.text.slice(q))));
            const ws = nest && !quoted ? Math.min(cut, /^[ \t]*/.exec(ln.text)[0].length) : inNote && l > doc.lineAt(n.node.parent.from).number ? /^(\t| {0,4})/.exec(ln.text)[0].length : 0;
            if (nest) add(ln.from, ln.from, nest);
            let cls = 'cm-lp-pre';
            if (l === a) cls += ' cm-lp-pre-first';
            if (l === b) cls += ' cm-lp-pre-last';
            // Both fences show while the caret is on either one (click the header's empty part);
            // editing the code inside leaves them hidden.
            const raw = carets ? active.has(a) || active.has(b) : show;
            // The opening fence becomes a header: the language (click to change it) and Copy.
            // The closing one shrinks to the block's bottom edge.
            const head = fence && !raw && l === a, foot = fence && !raw && l === b;
            if (head) cls += ' cm-lp-codeline';
            else if (foot) cls += ' cm-lp-fenceend';
            else if (fence && !raw) cls += ' cm-lp-fence';
            add(ln.from, ln.from, line(cls));
            // The header covers the fence's indent too, or the bar wraps under the spaces.
            if (q && l > a && !foot) add(ln.from, ln.from + q, prefixShows(ln.from, ln.from + q) ? syn : hide);
            if (head) add(ln.from + (quoted ? q : 0), ln.to, Decoration.replace({ widget: new CodeHeader(fenceInfo(ln.text, false)) }));
            if (foot && ln.to > ln.from) add(ln.from, ln.to, Decoration.replace({}));
            if (ws && !head && !foot) add(ln.from, ln.from + ws, hide);
            if (fence && raw && ln.to > ln.from + ws + q) add(ln.from + ws + q, ln.to, syn);
          }
          return false;
        }
        case 'Table': {
          const from = doc.lineAt(n.from).from, to = doc.lineAt(n.to).to;
          if (spans.includes(from) || (blockActive(n.from, n.to) && !drawnWhileActive(state, from, to))) {
            for (let l = doc.lineAt(n.from).number; l <= doc.lineAt(n.to).number; l++) {
              const ln = doc.line(l);
              add(ln.from, ln.from, line('cm-lp-tablesrc'));
              if (/^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(ln.text)) { if (ln.to > ln.from) add(ln.from, ln.to, syn); }
              else for (let i = ln.text.indexOf('|'); i >= 0; i = ln.text.indexOf('|', i + 1)) add(ln.from + i, ln.from + i + 1, syn);
            }
            return false;
          }
          add(from, to, Decoration.replace({ widget: new TableWidget(tableHtml(doc.sliceString(from, to), dir, path, refs), dir), block: true }));
          return false;
        }
      }
  };
  const leave = (n) => { if (n.name === 'BulletList' || n.name === 'OrderedList') listDepth--; };
  if (!ranges) tree.iterate({ enter, leave });
  else for (const r of ranges) { range = r; listDepth = -1; tree.iterate({ from: r.from, to: r.to, enter, leave }); }

  if (cell) return decos; // drawn tables show wiki links, tags and math as plain text

  // [[Wiki links]] and #tags, which the Markdown parser doesn't know about.
  const inCode = (pos) => {
    for (let x = tree.resolveInner(pos, 1); x; x = x.parent) if (/^(FencedCode|CodeBlock|InlineCode|CodeText|URL|HTMLBlock|Comment|Autolink)/.test(x.name)) return true;
    return false;
  };
  // Math: anything the Markdown parser decorated inside a formula is dropped (an
  // underscore in TeX isn't emphasis).
  const covered = [];
  const extra = [];
  const addX = (f, t, d) => extra.push(d.range(f, t));
  const scan = (from, to) => {
    for (let l = doc.lineAt(from).number, last = doc.lineAt(to).number; l <= last; l++) {
      const ln = doc.line(l);
      if (ln.text.indexOf('$') >= 0) {
        // $$ … $$ display math: one line, or lines without a blank one between.
        if (/^\s*\$\$/.test(ln.text) && !inCode(ln.from + ln.text.indexOf('$'))) {
          let e = l;
          const one = /^\s*\$\$(.*\S.*)\$\$\s*$/.exec(ln.text);
          const closes = (k) => /\$\$\s*$/.test(k === l ? doc.line(k).text.replace(/^\s*\$\$/, '') : doc.line(k).text);
          if (!one) { while (e < doc.lines && doc.line(e + 1).text.trim() && (e === l || !closes(e))) e++; }
          const endLn = doc.line(e);
          if (one || (e > l && /\$\$\s*$/.test(endLn.text))) {
            let act = false;
            for (let k = l; k <= e; k++) if (active.has(k)) act = true;
            const src = doc.sliceString(ln.from, endLn.to).trim().replace(/^\$\$/, '').replace(/\$\$$/, '').trim();
            covered.push({ from: ln.from, to: endLn.to });
            if (act) {
              const s1 = ln.from + ln.text.indexOf('$$');
              addX(s1, s1 + 2, syn);
              const s2 = endLn.from + endLn.text.lastIndexOf('$$');
              if (s2 > s1) addX(s2, s2 + 2, syn);
              addX(ln.from, endLn.to, mark('cm-lp-mathsrc'));
              addX(endLn.to, endLn.to, Decoration.widget({ widget: new LivePreview('math', src, ''), block: true, side: 1 }));
            } else addX(ln.from, endLn.to, Decoration.replace({ widget: new MathWidget(src, true), block: true }));
            l = e;
            continue;
          }
        }
        for (const m of ln.text.matchAll(INLINE_MATH)) {
          const a = ln.from + m.index, b = a + m[0].length;
          if (inCode(a + 1)) continue;
          covered.push({ from: a, to: b });
          if (shows(a, b)) { addX(a, a + 1, syn); addX(b - 1, b, syn); addX(a + 1, b - 1, mark('cm-lp-mathsrc')); }
          else addX(a, b, Decoration.replace({ widget: new MathWidget(m[1], false) }));
        }
      }
      if (ln.text.indexOf('[[') < 0 && ln.text.indexOf('#') < 0) continue;
      for (const m of ln.text.matchAll(WIKI_RE)) {
        const a = ln.from + m.index, b = a + m[0].length;
        if (inCode(a + 2)) continue;
        const w = splitWiki(m[1]);
        const missing = w.target && !notes.resolve(w.target, state.facet(docPath)) ? ' cm-lp-missing' : '';
        if (shows(a, b)) {
          add(a, a + 2, syn); add(b - 2, b, syn);
          add(a + 2, b - 2, mark('cm-lp-wikisrc' + missing));
          continue;
        }
        add(a, a + 2, hide);
        const bar = m[1].indexOf('|');
        if (bar >= 0) add(a + 2, a + 3 + bar, hide);
        const shown = bar >= 0 ? a + 3 + bar : a + 2;
        if (b - 2 > shown) add(shown, b - 2, Decoration.mark({ class: 'cm-lp-wiki' + missing, attributes: { title: (missing ? 'New note: ' : 'Open ') + w.target + (w.heading ? ' › ' + w.heading : '') } }));
        add(b - 2, b, hide);
      }
      for (const m of ln.text.matchAll(TAG_RE)) {
        const a = ln.from + m.index + m[1].length;
        // "# Heading" has a space; "#tag" at the start of a line is a tag.
        if (inCode(a + 1)) continue;
        add(a, a + 1 + m[2].length, mark('cm-lp-tag'));
      }
    }
  };
  if (!ranges) scan(0, doc.length);
  else for (const r of ranges) scan(r.from, r.to);
  if (!covered.length) return decos.concat(extra);
  const inside = (d) => d.from !== d.to && covered.some((c) => d.from >= c.from && d.to <= c.to);
  return decos.filter((d) => !inside(d)).concat(extra);
}

function toSet(decos) {
  decos.sort((a, b) => a.from - b.from || a.value.startSide - b.value.startSide);
  const builder = new RangeSetBuilder();
  for (const d of decos) builder.add(d.from, d.to, d.value);
  return builder.finish();
}

/** The document's top-level blocks (paragraphs, lists, tables, ...). */
function topBlocks(tree) {
  const out = [];
  for (let c = tree.topNode.firstChild; c; c = c.nextSibling) out.push({ name: c.name, from: c.from, to: c.to });
  return out;
}

/** Sorts and merges [from, to] ranges that overlap or touch. */
function merge(rs) {
  rs.sort((a, b) => a.from - b.from);
  const out = [];
  for (const r of rs) {
    const last = out[out.length - 1];
    if (last && r.from <= last.to + 1) last.to = Math.max(last.to, r.to);
    else out.push({ ...r });
  }
  return out;
}

/** Grows each range to cover every top-level block it touches, in whole lines. */
function expand(rs, tops, doc) {
  return merge(rs.map((r) => {
    let { from, to } = r;
    for (const b of tops) if (b.from <= r.to && b.to >= r.from) { from = Math.min(from, b.from); to = Math.max(to, b.to); }
    from = Math.max(0, Math.min(from, doc.length)); to = Math.max(from, Math.min(to, doc.length));
    return { from: doc.lineAt(from).from, to: doc.lineAt(to).to };
  }));
}

function full(state, r = reveal(state)) {
  const tree = getTree(state);
  return { decos: toSet(collect(state, tree, r)), tree, ...r, tops: topBlocks(tree), gen: remoteGen, refs: references(state, tree).key };
}

/**
 * The decorations with those in `rs` (sorted ranges) swapped for `add`. Only the decorations
 * between the first range and the last are looked at: on a long note, checking all of them
 * took longer than the rest of the update.
 */
function redo(decos, rs, add) {
  if (!rs.length) return add.length ? decos.update({ add, sort: true }) : decos;
  return decos.update({
    filter: (f) => !rs.some((r) => f >= r.from && f <= r.to),
    filterFrom: rs[0].from, filterTo: rs[rs.length - 1].to,
    add, sort: true
  });
}

const lineRange = (doc, n) => { const l = doc.line(n); return { from: l.from, to: l.to }; };

/**
 * Typing or moving the cursor redoes only the blocks it touched: the rest of the
 * decorations are mapped through the change. Falls back to a full rebuild when the
 * edit changed how the rest of the document parses (say an unclosed code fence).
 */
function update(v, tr) {
  const state = tr.state, r = reveal(state, v, tr), { active, carets } = r;
  if (tr.startState.facet(docDir) !== state.facet(docDir) || tr.startState.facet(docPath) !== state.facet(docPath) || v.gen !== remoteGen) return full(state, r);
  if (state.facet(cellMode) || tr.effects.some((e) => e.is(showTableSource))) return full(state, r);
  if (r.spans.length || v.spans.length) { if (tr.docChanged || String(r.spans) !== String(v.spans)) return full(state, r); }
  const tree = getTree(state);
  if (!tr.docChanged && tree !== v.tree) return full(state, r);
  // Within a line, moving the caret changes which of its symbols show.
  const moved = !!carets && String(carets) !== String(v.carets);
  const doc = state.doc;
  const ranges = [];
  for (const n of active) if (!v.active.has(n) || tr.docChanged || moved) ranges.push(lineRange(doc, n));
  if (!tr.docChanged) {
    for (const n of v.active) if ((!active.has(n) || moved) && n <= doc.lines) ranges.push(lineRange(doc, n));
    if (!ranges.length) return { ...v, ...r };
    const rs = expand(merge(ranges), v.tops, doc);
    return { decos: redo(v.decos, rs, collect(state, tree, r, rs)), tree, ...r, tops: v.tops, gen: v.gen, refs: v.refs };
  }
  const ch = tr.changes;
  const tops = topBlocks(tree);
  const mapped = v.tops.map((b) => ({ name: b.name, from: ch.mapPos(b.from, 1), to: ch.mapPos(b.to, -1) }));
  for (const n of v.active) {
    if (n > tr.startState.doc.lines) continue;
    const l = tr.startState.doc.line(n);
    ranges.push({ from: ch.mapPos(l.from, -1), to: ch.mapPos(l.to, 1) });
  }
  ch.iterChangedRanges((fA, tA, fB, tB) => ranges.push({ from: fB, to: tB }));
  // Cover old and new blocks around each change, then make sure the blocks
  // outside those ranges are the same ones as before, just moved.
  let rs = expand(expand(merge(ranges), mapped, doc), tops, doc);
  rs = expand(rs, mapped, doc);
  const outside = (b) => !rs.some((r) => b.from <= r.to && b.to >= r.from);
  const a = tops.filter(outside), b = mapped.filter(outside);
  if (a.length !== b.length || a.some((x, i) => x.name !== b[i].name || x.from !== b[i].from || x.to !== b[i].to)) return full(state, r);
  // Links and pictures anywhere may use a "[label]: address" line. Looking for them in the whole
  // note on every key is slow, so only when the edited blocks have one, or had one.
  const inv = ch.invertedDesc;
  if (!hasReferences(tree, rs) && !hasReferences(v.tree, rs.map((r) => ({ from: inv.mapPos(r.from, -1), to: inv.mapPos(r.to, 1) })))) keepReferences(tree, v.tree);
  const refs = references(state, tree).key;
  if (refs !== v.refs) return full(state, r);
  const decos = redo(v.decos.map(ch), rs, collect(state, tree, r, rs));
  return { decos, tree, ...r, tops, gen: v.gen, refs };
}

const field = StateField.define({
  create: (state) => full(state),
  update,
  provide: (f) => EditorView.decorations.from(f, (v) => v.decos)
});

/** What is drawn now. `held` is true while the mouse button is down in the text. */
export { field as preview };

/** For tests: the decorations a full rebuild gives. */
export const _test = { field, full: (state) => full(state).decos };

const theme = EditorView.theme({
  '&.cm-rendered .cm-scroller': { fontFamily: 'var(--prose)', lineHeight: 'var(--rd-lh, 1.7)' },
  '&.cm-rendered .cm-content': { maxWidth: 'var(--rd-width, 780px)', margin: '0 auto', padding: '40px 40px 30vh', fontSize: 'var(--rd-size, 15.5px)' },
  '&.cm-rendered .cm-activeLine': { backgroundColor: 'transparent' },
  '.cm-lp-h1': { fontSize: '2em', fontWeight: '700', lineHeight: '1.3', paddingTop: '.3em', paddingBottom: '.25em', borderBottom: '1px solid var(--bd)', marginBottom: '.2em' },
  '.cm-lp-h2': { fontSize: '1.5em', fontWeight: '700', lineHeight: '1.35', paddingTop: '.6em' },
  '.cm-lp-h3': { fontSize: '1.25em', fontWeight: '700', paddingTop: '.4em' },
  '.cm-lp-h4': { fontSize: '1.1em', fontWeight: '700' },
  '.cm-lp-h5, .cm-lp-h6': { fontWeight: '700', color: 'var(--mu)' },
  '.cm-lp-h1 *, .cm-lp-h2 *, .cm-lp-h3 *, .cm-lp-h4 *': { color: 'var(--tx)' },
  '.cm-lp-strong': { fontWeight: '700' },
  '.cm-lp-em': { fontStyle: 'italic' },
  '.cm-lp-strike': { textDecoration: 'line-through', color: 'var(--mu)' },
  '.cm-lp-code': { fontFamily: 'var(--mono)', fontSize: '.88em', background: 'var(--ch)', borderRadius: '4px', padding: '1px 4px' },
  '.cm-lp-link, .cm-lp-link *': { color: 'var(--ac)', textDecoration: 'underline' },
  // What the editor's colours take for a link or a symbol, and is only text.
  '.cm-lp-plain, .cm-lp-plain *': { color: 'inherit !important', textDecoration: 'none !important' },
  '.cm-lp-sub, .cm-lp-sup': { fontSize: '.75em', lineHeight: '0' },
  '.cm-lp-sub': { verticalAlign: 'sub' },
  '.cm-lp-sup': { verticalAlign: 'super' },
  '.cm-lp-small': { fontSize: '.85em' },
  '.cm-lp-u': { textDecoration: 'underline' },
  '.cm-lp-kbd, .cm-lp-block kbd': { fontFamily: 'var(--mono)', fontSize: '.82em', border: '1px solid var(--bd)', borderBottomWidth: '2px', borderRadius: '4px', padding: '1px 5px' },
  '.cm-lp-hl, .cm-lp-block mark': { background: 'color-mix(in srgb, #f5c518 38%, transparent)', color: 'inherit', borderRadius: '3px', padding: '0 2px' },
  // The editor keeps every space and line break; between tags they mean nothing.
  // Its own colour, not the Source mode one on top of it; and readable in a grey quote.
  '.cm-lp-hl': { '--hl-source': 'transparent', '--quote-text': 'var(--tx)' },
  '.cm-lp-html': { display: 'flow-root', whiteSpace: 'normal', padding: '0 6px' },
  '.cm-lp-html pre': { whiteSpace: 'pre-wrap' },
  '.cm-lp-html > :first-child, .cm-lp-html > div > :first-child': { marginTop: '0' },
  '.cm-lp-html > :last-child, .cm-lp-html > div > :last-child': { marginBottom: '0' },
  '.cm-lp-html summary': { cursor: 'pointer' },
  '.cm-lp-html [align=center]': { textAlign: 'center' },
  '.cm-lp-html [align=right]': { textAlign: 'right' },
  '.cm-lp-html table[align=center]': { marginInline: 'auto' },
  '.cm-lp-fnref': { color: 'var(--ac)', fontSize: '.75em', verticalAlign: 'super', lineHeight: '0', cursor: 'pointer' },
  '.cm-line.cm-lp-fndef': { position: 'relative', marginLeft: 'calc(2.4 * var(--rd-size, 15.5px))' },
  '.cm-line.cm-lp-fnfirst': { paddingTop: '1em' },
  '.cm-lp-fnfirst::after': { content: '""', position: 'absolute', top: '.4em', right: '0', left: 'calc(-2.4 * var(--rd-size, 15.5px))', borderTop: '1px solid var(--bd)', pointerEvents: 'none' },
  '.cm-lp-fnnum, .cm-lp-fnraw': { display: 'inline-block', boxSizing: 'border-box', minWidth: 'calc(2.4 * var(--rd-size, 15.5px))', marginLeft: 'calc(-2.4 * var(--rd-size, 15.5px))', paddingRight: '.45em', textAlign: 'right', whiteSpace: 'pre' },
  '.cm-lp-fnback': { color: 'var(--ac)', cursor: 'pointer', marginLeft: '.35em' },
  '.cm-lp-quote': { borderLeft: '3px solid var(--bd)', paddingLeft: '14px !important', color: 'var(--mu)' },
  '&.cm-rendered .cm-line.cm-lp-alert': { borderLeftColor: 'var(--alert) !important', color: 'var(--tx) !important', '--quote-text': 'var(--tx)', '--quote-style': 'normal' },
  '.cm-lp-alerttitle': { color: 'var(--alert)', fontWeight: '600' },
  // A quote in a quote: a bar for each, 14px apart like the text.
  '.cm-lp-quotein': { paddingLeft: 'calc(14px * var(--quotes)) !important' },
  '.cm-lp-quotein::after': { content: '""', position: 'absolute', left: '11px', top: '0', bottom: '0', width: 'calc(14px * (var(--quotes) - 1))', background: 'repeating-linear-gradient(to right, var(--bd) 0 3px, transparent 3px 14px)', pointerEvents: 'none' },
  '.cm-lp-bullet': { color: 'var(--mu)', display: 'inline-block', width: '1.1em' },
  '.cm-line.cm-lp-li': { paddingLeft: 'calc(6px + var(--hang))', textIndent: 'calc(-1 * var(--hang-first))' },
  '.cm-lp-li *': { textIndent: '0' },
  '.cm-lp-prefix': { display: 'inline-block', boxSizing: 'border-box', whiteSpace: 'nowrap', verticalAlign: 'baseline' },
  '.cm-lp-num': { display: 'inline-block', textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: 'var(--mu)', marginRight: '.45em' },
  '.cm-lp-rawprefix': { display: 'inline-block', whiteSpace: 'pre' },
  '.cm-lp-task': { margin: '0 .45em 0 0', verticalAlign: 'middle', accentColor: 'var(--ac)' },
  '.cm-lp-done': { textDecoration: 'line-through', color: 'var(--mu)' },
  '.cm-lp-hr': { borderTop: '2px solid var(--bd)', margin: '.8em 0' },
  '.cm-lp-pre': { fontFamily: 'var(--mono)', fontSize: '.88em', padding: '0 14px !important' },
  // The selection is drawn behind the text, so a background on the line itself would hide it.
  // These are painted further back still, behind the selection.
  '.cm-lp-pre, .cm-lp-quote': { position: 'relative' },
  '.cm-lp-pre::before, .cm-lp-quote::before': { content: '""', position: 'absolute', inset: '0', zIndex: '-10', background: 'var(--ch)', borderRadius: 'inherit', pointerEvents: 'none' },
  // Inline backgrounds can wrap over lines, so there the browser's own selection shows instead.
  '&.cm-rendered .cm-lp-code::selection, &.cm-rendered .cm-lp-code ::selection, &.cm-rendered .cm-lp-mark::selection, &.cm-rendered .cm-lp-mark ::selection': { backgroundColor: 'var(--sel) !important' },
  '.cm-lp-pre-first': { borderTopLeftRadius: '6px', borderTopRightRadius: '6px', paddingTop: '4px !important' },
  '.cm-lp-pre-last': { borderBottomLeftRadius: '6px', borderBottomRightRadius: '6px', paddingBottom: '4px !important' },
  '.cm-lp-fence': { color: 'var(--mu)', fontSize: '.75em', opacity: '.6' },
  '.cm-line.cm-lp-fenceend': { fontSize: '1px', lineHeight: '2px', paddingBottom: '6px !important' },
  '.cm-lp-mark, .cm-lp-mark *': { background: 'var(--renderedMdBackground)', color: 'var(--renderedMdForeground) !important', textDecoration: 'none !important' },
  '.cm-lp-mark': { borderRadius: '3px' },
  '.cm-lp-wiki': { color: 'var(--ac)', textDecoration: 'underline', textDecorationThickness: '1px', textUnderlineOffset: '3px', cursor: 'pointer' },
  '.cm-lp-wiki.cm-lp-missing': { textDecorationStyle: 'dashed', opacity: '.75' },
  '.cm-lp-wikisrc': { color: 'var(--ac)' },
  '.cm-lp-tag': { color: 'var(--ac)', background: 'color-mix(in srgb, var(--ac) 14%, transparent)', borderRadius: '10px', padding: '0 6px', cursor: 'pointer' },
  '.cm-lp-math': { cursor: 'text' },
  '.cm-lp-mathblock': { textAlign: 'center', padding: '6px 0', overflowX: 'auto' },
  '.cm-lp-mathsrc': { fontFamily: 'var(--mono)', fontSize: '.92em' },
  '.cm-lp-mermaid': { display: 'block', textAlign: 'center', padding: '8px 0', cursor: 'text', color: 'var(--mu)' },
  '.cm-lp-mermaid svg': { width: '100% !important', height: 'auto !important', margin: '0 auto', display: 'block' },
  '.cm-lp-mmd-err': { color: 'var(--tx)', background: 'var(--ch)', border: '1px dashed var(--bd)', borderRadius: '6px', padding: '8px 12px', whiteSpace: 'pre-wrap', fontFamily: 'var(--mono)', fontSize: '.85em', margin: 0 },
  '.math-err': { fontFamily: 'var(--mono)', borderBottom: '1px dashed currentColor' },
  '.cm-lp-faint': { opacity: '.4', fontSize: '.8em' },
  '.cm-lp-tablesrc': { fontFamily: 'var(--mono)', fontSize: '.9em' },
  '.cm-lp-img': { maxWidth: '100%', borderRadius: '4px', verticalAlign: 'middle' },
  '.cm-lp-imgalt': { color: 'var(--mu)', fontStyle: 'italic' },
  '.cm-lp-block': { cursor: 'text', padding: '4px 0' },
  '.cm-lp-block table': { borderCollapse: 'collapse', fontSize: '.95em' },
  '.cm-lp-block th, .cm-lp-block td': { border: '1px solid var(--bd)', padding: '6px 14px', textAlign: 'left' },
  '.cm-lp-block th': { background: 'var(--ch)' },
  '.cm-lp-block code': { fontFamily: 'var(--mono)', fontSize: '.88em', background: 'var(--ch)', borderRadius: '4px', padding: '1px 4px' }
});

export function livePreview({ tables = false } = {}) {
  return [tables ? tableEditing() : [], listKeys(), field, codeBlocks(), pressing, theme, EditorView.lineWrapping, EditorView.editorAttributes.of({ class: 'cm-rendered' })];
}
