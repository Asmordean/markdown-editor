// Tab and Shift+Tab in a list: Tab puts an item under the one above it, Shift+Tab moves it back
// out. What belongs to the item goes along and numbers are kept in order. Where a step makes no
// sense nothing changes in Rendered mode; in Source mode Tab then indents, as elsewhere.
// Backspace after an empty item's marker takes the marker away.
import { Prec } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { ensureSyntaxTree, language, syntaxTree } from '@codemirror/language';

const isList = (n) => n?.name === 'BulletList' || n?.name === 'OrderedList';
const getTree = (state) => ensureSyntaxTree(state, state.doc.length, 200) || syntaxTree(state);

/** Length of the "> " in front of a line that is `depth` quotes deep. */
const quoteLen = (text, depth) => new RegExp(`^(?: {0,3}> ?){0,${depth}}`).exec(text)[0].length;

/** One list item: where its marker and its text are, in columns; null if it's laid out in a way we leave alone. */
function read(doc, node) {
  const ln = doc.lineAt(node.from), mk = node.firstChild;
  if (mk?.name !== 'ListMark') return null;
  let quotes = 0;
  for (let p = node.parent; p; p = p.parent) if (p.name === 'Blockquote') quotes++;
  const q = quoteLen(ln.text, quotes), lead = ln.text.slice(q, node.from - ln.from);
  if (!/^ *$/.test(lead)) return null; // tabs, or an item that starts on the line of another
  const mark = doc.sliceString(mk.from, mk.to);
  const gap = /^ */.exec(ln.text.slice(mk.to - ln.from))[0].length;
  return {
    node, quotes, mark, from: mk.from, to: mk.to, col: lead.length, ordered: node.parent.name === 'OrderedList',
    gap: gap >= 1 && gap <= 4 ? gap : 1, first: ln.number, last: doc.lineAt(node.to).number
  };
}

/** The nearest node before this one (itself included), past the ">" marks of a quote. */
const solid = (n) => { while (n?.name === 'QuoteMark') n = n.prevSibling; return n; };

/** Collects changes of indentation and markers, by line. */
class Edits {
  constructor(doc) { this.doc = doc; this.lines = new Map(); this.marks = []; }
  shift(first, last, by, quotes) {
    for (let l = first; by && l <= last; l++) {
      const e = this.lines.get(l) || { by: 0, quotes };
      e.by += by;
      this.lines.set(l, e);
    }
  }
  /** Moves an item `by` columns and gives it another marker; the lines below it keep in line with its text. */
  item(it, by, mark = it.mark) {
    this.shift(it.first, it.first, by, it.quotes);
    this.shift(it.first + 1, it.last, by + mark.length - it.mark.length, it.quotes);
    if (mark !== it.mark) this.marks.push({ from: it.from, to: it.to, insert: mark });
  }
  changes() {
    const out = [...this.marks];
    for (const [l, { by, quotes }] of this.lines) {
      const ln = this.doc.line(l);
      if (!by || !ln.text.trim()) continue;
      const at = quoteLen(ln.text, quotes), room = /^ */.exec(ln.text.slice(at))[0].length;
      if (by > 0) out.push({ from: ln.from + at, insert: ' '.repeat(by) });
      else if (room) out.push({ from: ln.from + at, to: ln.from + at + Math.min(-by, room) });
    }
    return out;
  }
}

const itemsOf = (list) => { const out = []; for (let c = list.firstChild; c; c = c.nextSibling) if (c.name === 'ListItem') out.push(c); return out; };
const numberOf = (doc, item) => parseInt(doc.sliceString(item.firstChild.from, item.firstChild.to), 10);

/** The numbered lists in the outermost list around `pos`. */
function numbered(tree, pos) {
  let top = null;
  for (let n = tree.resolveInner(pos, 1); n; n = n.parent) if (isList(n)) top = n;
  const out = [];
  if (top) tree.iterate({ from: top.from, to: top.to, enter: (n) => { if (n.name === 'OrderedList' && n.from >= top.from && n.to <= top.to) out.push(n.node); } });
  return out;
}

/** The list items the selection is in, without those inside another one; null if there's something else in it. */
function selected(state, tree) {
  const { doc } = state, sel = state.selection.main;
  if (state.selection.ranges.length > 1) return null;
  const a = doc.lineAt(sel.from);
  let b = doc.lineAt(sel.to);
  if (!sel.empty && sel.to === b.from && b.number > a.number) b = doc.line(b.number - 1);
  for (let n = tree.resolveInner(sel.head, -1); n; n = n.parent) if (n.name === 'Table' || n.name === 'FencedCode') return null;
  const starts = [];
  tree.iterate({ from: a.from, to: b.to, enter: (n) => { if (n.name === 'ListItem' && n.from >= a.from) starts.push(n.node); } });
  if (!starts.some((n) => doc.lineAt(n.from).number === a.number)) {
    // On a later line of an item: that item.
    let n = tree.resolveInner(a.from + /^\s*/.exec(a.text)[0].length, 1);
    while (n && n.name !== 'ListItem') n = n.parent;
    if (!n) return null;
    starts.unshift(n);
  }
  const out = [];
  for (const n of starts) if (!out.length || n.from >= out[out.length - 1].to) out.push(n);
  return out;
}

