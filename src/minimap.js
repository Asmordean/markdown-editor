// Minimap scrollbar: a small picture of the whole note beside the editor, drawn on a canvas.
//
// Based on @replit/codemirror-minimap 0.5.2 by Brady Madden (Replit), MIT License:
// https://github.com/replit/codemirror-minimap
// That package worked out every line of the note after every change: it copied the whole note
// into one string, parsed it again with its own parser and coloured all of it, which made typing
// in a long note slow. Here only the rows that fit in the minimap are worked out, when it's drawn,
// from the editor's own syntax tree, and drawing waits for the next frame. Its error markers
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
 * The minimap's rows: one per line, except that the lines inside a fold join the row it starts on.
 * { count, folds: [{ line, last, ranges }] }, worked out from the folds alone.
 */
function layout(state) {
  const doc = state.doc, folds = [];
  foldedRanges(state).between(0, doc.length, (from, to) => {
    const line = doc.lineAt(from).number, last = doc.lineAt(to).number, prev = folds[folds.length - 1];
    if (prev && line <= prev.last) { prev.last = Math.max(prev.last, last); prev.ranges.push({ from, to }); }
    else folds.push({ line, last, ranges: [{ from, to }] });
  });
  return { count: doc.lines - folds.reduce((n, f) => n + f.last - f.line, 0), folds };
}

/** The first line of row `i` (from 0), and the last line in that row. */
function rowLines(rows, i) {
  let line = i + 1;
  for (const f of rows.folds) {
    if (f.line < line) line += f.last - f.line;
    else if (f.line === line) return { line, last: f.last, fold: f };
    else break;
  }
  return { line, last: line, fold: null };
}

/** The pieces of a row: { from, to } of text, and { folded: true } where a fold shows as "…". */
function rowPieces(state, rows, i) {
  const { line, last, fold } = rowLines(rows, i), doc = state.doc;
  let pos = doc.line(line).from;
  const end = doc.line(last).to, out = [];
  for (const r of fold ? fold.ranges : []) {
    if (r.from > pos) out.push({ from: pos, to: r.from });
    if (r.to > pos) { out.push({ from: r.from, to: r.to, folded: true }); pos = r.to; }
  }
  if (end > pos || !out.length) out.push({ from: pos, to: Math.max(pos, end) });
  return out;
}

/** The row (from 0) that line `n` is drawn in. */
function rowOfLine(rows, n) {
  let row = n - 1;
  for (const f of rows.folds) {
    if (f.last < n) row -= f.last - f.line;
    else { if (f.line < n) row -= n - f.line; break; }
  }
  return row;
}

/**
 * The row, with a fraction, at a height in the editor (from the top of the document). A line
 * block can be one wrapped line, a fold, or a widget standing for several lines; the rows of
 * its lines share its height evenly.
 */
function rowAtHeight(view, rows, h) {
  const doc = view.state.doc, b = view.lineBlockAtHeight(h);
  const r0 = rowOfLine(rows, doc.lineAt(b.from).number), r1 = rowOfLine(rows, doc.lineAt(b.to).number) + 1;
  const f = b.height > 0 ? Math.min(1, Math.max(0, (h - b.top) / b.height)) : 0;
  return r0 + f * (r1 - r0);
}

/** The height in the editor (from the top of the document) where row `r` (with a fraction) is. */
function heightOfRow(view, rows, r) {
  const doc = view.state.doc, i = Math.min(rows.count - 1, Math.max(0, Math.floor(r)));
  const b = view.lineBlockAt(doc.line(rowLines(rows, i).line).from);
  const r0 = rowOfLine(rows, doc.lineAt(b.from).number), r1 = rowOfLine(rows, doc.lineAt(b.to).number) + 1;
  return b.top + b.height * Math.min(1, Math.max(0, (r - r0) / (r1 - r0)));
}

/**
 * Where things are in the minimap, all from the rows on screen rather than from the scroll
 * position in pixels: lines differ in height (wrapping, headings, pictures), the rows don't.
 * Canvas pixels: `canvasTop` is how far down the drawing starts, `top` and `bottom` are the rows
 * on screen, `pad` the space drawn above the first row.
 */
