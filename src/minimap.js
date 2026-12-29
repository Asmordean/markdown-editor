// Minimap scrollbar: a small picture of the whole note beside the editor, drawn on a canvas.
//
// Based on @replit/codemirror-minimap 0.5.2 by Brady Madden (Replit), MIT License:
// https://github.com/replit/codemirror-minimap
// That package worked out every line of the note after every change: it copied the whole note
// into one string, parsed it again with its own parser and coloured all of it, which made typing
// in a long note slow. Here only the rows that fit in the minimap are drawn, coloured from the
// editor's own syntax tree, and drawing waits for the next frame. How many rows each line wraps to
// is kept for the whole note (see RowMap), worked out again only for the lines an edit touches. Its error markers
// (lint) and gutters are left out: ForgePad doesn't use them.
import { ChangeSet, Facet, RangeSet, combineConfig } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { foldEffect, unfoldEffect, foldedRanges, highlightingFor, syntaxTree } from '@codemirror/language';
import { highlightTree } from '@lezer/highlight';

const Scale = {
  PixelMultiplier: 2, // canvas pixels per screen pixel
  SizeRatio: 4, // the note is drawn this many times smaller
  MaxWidth: 120 // widest the minimap gets, in pixels
};
const WIDTH_RATIO = 6;

// A big file whose minimap takes longer than this (ms) to work out goes without: main.js hears of
// it as "fp-minimap-slow". Smaller files always get one, however busy the computer is.
const PATIENCE = 1500;
const BIG = 500000; // characters

const Config = Facet.define({
  combine: (c) => {
    const configs = c.filter(Boolean).map(({ create, ...rest }) => ({ ...rest, enabled: true }));
    return combineConfig(configs, { enabled: configs.length > 0, displayText: 'characters', showOverlay: 'always' });
  }
});

const foldsChanged = (u) => u.transactions.some((tr) => tr.effects.some((e) => e.is(foldEffect) || e.is(unfoldEffect)));

// ---------------------------------------------------------------- rows

/**
 * The minimap is a picture of its own rows, like VS Code's: every line takes the rows it wraps to
 * as it shows on screen, worked out here from its text, and a fold takes one row. Those only
 * change when the text, the folds, what Rendered mode hides or the width do, never while
 * scrolling. (Taking the heights from the editor instead meant taking its guesses for lines off
 * screen, which it corrects as they come on screen: rows came and went, and everything below them
 * moved.)
 *
 * Rows are measured in plain lines (`unit`, a plain line's height in the editor). A heading takes
 * its own height in them, a drawn table its height, and in Rendered mode a line's text is what
 * shows: a link's text without its address, no # or ** symbols.
 */

// Text widths in a line's font, measured on a canvas: words come up again and again, so they're kept.
const measurer = document.createElement('canvas').getContext('2d');
const widths = new Map(); // font -> word -> width
function textWidth(font, s) {
  let byWord = widths.get(font);
  if (!byWord) widths.set(font, (byWord = new Map()));
  let w = byWord.get(s);
  if (w === undefined) {
    if (measurer.font !== font) measurer.font = font;
    w = measurer.measureText(s).width;
    if (s.length <= 40) { if (byWord.size > 20000) byWord.clear(); byWord.set(s, w); }
  }
  return w;
}

const HUGE_LINE = 100000;
/** The rows of a huge line (a picture inside an SVG, minified code): evenly long, going by samples of its text. */
function evenRows(text, font, width) {
  const len = text.length, sample = [0, len >> 1, len - 1000].map((i) => text.slice(i, i + 1000));
  const char = sample.reduce((w, s) => w + textWidth(font, s), 0) / 3000;
  const word = 3000 / (sample.join('').split(/\s+/).length || 1); // rows end at a space, half a word early on average
  const per = Math.max(1, Math.floor(width / char - (word < width / char ? word / 2 : 0)));
  return { length: Math.ceil(len / per), at: (i) => [i * per, Math.min(len, (i + 1) * per)] };
}

/**
 * Splits a line of text into the rows it wraps to in `width` pixels of `font`, as the editor
 * wraps it: at spaces, a word too long for a row broken where it fills one. [from, to] offsets,
 * from .at(i), and .length of them.
 */
function wrapText(text, font, width) {
  if (!(width < Infinity)) return [[0, text.length]];
  if (text.length > HUGE_LINE) return evenRows(text, font, width);
  if (textWidth(font, text) <= width) return [[0, text.length]];
  const out = [], re = /\S+\s*|\s+/g;
  let start = 0, x = 0, t;
  while ((t = re.exec(text))) {
    const word = t[0].trimEnd(), w = word ? textWidth(font, word) : 0;
    if (x > 0 && x + w > width) { out.push([start, t.index]); start = t.index; x = 0; }
    if (w > width) { // longer than a row: break it by the letter
      let i = t.index, end = t.index + word.length;
      const fits = (j) => textWidth(font, text.slice(i, j)) <= width - x;
      while (i < end) {
        // From where it should be by the average letter, to the last one that fits.
        let j = Math.min(end, Math.max(i + 1, i + Math.floor((width - x) / (w / word.length))));
        while (j > i + 1 && !fits(j)) j--;
        while (j < end && fits(j + 1)) j++;
        if (j < end) { out.push([start, j]); start = j; x = 0; } else x += textWidth(font, text.slice(i, j));
        i = j;
      }
      x += textWidth(font, t[0].slice(word.length));
    } else x += textWidth(font, t[0]);
  }
  out.push([start, text.length]);
  return out;
}

