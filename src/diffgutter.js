// GitHub-style gutters for the unified diff (recovery view): the saved file's line
// numbers beside the editor's own, and a − / + column. Removed lines are faded and
// added lines bold (styles.css), so the diff reads without relying on red and green.
import { gutter, GutterMarker } from '@codemirror/view';
import { Prec } from '@codemirror/state';
import { getChunks, getOriginalDoc } from '@codemirror/merge';

class Text extends GutterMarker {
  constructor(text, cls = '') { super(); this.text = text; this.cls = cls; }
  eq(o) { return o.text === this.text && o.cls === this.cls; }
  toDOM() {
    const el = document.createElement('div');
    el.textContent = this.text;
    if (this.cls) el.className = this.cls;
    return el;
  }
}

/** One row per removed line, stacked to sit beside the removed-lines block. */
class Stack extends GutterMarker {
  constructor(rows) { super(); this.rows = rows; }
  eq(o) { return o.rows.join('\n') === this.rows.join('\n'); }
  toDOM() {
    const el = document.createElement('div');
    el.className = 'cm-diffStack';
    for (const r of this.rows) el.appendChild(document.createElement('div')).textContent = r;
    return el;
  }
}

const chunksOf = (state) => getChunks(state)?.chunks || [];

/** The chunk whose new-side range holds pos, or the last one before it. */
function locate(chunks, pos) {
  let lo = 0, hi = chunks.length - 1, before = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, c = chunks[mid];
    if (c.fromB > pos) hi = mid - 1;
    else { before = c; lo = mid + 1; }
  }
  return before;
}

const inChunk = (c, line) => c && c.fromB < c.toB && line.from >= c.fromB && line.from < c.endB;

function deletedRows(state, from) {
  const c = chunksOf(state).find((ch) => ch.fromB === from && ch.fromA < ch.toA);
  if (!c) return null;
  const orig = getOriginalDoc(state);
  // Same row count the removed-lines block draws: one per line break, plus one.
  const n = orig.sliceString(c.fromA, c.endA).split('\n').length;
  const a = orig.lineAt(c.fromA).number;
  return Array.from({ length: Math.min(n, 2000) }, (_, i) => a + i);
}

const changed = (u) => u.docChanged || u.transactions.some((t) => t.effects.length) || u.viewportChanged;

const oldNumbers = gutter({
  class: 'cm-diffOld',
  lineMarker(view, line) {
    const { state } = view;
    const c = locate(chunksOf(state), line.from);
    if (inChunk(c, line)) return null;
    const n = state.doc.lineAt(line.from).number; // line is a block, not a Line
    if (!c) return new Text(String(n));
    // Lines after a change line up again: count from where the change ended on each side.
    const orig = getOriginalDoc(state);
    const aStart = orig.lineAt(c.fromA).number + (c.fromA < c.toA ? orig.sliceString(c.fromA, c.endA).split('\n').length : 0);
    const bStart = state.doc.lineAt(c.fromB).number + (c.fromB < c.toB ? state.doc.lineAt(Math.max(c.fromB, c.endB - 1)).number - state.doc.lineAt(c.fromB).number + 1 : 0);
    return new Text(String(n - bStart + aStart));
  },
  lineMarkerChange: changed,
  widgetMarker(view, widget, block) {
    const rows = deletedRows(view.state, block.from);
    return rows ? new Stack(rows.map(String)) : null;
  },
  initialSpacer: () => new Text('9999')
});

const signs = gutter({
  class: 'cm-diffSign',
  lineMarker(view, line) {
    return inChunk(locate(chunksOf(view.state), line.from), line) ? new Text('+', 'add') : null;
  },
  lineMarkerChange: changed,
  widgetMarker(view, widget, block) {
    const rows = deletedRows(view.state, block.from);
    return rows ? new Stack(rows.map(() => '−')) : null;
  },
  initialSpacer: () => new Text('+')
});

export const diffGutters = [Prec.highest(oldNumbers), Prec.lowest(signs)];