function geometry(view, rows, lineHeight, canvasHeight) {
  const { top: pTop, bottom: pBottom } = view.documentPadding;
  const pad = pTop / Scale.SizeRatio, total = pad + pBottom / Scale.SizeRatio + rows.count * lineHeight;
  const seen = view.scrollDOM.getBoundingClientRect().top - view.documentTop;
  const shown = Math.max(0, Math.min(view.contentHeight - pTop - pBottom, seen));
  const end = Math.max(0, Math.min(view.contentHeight - pTop - pBottom, seen + view.scrollDOM.clientHeight));
  const r0 = rowAtHeight(view, rows, shown), r1 = Math.max(r0, end >= view.contentHeight - pTop - pBottom - 1 ? rows.count : rowAtHeight(view, rows, end));
  const spare = rows.count - (r1 - r0), slide = Math.max(0, total - canvasHeight);
  const canvasTop = spare > 0 ? Math.min(1, r0 / spare) * slide : 0;
  return { canvasTop, pad, slide, spare, top: pad + r0 * lineHeight - canvasTop, bottom: pad + r1 * lineHeight - canvasTop, rows: r1 - r0 };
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
    if (look !== this.look) { this.look = look; this.fonts.clear(); this.selColor = null; }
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
  draw(canvas, displayText) {
    const { view } = this, { state } = view;
    this.checkLook();
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const base = this.font('');
    ctx.textBaseline = 'ideographic';
    ctx.font = base.font;
    const charWidth = ctx.measureText('_').width, lineHeight = base.lineHeight;
    const rows = layout(state);

    // Which rows show: the minimap scrolls along with the note.
    const g = geometry(view, rows, lineHeight, canvas.height), { canvasTop } = g, pTop = g.pad;
    // For the tests: the row (from 0, fractional) at a height in the minimap, in CSS pixels.
    canvas.fpRowAt = (y) => (y * Scale.PixelMultiplier + canvasTop - pTop) / lineHeight;
    let y = Math.max(0, pTop - canvasTop);
    const first = Math.round(Math.max(0, canvasTop - pTop) / lineHeight);
    const last = Math.min(rows.count, first + Math.round((canvas.height - y) / lineHeight));
    if (first >= last) return;

    const pieces = [];
    for (let i = first; i < last; i++) pieces.push(rowPieces(state, rows, i));
    // Colours for all of it in one pass over the editor's own syntax tree (what's parsed so far).
    const marks = [], tree = syntaxTree(state);
    const from = pieces[0][0].from, to = pieces[pieces.length - 1].at(-1).to;
    highlightTree(tree, { style: (tags) => highlightingFor(state, tags) }, (a, b, tags) => marks.push({ from: a, to: b, tags }), from, to);
    let m = 0;
    const sel = state.selection.ranges.filter((r) => !r.empty && r.to > from && r.from < to);

    for (const row of pieces) {
      let x = 0, h = lineHeight;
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
      y += lineHeight;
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
  }

  update(u) {
    const was = u.startState.facet(showMinimap), now = u.state.facet(showMinimap);
    if (was && !now) { this.remove(); return; }
    if (!was && now) { this.create(); return; }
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
    this.painter.draw(canvas, view.state.facet(Config).displayText);
    view.plugin(overlayView)?.place(); // the box, from the same rows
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

  /** Puts the box over the rows on screen; see geometry(). */
  place() {
    if (!this.dom) return;
    const mm = this.view.plugin(minimapView), canvas = mm?.canvas;
    if (!canvas || !canvas.height) return;
    const rows = layout(this.view.state), lineHeight = mm.painter.font('').lineHeight;
    const g = geometry(this.view, rows, lineHeight, canvas.height), px = Scale.PixelMultiplier;
    this.dom.style.top = g.top / px + 'px';
    this.dom.style.height = Math.max(4, (g.bottom - g.top) / px) + 'px';
    this.at = { ...g, rows, lineHeight };
  }

  showOrHide() {
    if (!this.container) return;
    this.container.classList.toggle('cm-minimap-overlay-mouse-over', this.view.state.facet(Config).showOverlay === 'mouse-over');
    const { clientHeight, scrollHeight } = this.view.scrollDOM;
    this.container.classList.toggle('cm-minimap-overlay-off', clientHeight === scrollHeight);
  }

  /** Scrolls the note so that row `r` (with a fraction) is at the top of the screen. */
  scrollToRow(r) {
    const { rows } = this.at, v = this.view;
    const h = heightOfRow(v, rows, Math.max(0, Math.min(rows.count, r)));
    v.scrollDOM.scrollTop += v.documentTop + h - v.scrollDOM.getBoundingClientRect().top;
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
    const { canvasTop, pad, lineHeight, top, bottom } = this.at;
    const r = (y * Scale.PixelMultiplier + canvasTop - pad) / lineHeight;
    this.scrollToRow(r - (bottom - top) / lineHeight / 2);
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
    // The box goes where the pointer takes it; the drawing slides along at the same rate as in
    // geometry(), so the row at the box's top is worked out from both.
    const { pad, slide, spare, lineHeight } = this.at, px = Scale.PixelMultiplier;
    const t = (e.clientY - this.container.getBoundingClientRect().top - this.grab) * px;
    const per = lineHeight - (spare > 0 ? slide / spare : 0);
    const r = per > 0.01 ? (t - pad) / per : (t / Math.max(1, this.container.clientHeight * px - (this.at.bottom - this.at.top))) * spare;
    this.scrollToRow(Math.max(0, Math.min(spare, r)));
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