const LINE_SIDE = -2e8; // how CodeMirror marks a line decoration

/**
 * The decoration sets that cover the whole note (from state fields, as Rendered mode's are).
 * A view plugin's cover only what's on screen: going by those, the rows would change while
 * scrolling.
 */
const noteDecos = (state) => state.facet(EditorView.decorations).filter((d) => typeof d !== 'function');

/**
 * What line n shows on screen, going by those decorations:
 *   { under: true }      a line under a block widget that starts on an earlier line (a drawn table);
 *   { block, last }      the first line of such a widget: its estimated height (or -1; 0 for hidden lines), its last line;
 *   { look, styles, parts, extra } otherwise: its line styles (and a key for them), its text as shown
 *     ({ from, to } runs and { at, gap: 1 } for an inline widget), and the height of block widgets
 *     drawn under it (a diagram's preview).
 */
function lineView(state, sets, n) {
  const line = state.doc.line(n), cuts = [];
  let block = null, under = false, extra = 0;
  const styles = []; // the line's own styles: [class, attributes]
  for (const set of sets) {
    set.between(line.from, line.to, (from, to, d) => {
      if (!d.point) return; // marks only colour the text
      const spec = d.spec;
      if (d.startSide === LINE_SIDE) {
        if (from === line.from) styles.push([spec.class || '', spec.attributes || null]);
      } else if (spec.block) {
        if (from < line.from && to >= line.from) under = true;
        else if (from === line.from && to > from) block = { height: spec.widget?.estimatedHeight ?? -1, to };
        else if (from === to) extra += Math.max(0, spec.widget?.estimatedHeight ?? 0);
      } else cuts.push([Math.max(from, line.from), Math.min(to, line.to), !!spec.widget]);
    });
  }
  if (under) return { under: true };
  if (block) return { block: block.height, last: state.doc.lineAt(block.to).number };
  cuts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const parts = [];
  let p = line.from;
  for (const [a, b, widget] of cuts) {
    if (a > p) parts.push({ from: p, to: a });
    if (widget) parts.push({ at: Math.max(a, p), gap: 1 });
    p = Math.max(p, b);
  }
  if (line.to > p || !parts.length) parts.push({ from: p, to: Math.max(p, line.to) });
  return { look: styles.length ? JSON.stringify(styles) : '', styles, parts, extra };
}

/** The text a line shows (an inline widget as one character), with where each part starts in it. */
function shownText(state, parts) {
  let text = '';
  for (const q of parts) { q.v = text.length; text += q.gap ? 'x' : state.sliceDoc(q.from, q.to); }
  return text;
}

/** The pieces of the shown text from a to b, back in document positions: { from, to } or { from, to, gap }. */
function piecesOf(parts, a, b) {
  const out = [];
  for (const q of parts) {
    const len = q.gap ? 1 : q.to - q.from, s = Math.max(a, q.v), e = Math.min(b, q.v + len);
    if (e <= s) continue;
    out.push(q.gap ? { from: q.at, to: q.at, gap: e - s } : { from: q.from + s - q.v, to: q.from + e - q.v });
  }
  return out;
}

/** Lines in a fold join the row the fold starts on: [{ line, last }], overlapping folds merged. */
function foldGroups(state) {
  const doc = state.doc, groups = [];
  foldedRanges(state).between(0, doc.length, (from, to) => {
    const line = doc.lineAt(from).number, last = doc.lineAt(to).number, prev = groups[groups.length - 1];
    if (prev && line <= prev.last) prev.last = Math.max(prev.last, last);
    else groups.push({ line, last });
  });
  return groups;
}

/**
 * Rows per line, kept up to date with the note: an edit marks only the lines it touches to be
 * counted again, and they're counted when the minimap is next drawn. Changes in what Rendered mode
 * hides without an edit (it shows a line's symbols around the caret) are looked for when typing
 * pauses (recheck()): comparing the decorations of a long note on every key took 3 ms a key. `start[n - 1]` is the row line n
 * starts on, `start[lines]` the rows in all, and `unit[n - 1]` the first line of what line n is
 * drawn with (itself, a fold, or a table above it).
 */
class RowMap {
  constructor() { this.counts = null; this.key = ''; this.doc = null; this.start = null; this.folds = null; this.unitLine = 20; this.checked = null; this.pending = null; }

  /** Marks lines from..to (in the new document) to be counted again. */
  mark(doc, from, to) {
    for (let n = doc.lineAt(Math.min(from, doc.length)).number, e = doc.lineAt(Math.min(to, doc.length)).number; n <= e; n++) this.counts[n - 1] = NaN;
    this.start = null;
  }

