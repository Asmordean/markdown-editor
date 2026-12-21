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
import { Facet, combineConfig } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { foldEffect, unfoldEffect, foldedRanges, highlightingFor, syntaxTree } from '@codemirror/language';
import { highlightTree } from '@lezer/highlight';

const Scale = {
  PixelMultiplier: 2, // canvas pixels per screen pixel
  SizeRatio: 4, // the note is drawn this many times smaller
  MaxWidth: 120 // widest the minimap gets, in pixels
};
const WIDTH_RATIO = 6;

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
 * at the editor's width, worked out here from its text, and a fold takes one row. Those only
 * change when the text, the folds or the width do, never while scrolling. (Taking the heights
 * from the editor instead meant taking its guesses for lines off screen, which it corrects as
 * they come on screen: rows came and went, and everything below them moved.)
 */

/** Splits a line of text into the rows it wraps to, at spaces where it can: [[from, to]]. */
function wrapLine(text, from, cols) {
  const out = [];
  let i = 0;
  while (text.length - i > cols) {
    let j = text.lastIndexOf(' ', i + cols);
    j = j <= i ? i + cols : j + 1;
    out.push([from + i, from + j]);
    i = j;
  }
  out.push([from + i, from + text.length]);
  return out;
}
const rowsOfText = (text, cols) => (text.length <= cols ? 1 : wrapLine(text, 0, cols).length);

/**
 * The characters across that the editor wraps at (Infinity without wrapping), from the width of
 * the text area and a plain line's character width (`m`, see Painter.metrics): not from the lines
 * on screen, which differ (headings, code) and change while scrolling.
 */
