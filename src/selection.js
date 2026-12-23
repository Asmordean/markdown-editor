// The selection, drawn row by row where the text is (#42).
//
// CodeMirror's own drawing fills a selection that spans rows out to the editor's left and right
// edges, which it takes from the note's first line. In Rendered mode, code blocks, quotes and
// list items are indented differently from that line, so the selection ran past the text into the
// margins. Here each row is covered from its first selected character to its last, like the
// browser's own selection or VS Code's, and a selection that goes on to the next line adds a
// small block at the line's end. A block widget (a table, a diagram) inside the selection is
// covered whole.
import { BlockType, Direction, EditorView, RectangleMarker, layer } from '@codemirror/view';
import { blockFills } from './column.js';

/** Where the layer's markers are measured from, as CodeMirror's own layers do it. */
function base(view) {
  const r = view.scrollDOM.getBoundingClientRect();
  const left = view.textDirection === Direction.LTR ? r.left : r.right - view.scrollDOM.clientWidth * view.scaleX;
  return { left: left - view.scrollDOM.scrollLeft * view.scaleX, top: r.top - view.scrollDOM.scrollTop * view.scaleY };
}

/** A position inside the line's element: the selection must not take in the line element itself. */
function inLine(view, pos, side, line) {
  const { node, offset } = view.domAtPos(pos, side);
  if (line.contains(node) && node !== line) return [node, offset];
  return side < 0 ? [line, line.childNodes.length] : [line, 0];
}

/**
 * The boxes the selected part of a line covers: each piece of text's own boxes (one per row it
 * wraps over), and a widget (a picture, the code block header) as a whole. An element's own box
 * isn't used: an inline element that wraps can give one box over two rows.
 */
function boxesOf(view, from, to, line) {
  const range = document.createRange();
  range.setStart(...inLine(view, from, 1, line));
  range.setEnd(...inLine(view, to, -1, line));
  const boxes = [], part = document.createRange(), root = range.commonAncestorContainer;
  const text = (n) => {
    part.setStart(n, n === range.startContainer ? range.startOffset : 0);
    part.setEnd(n, n === range.endContainer ? range.endOffset : n.length);
    boxes.push(...part.getClientRects());
  };
  if (root.nodeType === 3) { text(root); return boxes; }
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      if (!range.intersectsNode(n)) return NodeFilter.FILTER_REJECT;
      if (n.nodeType === 3) return NodeFilter.FILTER_ACCEPT;
      // A widget counts as its box, without what's inside it.
      if (n.contentEditable === 'false') { boxes.push(...n.getClientRects()); return NodeFilter.FILTER_REJECT; }
      return NodeFilter.FILTER_SKIP;
    }
  });
  for (let n = walk.nextNode(); n; n = walk.nextNode()) text(n);
  return boxes;
}

/** The selected text of one line, as rows: [{ left, right, top, bottom }] in screen pixels. */
function rowsOf(view, from, to, line) {
  const rows = [];
  for (const r of boxesOf(view, from, to, line).sort((a, b) => a.top - b.top || a.left - b.left)) {
    if (r.width < 0.5 && r.height < 0.5) continue;
    const middle = (r.top + r.bottom) / 2;
    const row = rows.find((w) => middle > w.top && middle < w.bottom);
    if (row) Object.assign(row, { left: Math.min(row.left, r.left), right: Math.max(row.right, r.right), top: Math.min(row.top, r.top), bottom: Math.max(row.bottom, r.bottom) });
    else rows.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
  }
  return rows;
}

/** The box of the block widget shown at pos: the element directly in the content. */
function widgetBox(view, pos) {
  let { node, offset } = view.domAtPos(pos, 1);
  if (node === view.contentDOM) node = node.childNodes[offset];
  while (node && node.parentNode !== view.contentDOM) node = node.parentNode;
  if (!node || node.nodeType !== 1 || node.classList.contains('cm-line')) return null;
  // A widget that fills the line (as a table's does) is covered as far as its contents go.
  const inner = node.firstElementChild, r = node.getBoundingClientRect(), i = inner?.getBoundingClientRect();
  return i && i.width > 0 && i.height > 0 && i.width < r.width ? i : r;
}

function markers(view) {
  const out = [], b = base(view), doc = view.state.doc;
  const newline = Math.max(4, view.defaultCharacterWidth * 0.6);
  const add = (left, top, right, bottom) => {
    if (right - left > 0.5 && bottom - top > 0.5) out.push(new RectangleMarker('cm-selectionBackground', left - b.left, top - b.top, right - left, bottom - top));
  };
  for (const sel of view.state.selection.ranges) {
    if (sel.empty) continue;
    for (const vis of view.visibleRanges) {
      const from = Math.max(sel.from, vis.from), to = Math.min(sel.to, vis.to);
      if (from > to || (from === to && sel.from !== from)) continue;
      for (let pos = from; pos <= to;) {
        const block = view.lineBlockAt(pos);
        if (block.type !== BlockType.Text) {
          // A table, a diagram or a picture shown in place of its lines.
          if (sel.from <= block.from && sel.to >= block.to) {
            const box = widgetBox(view, block.from);
            if (box) add(box.left, box.top, box.right, box.bottom);
          }
          pos = block.to + 1;
          continue;
        }
        const ln = doc.lineAt(pos);
        // A block selection fills its whole rectangle itself (column.js).
        if (blockFills(view, ln.number, block)) { pos = ln.to + 1; continue; }
        const a = Math.max(from, ln.from), e = Math.min(to, ln.to);
        const el = view.domAtPos(ln.from).node;
        const line = (el.nodeType === 1 ? el : el.parentElement)?.closest('.cm-line');
        if (line && view.contentDOM.contains(line)) {
          const rows = a < e ? rowsOf(view, a, e, line) : [];
          // Rows of one line meet, so the selection has no stripes where the text is shorter.
          for (let i = 0; i + 1 < rows.length; i++) rows[i].bottom = rows[i + 1].top = Math.max(rows[i].bottom, rows[i + 1].top);
          // A selection going on past the line's end: a block for the line break, as wide as a narrow
          // character, after the last row (or on an empty line, where the caret would be).
          if (sel.to > ln.to) {
            const end = rows.at(-1);
            if (end && e === ln.to) end.right += newline;
            else if (!end) {
              const c = view.coordsAtPos(ln.to, -1) || view.coordsAtPos(ln.to, 1);
              if (c) rows.push({ left: c.left, right: c.left + newline, top: c.top, bottom: c.bottom });
            }
          }
          for (const r of rows) add(r.left, r.top, r.right, r.bottom);
        }
        pos = ln.to + 1;
      }
    }
  }
  return out;
}

const selectionRows = layer({
  above: false,
  markers,
  update: (u) => u.docChanged || u.selectionSet || u.viewportChanged || u.geometryChanged,
  class: 'cm-selectionRows'
});

/**
 * Use with drawSelection(), which still draws the carets and hides the browser's selection: its
 * own selection layer is hidden, this one draws instead.
 */
export const rowSelection = [
  selectionRows,
  EditorView.theme({ '.cm-selectionLayer': { display: 'none' } })
];