  /** Follows an update: edits to the text now, changes in the decorations at the next recheck(). */
  update(u) {
    if (!this.counts || u.startState.doc !== this.doc) { this.counts = null; return; }
    const a = u.startState.doc, b = u.state.doc;
    if (u.docChanged) {
      const spans = [];
      u.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
        const s = { a0: a.lineAt(fromA).number, a1: a.lineAt(toA).number, b0: b.lineAt(fromB).number, b1: b.lineAt(toB).number };
        const prev = spans[spans.length - 1];
        if (prev && s.a0 <= prev.a1) { prev.a1 = Math.max(prev.a1, s.a1); prev.b1 = Math.max(prev.b1, s.b1); }
        else spans.push(s);
      });
      for (let i = spans.length - 1; i >= 0; i--) {
        const s = spans[i], fresh = s.b1 - s.b0 + 1;
        if (fresh === s.a1 - s.a0 + 1) this.counts.fill(NaN, s.a0 - 1, s.a1);
        // Not splice(…, ...fresh): WebView2 can't pass an argument per line of a huge paste.
        else this.counts = this.counts.slice(0, s.a0 - 1).concat(new Array(fresh).fill(NaN), this.counts.slice(s.a1));
      }
      this.doc = b;
      this.start = null;
    }
    if (this.checked) this.pending = this.pending ? this.pending.compose(u.changes) : u.changes;
  }

  /**
   * Marks the lines whose decorations changed since they were last checked (or counts them all
   * again if the decorations come from different places now). Returns whether any were.
   */
  recheck(state) {
    if (!this.counts || !this.checked || state.doc !== this.doc) return false;
    const now = noteDecos(state), was = this.checked, changes = this.pending || ChangeSet.empty(state.doc.length);
    this.checked = now;
    this.pending = null;
    if (was.length !== now.length) { this.counts = null; return true; }
    if (was.every((s, i) => s === now[i])) return false;
    let any = false;
    const mark = (from, to) => { any = true; this.mark(state.doc, from, to); };
    RangeSet.compare(was, now, changes, { compareRange: mark, comparePoint: mark }, -1);
    return any;
  }

  /**
   * Counts what needs counting, for this state and look. `measure` is { key, unit, rowsOf(view of
   * a line) }; a new key (another width or theme) counts every line again. Returns this, or null
   * when it isn't done by `until`.
   */
  sync(state, measure, until = Infinity) {
    const doc = state.doc;
    if (!this.counts || measure.key !== this.key || doc !== this.doc) {
      this.counts = new Array(doc.lines).fill(NaN);
      this.key = measure.key;
      this.doc = doc;
      this.start = null;
      this.checked = noteDecos(state);
      this.pending = null;
    }
    this.unitLine = measure.unit;
    this.measure = measure;
    const folds = foldedRanges(state);
    if (this.start && folds === this.folds) return this;
    const sets = noteDecos(state), counts = this.counts;
    for (let n = 1; n <= counts.length; n++) {
      if (!Number.isNaN(counts[n - 1])) continue;
      if (n % 8 === 0 && performance.now() > until) return null;
      const v = lineView(state, sets, n);
      counts[n - 1] = v.under ? 0 : measure.rowsOf(v, n);
    }
    this.folds = folds;
    const total = counts.length, start = (this.start = new Float64Array(total + 1)), unit = (this.unit = new Int32Array(total));
    const groups = foldGroups(state);
    let r = 0, g = 0;
    for (let i = 1; i <= total; ) {
      const f = groups[g];
      if (f && f.line === i) {
        for (let j = i; j <= f.last; j++) { start[j - 1] = r; unit[j - 1] = i; }
        r += 1;
        i = f.last + 1;
        g++;
      } else {
        start[i - 1] = r;
        unit[i - 1] = counts[i - 1] === 0 && i > 1 ? unit[i - 2] : i;
        r += counts[i - 1];
        i++;
      }
    }
    start[total] = r;
    return this;
  }

  get total() { return this.start[this.start.length - 1]; }

  /** The last line that starts on or before row r. */
  lineAtRow(r) {
    const s = this.start;
    let lo = 1, hi = s.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (s[mid - 1] <= r) lo = mid; else hi = mid - 1; }
    return lo;
  }

  /** The lines drawn together with line n: [first, last]. */
  unitOf(n) {
    const first = this.unit[n - 1];
    let last = first;
    while (last < this.unit.length && this.unit[last] === first) last++;
    return [first, last];
  }
}

/** The row (with a fraction) at a height in the editor: the rows of a block share its height evenly. */
function rowAtHeight(view, map, h) {
  const doc = view.state.doc, b = view.lineBlockAtHeight(h);
  const r0 = map.start[doc.lineAt(b.from).number - 1], r1 = map.start[doc.lineAt(b.to).number];
  return r0 + (r1 - r0) * (b.height > 0 ? Math.min(1, Math.max(0, (h - b.top) / b.height)) : 0);
}

/** The height in the editor where row r (with a fraction) is. */
function heightOfRow(view, map, r) {
  const doc = view.state.doc, b = view.lineBlockAt(doc.line(map.lineAtRow(Math.max(0, r))).from);
  const r0 = map.start[doc.lineAt(b.from).number - 1], r1 = map.start[doc.lineAt(b.to).number];
  return b.top + b.height * (r1 > r0 ? Math.min(1, Math.max(0, (r - r0) / (r1 - r0))) : 0);
}

/**
 * Where things are in the minimap, in canvas pixels. The box is the screen's height in rows and
 * starts on the row at the top of the screen. The drawing slides from its top to its bottom as
 * that row goes from the first to the last it can be (`r0max`, at the end of the note).
 */