function wrapColumns(view, m) {
  if (!view.lineWrapping) return Infinity;
  const cs = getComputedStyle(view.contentDOM);
  const width = view.contentDOM.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - m.padX;
  return Math.max(10, Math.floor(width / m.charWidth));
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
 * Rows per line, kept up to date with the document: edits work out only the lines they touch.
 * `start[n - 1]` is the row line n starts on (the lines in a fold share the fold's row), and
 * `start[lines]` the number of rows.
 */
class RowMap {
  constructor() { this.counts = null; this.cols = 0; this.unit = 20; this.doc = null; this.start = null; this.folds = null; }

  /** The rows of every line, worked out again (on opening, or when the width changes). */
  rebuild(doc, cols) {
    this.counts = new Array(doc.lines);
    let i = 0;
    for (const text of doc.iterLines()) this.counts[i++] = rowsOfText(text, cols);
    this.cols = cols;
    this.doc = doc;
    this.start = null;
  }

  /** Brings the counts up to date with a change to the document. */
  edit(u) {
    if (!this.counts || u.startState.doc !== this.doc) { this.counts = null; return; }
    const a = u.startState.doc, b = u.state.doc, spans = [];
    u.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
      const s = { a0: a.lineAt(fromA).number, a1: a.lineAt(toA).number, b0: b.lineAt(fromB).number, b1: b.lineAt(toB).number };
      const prev = spans[spans.length - 1];
      if (prev && s.a0 <= prev.a1) { prev.a1 = Math.max(prev.a1, s.a1); prev.b1 = Math.max(prev.b1, s.b1); }
      else spans.push(s);
    });
    for (let i = spans.length - 1; i >= 0; i--) {
      const s = spans[i], next = [];
      for (let n = s.b0; n <= s.b1; n++) next.push(rowsOfText(b.line(n).text, this.cols));
      this.counts.splice(s.a0 - 1, s.a1 - s.a0 + 1, ...next);
    }
    this.doc = b;
    this.start = null;
  }

  /** Up to date for this state and width; `unit` is a plain line's height in the editor. Returns this. */
  sync(state, cols, unit) {
    this.unit = unit;
    // another document (a tab switch swaps the whole state) or another width: all of it again
    if (!this.counts || cols !== this.cols || state.doc !== this.doc) this.rebuild(state.doc, cols);
    const folds = foldedRanges(state);
    if (this.start && folds === this.folds) return this;
    this.folds = folds;
    const n = this.counts.length, start = (this.start = new Float64Array(n + 1)), groups = foldGroups(state);
    let r = 0, g = 0;
    for (let i = 1; i <= n; ) {
      const f = groups[g];
      if (f && f.line === i) {
        for (let j = i; j <= f.last; j++) start[j - 1] = r;
        r += 1;
        i = f.last + 1;
        g++;
      } else {
        start[i - 1] = r;
        r += this.counts[i - 1];
        i++;
      }
    }
    start[n] = r;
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

  /** The first line of the row unit (a line, or a fold) that line n is in. */
  unitStart(n) {
    while (n > 1 && this.start[n - 2] === this.start[n - 1]) n--;
    return n;
  }
}

/**
 * The rows of lines n to last (one line, or the lines of a fold): each a list of pieces,
 * { from, to } of text and { folded: true } where a fold shows as "…".
 */
function unitRows(state, n, last, cols) {
  const doc = state.doc, from = doc.line(n).from, to = doc.line(last).to, folds = [];
  foldedRanges(state).between(from, to, (a, b) => { folds.push({ from: a, to: b }); });
  if (!folds.length) return wrapLine(doc.sliceString(from, to), from, cols).map(([a, b]) => [{ from: a, to: b }]);
  const pieces = [];
  let p = from;
  for (const f of folds) {
    if (f.to <= p) continue;
    if (f.from > p) pieces.push({ from: p, to: f.from });
    pieces.push({ from: f.from, to: f.to, folded: true });
    p = f.to;
  }
  if (to > p) pieces.push({ from: p, to });
  return [pieces];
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
  const s = view.scrollDOM, { top: pTop, bottom: pBottom } = view.documentPadding, dlh = map.unit;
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
  }

  /** Colours and fonts are looked up again when the theme or the editor's look changes. */
  checkLook() {
    const root = document.documentElement;
    const look = this.view.dom.className + '|' + (root.dataset.theme || '') + '|' + (root.getAttribute('style') || '');
    if (look !== this.look) { this.look = look; this.fonts.clear(); this.selColor = null; this.sizes = null; }
  }

  /**
   * A plain line's height, padding and character width in the editor, measured once on a hidden
   * line (and again when the look changes), so they stay the same whatever is on screen.
   */
  metrics() {
    this.checkLook();
    if (this.sizes) return this.sizes;
    // In a stand-in for the content element, beside it: the editor reads text put in the real one
    // as typing.
    const box = Object.assign(document.createElement('div'), { className: this.view.contentDOM.className });
    box.style.cssText = 'position: absolute; visibility: hidden; top: 0; left: 0; width: auto; min-height: 0; padding: 0';
    box.setAttribute('aria-hidden', 'true');
    const line = box.appendChild(Object.assign(document.createElement('div'), { className: 'cm-line' }));
    line.style.whiteSpace = 'pre';
    const text = line.appendChild(document.createElement('span'));
    text.textContent = 'n'.repeat(100);
    this.view.scrollDOM.appendChild(box);
    const cs = getComputedStyle(line), r = text.getBoundingClientRect();
    this.sizes = {
      charWidth: r.width / 100 || this.view.defaultCharacterWidth,
      lineHeight: parseFloat(cs.lineHeight) || r.height || this.view.defaultLineHeight,
      padX: parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)
    };
    box.remove();
    return this.sizes;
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
    // For the tests: the rows in all, and the line (fractional) at a height in the minimap, in CSS pixels.
    canvas.fpRows = map.total;
    canvas.fpLineAt = (y) => {
      const r = (y * Scale.PixelMultiplier + canvasTop - pad) / lineHeight, n = map.unitStart(map.lineAtRow(Math.max(0, r)));
      let last = n;
      while (last < doc.lines && map.start[last] === map.start[n - 1]) last++;
      const r0 = map.start[n - 1], r1 = map.start[last];
      return n + (last + 1 - n) * Math.min(1, Math.max(0, (r - r0) / Math.max(1e-9, r1 - r0)));
    };
    const pieces = [];
    for (let n = map.unitStart(map.lineAtRow(Math.max(0, (canvasTop - pad) / lineHeight))); n <= doc.lines; ) {
      let last = n;
      while (last < doc.lines && map.start[last] === map.start[n - 1]) last++; // the rest of a fold
      const top = pad + map.start[n - 1] * lineHeight - canvasTop;
      if (top >= canvas.height) break;
      unitRows(state, n, last, map.cols).forEach((row, i) => {
        const y = top + i * lineHeight;
        if (y + lineHeight > 0 && y < canvas.height) { row.y = y; pieces.push(row); }
      });
      n = last + 1;
    }
    if (!pieces.length) return;

    // Colours for all of it in one pass over the editor's own syntax tree (what's parsed so far).
    const marks = [], tree = syntaxTree(state);
    const from = pieces[0][0].from, to = pieces[pieces.length - 1].at(-1).to;
    highlightTree(tree, { style: (tags) => highlightingFor(state, tags) }, (a, b, tags) => marks.push({ from: a, to: b, tags }), from, to);
    let m = 0;
    const sel = state.selection.ranges.filter((r) => !r.empty && r.to > from && r.from < to);

    for (const row of pieces) {
      let x = 0, h = lineHeight;
      const { y } = row;
      const cols = []; // [pos, x] where each piece starts, for the selection
      for (const p of row) {
        cols.push([p, x]);
        if (p.folded) { x += this.text(ctx, '…', '', x, y, charWidth, displayText).w; continue; }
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
    view.scrollDOM.insertBefore(this.dom, view.contentDOM.nextSibling);
    this.schedule();
  }

  remove() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.dom?.remove();
    this.dom = this.inner = this.canvas = null;
    this.map = new RowMap();
  }

  update(u) {
    const was = u.startState.facet(showMinimap), now = u.state.facet(showMinimap);
    if (was && !now) { this.remove(); return; }
    if (!was && now) { this.create(); return; }
    if (now && u.docChanged) this.map.edit(u);
    if (now && (u.docChanged || u.selectionSet || u.viewportChanged || u.geometryChanged || u.focusChanged || foldsChanged(u) || u.state.facet(Config) !== u.startState.facet(Config))) this.schedule();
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
    this.painter.draw(canvas, view.state.facet(Config).displayText, this.rows());
    view.plugin(overlayView)?.place(); // the box, from the same rows
  }

  /** The rows, up to date for the current text, folds and width. */
  rows() {
    const m = this.painter.metrics();
    return this.map.sync(this.view.state, wrapColumns(this.view, m), m.lineHeight);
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
    const g = geometry(this.view, map, lineHeight, canvas.height), px = Scale.PixelMultiplier;
    this.dom.style.top = g.top / px + 'px';
    this.dom.style.height = Math.max(4, g.height / px) + 'px';
    this.at = { ...g, map, lineHeight };
  }

  /** Scrolls the note so that row r (with a fraction) is at the top of the screen. */
  scrollToRow(r) {
    const v = this.view, s = v.scrollDOM;
    if (r <= 0) { s.scrollTop = 0; return; }
    s.scrollTop += v.documentTop + heightOfRow(v, this.at.map, r) - s.getBoundingClientRect().top;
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
    this.scrollToRow((y * Scale.PixelMultiplier + canvasTop - pad) / lineHeight - rows / 2);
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
 * showOverlay: 'always' | 'mouse-over' }. Null for none.
 */
export const showMinimap = Facet.define({
  combine: (c) => c.find((o) => o != null) ?? null,
  enables: (f) => [Config.compute([f], (s) => s.facet(f)), theme, minimapView, overlayView]
});