/** The transaction for Tab (1) or Shift+Tab (-1): null if this isn't a list, false if nothing can change. */
export function moveItems(state, dir) {
  const { doc } = state, tree = getTree(state), nodes = selected(state, tree);
  if (!nodes) return null;
  const edits = new Edits(doc);
  // Items next to each other in one list move together.
  const groups = [];
  for (const n of nodes) {
    const g = groups[groups.length - 1];
    if (g && g[0].parent.from === n.parent.from && g[0].parent.to === n.parent.to) g.push(n); else groups.push([n]);
  }
  for (const g of groups) {
    const items = g.map((n) => read(doc, n));
    if (items.some((x) => !x)) return null;
    let col, like = null;
    if (dir > 0) {
      const above = solid(g[0].prevSibling);
      if (above?.name !== 'ListItem') continue; // the first item has nothing to go under
      const up = read(doc, above);
      if (!up) return null;
      const end = solid(above.lastChild), list = isList(end) ? itemsOf(end) : [];
      like = list.length ? read(doc, list[0]) : null; // there's already a list there: join it
      if (list.length && !like) return null;
      col = like ? like.col : up.col + up.mark.length + up.gap;
    } else {
      const out = g[0].parent.parent;
      if (out?.name !== 'ListItem') continue; // already at the outside
      like = read(doc, out);
      if (!like) return null;
      col = like.col;
    }
    const markFor = (it) => (!like || (like.ordered === it.ordered && (it.ordered || like.mark === it.mark)) ? it.mark : like.mark);
    // A numbered list that starts here starts at 1, whatever number the item had.
    items.forEach((it, i) => edits.item(it, col - it.col, dir > 0 && !like && it.ordered ? it.mark.replace(/^\d+/, i + 1) : markFor(it)));
    if (dir < 0) {
      // The items after it in its old list are now under it.
      const last = items[items.length - 1], text = col + markFor(last).length + last.gap;
      for (let n = last.node.nextSibling; n; n = n.nextSibling) {
        const it = n.name === 'ListItem' && read(doc, n);
        if (it) edits.item(it, text - it.col);
      }
    }
  }
  const moved = state.changes(edits.changes());
  if (moved.empty) return false;

  // Numbers: in order again, if they were.
  const before = numbered(tree, nodes[0].from);
  const inOrder = before.every((l) => itemsOf(l).every((n, i, all) => !i || numberOf(doc, n) === numberOf(doc, all[i - 1]) + 1));
  let all = moved;
  if (inOrder) {
    const next = state.update({ changes: moved }).state, fix = new Edits(next.doc);
    const firsts = new Set(before.map((l) => next.doc.lineAt(moved.mapPos(itemsOf(l)[0].from, 1)).number));
    for (const l of numbered(getTree(next), moved.mapPos(nodes[0].from, 1))) {
      const list = itemsOf(l);
      const start = firsts.has(next.doc.lineAt(list[0].from).number) ? numberOf(next.doc, list[0]) : 1;
      list.forEach((n, i) => {
        const it = read(next.doc, n);
        if (it) fix.item(it, 0, it.mark.replace(/^\d+/, start + i));
      });
    }
    all = moved.compose(next.changes(fix.changes()));
  }
  return { changes: all, selection: state.selection.map(all, 1), scrollIntoView: true, userEvent: dir > 0 ? 'input.indent' : 'delete.dedent' };
}

const isMarkdown = (state) => state.facet(language)?.name === 'markdown';

const press = (dir, source) => (view) => {
  if (view.state.readOnly || !isMarkdown(view.state)) return false;
  const tr = moveItems(view.state, dir);
  if (tr === null) return false;
  if (tr) view.dispatch(tr);
  return !!tr || !source;
};

/**
 * Backspace in an item with nothing in it yet: the marker goes, and what is typed next starts where it
 * was. (CodeMirror's own leaves spaces as wide as the marker, so a bullet typed there went one level in.)
 */
function removeMarker(view) {
  const { state } = view, { main, ranges } = state.selection;
  if (state.readOnly || ranges.length > 1 || !main.empty || !isMarkdown(state)) return false;
  const ln = state.doc.lineAt(main.head), before = ln.text.slice(0, main.head - ln.from);
  const m = /^([\s>]*)(?:[-*+]|\d{1,9}[.)])[ \t]+$/.exec(before);
  if (!m || ln.text.slice(before.length).trim()) return false;
  for (let n = syntaxTree(state).resolveInner(main.head, -1); n; n = n.parent) if (n.name === 'FencedCode' || n.name === 'CodeBlock') return false;
  view.dispatch({ changes: { from: ln.from + m[1].length, to: ln.to }, scrollIntoView: true, userEvent: 'delete.backward' });
  return true;
}

/** The keys for Rendered mode, or for Source mode. */
export const listKeys = (source = false) => Prec.high(keymap.of([
  { key: 'Tab', run: press(1, source), shift: press(-1, source) },
  { key: 'Backspace', run: removeMarker }
]));