function geometry(view, map, lineHeight, canvasHeight) {
  const s = view.scrollDOM, { top: pTop, bottom: pBottom } = view.documentPadding, dlh = map.unitLine;
  const pad = (pTop / dlh) * lineHeight, total = map.total, docH = view.contentHeight - pTop - pBottom;
  const slide = Math.max(0, pad + ((pBottom / dlh) + total) * lineHeight - canvasHeight);
  const rowAt = (seen) => (seen < 0 ? seen / dlh : rowAtHeight(view, map, Math.min(seen, docH - 0.01)));
  const offset = view.documentTop - s.getBoundingClientRect().top + s.scrollTop; // the first line, in the scrolled content
  const r0 = rowAt(s.scrollTop - offset), r0max = Math.max(0, rowAt(s.scrollHeight - s.clientHeight - offset));
  const canvasTop = r0max > 0 ? Math.min(1, Math.max(0, r0 / r0max)) * slide : 0;
  return { pad, slide, r0, r0max, canvasTop, top: pad + r0 * lineHeight - canvasTop, height: (s.clientHeight / dlh) * lineHeight, rows: s.clientHeight / dlh };
}

// ---------------------------------------------------------------- drawing

class Painter {
  constructor(view) {
    this.view = view;
    this.fonts = new Map();
    this.look = '';
    this.selColor = null;
    this.sizes = new Map();
  }

  /** Colours and fonts are looked up again when the theme or the editor's look changes. */
  checkLook() {
    const root = document.documentElement;
    const look = this.view.dom.className + '|' + (root.dataset.theme || '') + '|' + (root.getAttribute('style') || '');
    if (look !== this.look) { this.look = look; this.fonts.clear(); this.selColor = null; this.sizes = new Map(); }
  }

  /**
   * A line's height, side padding and character width in the editor, for a line style (`look`
   * from lineView(); '' for a plain line). Measured once on a hidden line, and again when the
   * look changes, so they stay the same whatever is on screen.
   */
  metrics(look = '', styles = []) {
    this.checkLook();
    let m = this.sizes.get(look);
    if (m) return m;
    // In a stand-in for the content element, beside it: the editor reads text put in the real one
    // as typing.
    const box = Object.assign(document.createElement('div'), { className: this.view.contentDOM.className });
    box.style.cssText = 'position: absolute; visibility: hidden; top: 0; left: 0; width: auto; min-height: 0; padding: 0';
    box.setAttribute('aria-hidden', 'true');
    const line = box.appendChild(Object.assign(document.createElement('div'), { className: 'cm-line' }));
    for (const [cls, attrs] of styles) {
      if (cls) line.classList.add(...cls.split(/\s+/).filter(Boolean));
      for (const [k, v] of Object.entries(attrs || {})) {
        if (k === 'class') line.classList.add(...String(v).split(/\s+/).filter(Boolean));
        else if (k === 'style') line.style.cssText += ';' + v;
        else line.setAttribute(k, v);
      }
    }
    line.style.whiteSpace = 'pre';
    const text = line.appendChild(document.createElement('span'));
    text.textContent = 'n'.repeat(100);
    this.view.scrollDOM.appendChild(box);
    const cs = getComputedStyle(line), r = text.getBoundingClientRect();
    const ts = getComputedStyle(text);
    m = {
      font: `${ts.fontStyle} ${ts.fontWeight} ${ts.fontSize} ${ts.fontFamily}`,
      charWidth: r.width / 100 || this.view.defaultCharacterWidth,
      lineHeight: line.getBoundingClientRect().height || parseFloat(cs.lineHeight) || this.view.defaultLineHeight,
      padX: parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)
    };
    box.remove();
    this.sizes.set(look, m);
    return m;
  }

  /** The rows lines first..last are drawn as: [{ dy (in rows), pieces }], those between dy = a and b at least. See RowMap. */
  unitRows(state, map, first, last, a, b) {
    const doc = state.doc, from = doc.line(first).from, to = doc.line(last).to, folds = [];
    foldedRanges(state).between(from, to, (a, b) => { folds.push({ from: a, to: b }); });
    if (folds.length) { // a fold: one row, "…" where the folded text is
      const pieces = [];
      let p = from;
      for (const f of folds) {
        if (f.to <= p) continue;
        if (f.from > p) pieces.push({ from: p, to: f.from });
        pieces.push({ from: f.from, to: f.to, folded: true });
        p = f.to;
      }
      if (to > p) pieces.push({ from: p, to });
      return [{ dy: 0, pieces }];
    }
    const v = lineView(state, noteDecos(state), first);
    // Under a table that was drawn since the rows were counted (they're counted again once typing
    // pauses): its text, as it is.
    if (v.under) return Array.from({ length: last - first + 1 }, (_, i) => { const l = doc.line(first + i); return { dy: i, pieces: [{ from: l.from, to: l.to }] }; });
    if (v.block === 0) return []; // hidden lines at the very top (others go with the line above them)
    if (v.block !== undefined) { // a drawn table: its lines, as many as fit in its rows
      const fit = Math.max(1, Math.min(last - first + 1, Math.floor(map.counts[first - 1])));
      return Array.from({ length: fit }, (_, i) => { const l = doc.line(first + i); return { dy: i, pieces: [{ from: l.from, to: l.to }] }; });
    }
    const m = this.metrics(v.look, v.styles), text = shownText(state, v.parts), step = m.lineHeight / map.unitLine;
    const fallback = [{ from: doc.line(first).from, to: doc.line(first).from }]; // an empty line
    const rows = wrapText(text, m.font, map.measure.widthOf(m)), out = [];
    for (let i = Math.max(0, Math.floor(a / step) - 1); i < rows.length && i * step <= b; i++) {
      const pieces = piecesOf(v.parts, ...rows.at(i));
      out.push({ dy: i * step, pieces: pieces.length ? pieces : fallback });
    }
    return out;
  }

  font(tags) {
    let f = this.fonts.get(tags);
    if (f) return f;
    const token = Object.assign(document.createElement('span'), { className: tags });
    const line = Object.assign(document.createElement('div'), { className: 'cm-line' });
    line.style.display = 'none';
    line.appendChild(token);
    this.view.contentDOM.appendChild(line);
    const style = getComputedStyle(token);
    const lineHeight = parseFloat(style.lineHeight) / Scale.SizeRatio;
    f = { color: style.color, font: `${style.fontStyle} ${style.fontWeight} ${lineHeight}px ${style.fontFamily}`, lineHeight };
    line.remove();
    this.fonts.set(tags, f);
    return f;
  }

  selectionColor() {
    if (this.selColor) return this.selColor;
    const m = Object.assign(document.createElement('span'), { className: 'cm-selectionBackground' });
    this.view.dom.appendChild(m);
    this.selColor = getComputedStyle(m).backgroundColor;
    m.remove();
    return this.selColor;
  }

  /** Draws the rows that fit in the canvas. */
  draw(canvas, displayText, map) {
    const { view } = this, { state } = view;
    this.checkLook();
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const base = this.font('');
    ctx.textBaseline = 'ideographic';
    ctx.font = base.font;
    const charWidth = ctx.measureText('_').width, lineHeight = base.lineHeight;

    // Which rows show: the minimap slides along with the note.
    const { canvasTop, pad } = geometry(view, map, lineHeight, canvas.height), doc = state.doc;
    const pieces = [];
    // Without word wrap a row can be millions of characters long: only its start can be seen (narrow letters: 4 in a column).
    const widest = 4 * Math.ceil(canvas.width / charWidth);
    const clip = (row) => {
      const out = [];
      for (let i = 0, left = widest; i < row.length && left > 0; i++) {
        const p = row[i], len = p.folded || p.gap ? 1 : p.to - p.from;
        out.push(len > left ? { ...p, to: p.from + left } : p);
        left -= len;
      }
      return out;
    };
    for (let n = map.lineAtRow(Math.max(0, (canvasTop - pad) / lineHeight)); n <= doc.lines; ) {
      const [first, last] = map.unitOf(n), top = pad + map.start[first - 1] * lineHeight - canvasTop;
      if (top >= canvas.height) break;
      for (const { dy, pieces: row } of this.unitRows(state, map, first, last, -top / lineHeight - 1, (canvas.height - top) / lineHeight)) {
        const y = top + dy * lineHeight;
        if (y + lineHeight > 0 && y < canvas.height) { const r = clip(row); r.y = y; pieces.push(r); }
      }
      n = last + 1;
    }
    if (!pieces.length) return;

    // Colours from the editor's own syntax tree (what's parsed so far): in one pass, except where a
    // long part that isn't drawn lies between.
    const marks = [], tree = syntaxTree(state);
    const from = pieces[0][0].from, to = pieces[pieces.length - 1].at(-1).to;
    const spans = [];
    for (const row of pieces) {
      const a = row[0].from, b = row.at(-1).to, prev = spans.at(-1);
      if (prev && a - prev[1] < 2000) prev[1] = Math.max(prev[1], b); else spans.push([a, b]);
    }
    for (const span of spans) highlightTree(tree, { style: (tags) => highlightingFor(state, tags) }, (a, b, tags) => marks.push({ from: a, to: b, tags }), ...span);
    let m = 0;
    const sel = state.selection.ranges.filter((r) => !r.empty && r.to > from && r.from < to);

    for (const row of pieces) {
      let x = 0, h = lineHeight;
      const { y } = row;
      const cols = []; // [pos, x] where each piece starts, for the selection
      for (const p of row) {
        cols.push([p, x]);
        if (p.folded) { x += this.text(ctx, '…', '', x, y, charWidth, displayText).w; continue; }
        if (p.gap) { x += p.gap * charWidth; continue; }
        let pos = p.from;
        while (m < marks.length && marks[m].to <= pos) m++;
        for (let k = m; k < marks.length && marks[k].from < p.to; k++) {
          const a = Math.max(marks[k].from, pos), b = Math.min(marks[k].to, p.to);
          if (a > pos) { const r = this.text(ctx, state.sliceDoc(pos, a), '', x, y, charWidth, displayText); x += r.w; h = Math.max(h, r.h); }
          if (b > a) { const r = this.text(ctx, state.sliceDoc(a, b), marks[k].tags, x, y, charWidth, displayText); x += r.w; h = Math.max(h, r.h); }
          pos = Math.max(pos, b);
        }
        if (p.to > pos) { const r = this.text(ctx, state.sliceDoc(pos, p.to), '', x, y, charWidth, displayText); x += r.w; h = Math.max(h, r.h); }
      }
      if (sel.length) this.selection(ctx, row, cols, sel, y, h, charWidth);
    }
  }

  /** Draws one run of text with the look of `tags`; returns its width and line height. */
  text(ctx, s, tags, x, y, charWidth, displayText) {
    const f = this.font(tags);
    ctx.fillStyle = f.color;
    ctx.font = f.font;
    if (displayText === 'blocks') {
      const re = /\S+/g;
      let w;
      ctx.globalAlpha = 0.65;
      while ((w = re.exec(s))) {
        const sx = x + w.index * charWidth;
        if (sx > ctx.canvas.width) break;
        ctx.fillRect(sx, y, Math.min(w[0].length * charWidth, ctx.canvas.width - sx), f.lineHeight - 2 / Scale.SizeRatio);
      }
      ctx.globalAlpha = 1;
    } else ctx.fillText(s, x, y + f.lineHeight);
    return { w: s.length * charWidth, h: f.lineHeight };
  }

  /** The selected part of a row; a selection that goes on past the row fills it to the edge. */
  selection(ctx, row, cols, sel, y, h, charWidth) {
    const start = row[0].from, end = row[row.length - 1].to;
    const xAt = (pos) => {
      for (let i = cols.length - 1; i >= 0; i--) {
        const [p, x] = cols[i];
        if (pos >= p.from) return p.folded ? x + (pos > p.from ? charWidth : 0) : x + (Math.min(pos, p.to) - p.from) * charWidth;
      }
      return 0;
    };
    ctx.fillStyle = this.selectionColor();
    for (const r of sel) {
      if (r.to < start || r.from > end) continue;
      const a = xAt(Math.max(r.from, start)), b = xAt(Math.min(r.to, end));
      if (r.to > end) { ctx.globalAlpha = 0.65; ctx.fillRect(a, y, ctx.canvas.width - a, h); }
      ctx.globalAlpha = 1;
      ctx.fillRect(a, y, b - a, h);
    }
    ctx.globalAlpha = 1;
  }
}

const minimapView = ViewPlugin.fromClass(class {
  constructor(view) {
    this.view = view;
    this.painter = new Painter(view);
    this.map = new RowMap();
    this.frame = 0;
    if (view.state.facet(showMinimap)) this.create();
  }

  create() {
    const { view } = this;
    this.inner = Object.assign(document.createElement('div'), { className: 'cm-minimap-inner' });
    this.canvas = document.createElement('canvas');
    this.dom = view.state.facet(showMinimap).create(view).dom;
    this.dom.classList.add('cm-gutters', 'cm-minimap-gutter');
    this.inner.appendChild(this.canvas);
    this.dom.appendChild(this.inner);
    this.gaveUp = false;
    view.scrollDOM.insertBefore(this.dom, view.contentDOM.nextSibling);
    this.schedule();
  }

  remove() {
    cancelAnimationFrame(this.frame);
    clearTimeout(this.recheckTimer);
    this.frame = 0;
    this.dom?.remove();
    this.dom = this.inner = this.canvas = null;
    this.map = new RowMap();
  }

  update(u) {
    const was = u.startState.facet(showMinimap), now = u.state.facet(showMinimap);
    if (was && !now) { this.remove(); return; }
    if (!was && now) { this.create(); return; }
    if (now) {
      this.map.update(u);
      // what Rendered mode hides changes with the caret too: looked at once typing pauses
      clearTimeout(this.recheckTimer);
      this.recheckTimer = setTimeout(() => { if (this.dom && this.map.recheck(this.view.state)) this.schedule(); }, 300);
    }
    if (now && (u.docChanged || u.selectionSet || u.viewportChanged || u.geometryChanged || u.focusChanged || foldsChanged(u) || u.state.facet(Config) !== u.startState.facet(Config))) this.schedule();
  }

  /** Whether to take as long as it needs: for a file that isn't big, or when it was asked for all the same. */
  get patient() { return this.view.state.doc.length < BIG || !!this.view.state.facet(showMinimap)?.patient; }

  /** It takes too long: nothing more is worked out, and the app takes the minimap away. */
  giveUp() {
    if (this.gaveUp) return;
    this.gaveUp = true;
    const { view } = this, { doc } = view.state;
    setTimeout(() => { if (view.state.doc === doc) window.dispatchEvent(new CustomEvent('fp-minimap-slow', { detail: view })); else this.gaveUp = false; });
  }

  /** Draws in the next frame, once however many changes come before it. */
  schedule() {
    if (!this.frame) this.frame = requestAnimationFrame(() => { this.frame = 0; this.render(); });
  }

  width() {
    const w = this.view.dom.clientWidth;
    return w <= Scale.MaxWidth * WIDTH_RATIO ? Scale.MaxWidth * (w / (Scale.MaxWidth * WIDTH_RATIO)) : Scale.MaxWidth;
  }

  render() {
    const { view, canvas, inner, dom } = this;
    if (!dom || !canvas || !view.dom.isConnected) return;
    const w = this.width(), h = view.dom.getBoundingClientRect().height;
    const { clientWidth, scrollWidth, scrollLeft } = view.scrollDOM;
    canvas.classList.toggle('cm-minimap-box-shadow', clientWidth + scrollLeft < scrollWidth);
    dom.style.width = w + 'px';
    canvas.style.maxWidth = w + 'px';
    inner.style.minHeight = h + 'px';
    canvas.style.height = h + 'px';
    // Setting the size clears the canvas, so only when it changes.
    if (canvas.width !== Math.round(w * Scale.PixelMultiplier)) canvas.width = Math.round(w * Scale.PixelMultiplier);
    if (canvas.height !== Math.round(h * Scale.PixelMultiplier)) canvas.height = Math.round(h * Scale.PixelMultiplier);
    const began = performance.now(), map = this.rows();
    if (!map) return;
    this.painter.draw(canvas, view.state.facet(Config).displayText, map);
    if (!this.patient && performance.now() - began > PATIENCE) { this.giveUp(); return; }
    view.plugin(overlayView)?.place(); // the box, from the same rows
    this.testHooks();
  }

  /** For the tests: the rows in all, a plain line's height, the rows of lines a..b, and the line (fractional) at a height in the minimap, in CSS pixels. */
  testHooks() {
    const { canvas, view } = this;
    if (canvas.fpLineAt) return;
    Object.defineProperty(canvas, 'fpRows', { configurable: true, get: () => this.rows().total });
    Object.defineProperty(canvas, 'fpUnit', { configurable: true, get: () => this.rows().unitLine });
    canvas.fpRowSpan = (a, b) => { const map = this.rows(); return map.start[b] - map.start[a - 1]; };
    canvas.fpLineAt = (y) => {
      const map = this.rows(), lineHeight = this.painter.font('').lineHeight, { canvasTop, pad } = geometry(view, map, lineHeight, canvas.height);
      const r = (y * Scale.PixelMultiplier + canvasTop - pad) / lineHeight, [n, last] = map.unitOf(map.lineAtRow(Math.max(0, r)));
      const r0 = map.start[n - 1], r1 = map.start[last];
      return n + (last + 1 - n) * Math.min(1, Math.max(0, (r - r0) / Math.max(1e-9, r1 - r0)));
    };
  }

  /** The rows, up to date for the current text, folds, decorations, look and width; null if that takes too long. */
  rows() {
    if (this.gaveUp) return null;
    const { view, painter } = this, plain = painter.metrics(''), cs = getComputedStyle(view.contentDOM);
    const width = view.contentDOM.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), wrap = view.lineWrapping;
    const widthOf = (m) => (wrap ? Math.max(4 * m.charWidth, width - m.padX) : Infinity);
    const map = this.map.sync(view.state, {
      key: `${width}|${wrap}|${painter.look}`,
      unit: plain.lineHeight,
      widthOf,
      rowsOf: (v, n) => {
        if (v.block !== undefined) return v.block === 0 ? 0 : Math.max(1, v.block > 0 ? v.block / plain.lineHeight : v.last - n + 1);
        const m = painter.metrics(v.look, v.styles);
        return (wrapText(shownText(view.state, v.parts), m.font, widthOf(m)).length * m.lineHeight + v.extra) / plain.lineHeight;
      }
    }, this.patient ? Infinity : performance.now() + PATIENCE);
    if (!map) this.giveUp();
    return map;
  }

  destroy() { this.remove(); }
}, {
  eventObservers: { scroll() { this.schedule(); } },
  provide: (plugin) => EditorView.scrollMargins.of((view) => {
    const w = view.plugin(plugin)?.dom && view.plugin(plugin).width();
    return w ? { right: w } : null;
  })
});

// ---------------------------------------------------------------- the box showing what's on screen

const overlayView = ViewPlugin.fromClass(class {
  constructor(view) {
    this.view = view;
    this.dragging = false;
    this.down = (e) => this.onDown(e);
    this.up = () => this.onUp();
    this.move = (e) => this.onMove(e);
    if (view.state.facet(Config).enabled) this.create();
  }

  create() {
    this.container = Object.assign(document.createElement('div'), { className: 'cm-minimap-overlay-container' });
    this.dom = Object.assign(document.createElement('div'), { className: 'cm-minimap-overlay' });
    this.container.appendChild(this.dom);
    this.container.addEventListener('mousedown', this.down);
    window.addEventListener('mouseup', this.up);
    window.addEventListener('mousemove', this.move);
    // The minimap's own plugin comes first, so its box is there to go into.
    this.view.dom.querySelector('.cm-minimap-inner')?.appendChild(this.container);
    this.showOrHide();
    requestAnimationFrame(() => this.place());
  }

  remove() {
    if (!this.container) return;
    this.container.removeEventListener('mousedown', this.down);
    window.removeEventListener('mouseup', this.up);
    window.removeEventListener('mousemove', this.move);
    this.container.remove();
    this.container = this.dom = null;
  }

  update(u) {
    const was = u.startState.facet(Config).enabled, now = u.state.facet(Config).enabled;
    if (was && !now) { this.remove(); return; }
    if (!was && now) this.create();
    if (!now) return;
    if (!this.container.isConnected) this.view.dom.querySelector('.cm-minimap-inner')?.appendChild(this.container);
    this.showOrHide();
    // The layout can't be read during an update.
    if (u.geometryChanged || u.docChanged || u.viewportChanged || foldsChanged(u)) requestAnimationFrame(() => this.place());
  }

  /** Puts the box on the rows on screen; see geometry(). */
  place() {
    if (!this.dom) return;
    const mm = this.view.plugin(minimapView), canvas = mm?.canvas;
    if (!canvas || !canvas.height) return;
    const map = mm.rows(), lineHeight = mm.painter.font('').lineHeight;
    if (!map) return;
    const g = geometry(this.view, map, lineHeight, canvas.height), px = Scale.PixelMultiplier;
    this.dom.style.top = g.top / px + 'px';
    this.dom.style.height = Math.max(4, g.height / px) + 'px';
    this.at = { ...g, map, lineHeight };
  }

  /** Scrolls the note so that row r (with a fraction) is at the top of the screen. */
  /**
   * Scrolls row r (with a fraction) to the top of the screen. A click can jump far, to lines that
   * have only guessed heights: there the editor scrolls itself (`far`), drawing and measuring the
   * line before it settles, so the jump lands on the right line. A drag moves a little at a time
   * through lines already measured, and scrolls at once so the box keeps up with the pointer.
   */
  scrollToRow(r, far = false) {
    const v = this.view, s = v.scrollDOM;
    if (r <= 0) { s.scrollTop = 0; return; }
    if (!far) { s.scrollTop += v.documentTop + heightOfRow(v, this.at.map, r) - s.getBoundingClientRect().top; return; }
    // row r's line goes to the top, moved up by how far into that line (or table) the row is
    const b = v.lineBlockAt(v.state.doc.line(this.at.map.lineAtRow(r)).from);
    v.dispatch({ effects: EditorView.scrollIntoView(b.from, { y: 'start', yMargin: b.top - heightOfRow(v, this.at.map, r) }) });
  }

  showOrHide() {
    if (!this.container) return;
    this.container.classList.toggle('cm-minimap-overlay-mouse-over', this.view.state.facet(Config).showOverlay === 'mouse-over');
    const { clientHeight, scrollHeight } = this.view.scrollDOM;
    this.container.classList.toggle('cm-minimap-overlay-off', clientHeight === scrollHeight);
  }

  onDown(e) {
    if (!this.container || e.button === 2) return;
    this.place();
    if (!this.at) return;
    const y = e.clientY - this.container.getBoundingClientRect().top;
    if (e.target === this.dom) {
      this.grab = y - parseFloat(this.dom.style.top);
      this.dragging = true;
      this.container.classList.add('cm-minimap-overlay-active');
      return;
    }
    // A click elsewhere in the minimap brings the row under the pointer to the middle of the screen.
    const { canvasTop, pad, lineHeight, rows } = this.at;
    this.scrollToRow((y * Scale.PixelMultiplier + canvasTop - pad) / lineHeight - rows / 2, true);
  }

  onUp() {
    if (!this.dragging || !this.container) return;
    this.dragging = false;
    this.container.classList.remove('cm-minimap-overlay-active');
  }

  onMove(e) {
    if (!this.dragging || !this.dom || !this.at) return;
    e.preventDefault();
    e.stopPropagation();
    // The box goes where the pointer takes it. Its top is pad + r0 * lineHeight - canvasTop, and
    // the drawing slides by slide / r0max per row (see geometry()): one steady rate, from rows
    // that don't change while scrolling. The row at the box's top goes to the top of the screen.
    this.place();
    const { pad, slide, r0max, lineHeight } = this.at;
    const t = (e.clientY - this.container.getBoundingClientRect().top - this.grab) * Scale.PixelMultiplier;
    const rate = lineHeight - (r0max > 0 ? slide / r0max : 0);
    if (rate > 0) this.scrollToRow(Math.max(0, Math.min(r0max, (t - pad) / rate)));
  }

  destroy() { this.remove(); }
}, {
  eventObservers: { scroll() { requestAnimationFrame(() => this.place()); } }
});

const theme = EditorView.theme({
  '&': { height: '100%', overflowY: 'auto' },
  '& .cm-minimap-gutter': { borderRight: 0, flexShrink: 0, left: 'unset', position: 'sticky', right: 0, top: 0 },
  '& .cm-minimap-inner': { height: '100%', position: 'absolute', right: 0, top: 0, overflowY: 'hidden', '& canvas': { display: 'block' } },
  '& .cm-minimap-box-shadow': { boxShadow: '12px 0px 20px 5px #6c6c6c' },
  '.cm-minimap-overlay-container': {
    position: 'absolute', top: 0, height: '100%', width: '100%',
    '&.cm-minimap-overlay-mouse-over': { opacity: 0, transition: 'visibility 0s linear 300ms, opacity 300ms' },
    '&.cm-minimap-overlay-mouse-over:hover': { opacity: 1, transition: 'visibility 0s linear 0ms, opacity 300ms' },
    '&.cm-minimap-overlay-off': { display: 'none' },
    '& .cm-minimap-overlay': {
      background: 'rgb(121, 121, 121)', opacity: '0.2', position: 'absolute', right: 0, top: 0, width: '100%',
      transition: 'top 0s ease-in 0ms', '&:hover': { opacity: '0.3' }
    },
    '&.cm-minimap-overlay-active': {
      opacity: 1, visibility: 'visible', transition: 'visibility 0s linear 0ms, opacity 300ms',
      '& .cm-minimap-overlay': { opacity: '0.4' }
    }
  }
});

/**
 * Shows the minimap: { create: (view) => ({ dom }), displayText: 'characters' | 'blocks',
 * showOverlay: 'always' | 'mouse-over', patient: true to never give up on a big file }. Null for none.
 */
export const showMinimap = Facet.define({
  combine: (c) => c.find((o) => o != null) ?? null,
  enables: (f) => [Config.compute([f], (s) => s.facet(f)), theme, minimapView, overlayView]
});
