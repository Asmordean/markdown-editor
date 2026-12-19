// Writing modes. Focus: everything but the paragraph you're in is faded.
// Typewriter: the line you're typing on stays in the middle of the window.
import { ViewPlugin, Decoration, EditorView } from '@codemirror/view';
import { RangeSetBuilder } from '@codemirror/state';

const dim = Decoration.line({ class: 'cm-dim' });

/** The block (lines between blank lines) holding each selection head. */
function blocks(state) {
  const doc = state.doc, out = [];
  for (const r of state.selection.ranges) {
    let a = doc.lineAt(r.from).number, b = doc.lineAt(r.to).number;
    while (a > 1 && doc.line(a - 1).text.trim()) a--;
    while (b < doc.lines && doc.line(b).text.trim()) b++;
    out.push([a, b]);
  }
  return out;
}

const focusPlugin = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = this.build(view); }
  update(u) { if (u.docChanged || u.selectionSet || u.viewportChanged) this.decorations = this.build(u.view); }
  build(view) {
    const keep = blocks(view.state);
    const b = new RangeSetBuilder();
    for (const { from, to } of view.visibleRanges) {
      for (let pos = from; pos <= to;) {
        const ln = view.state.doc.lineAt(pos);
        if (!keep.some(([a, z]) => ln.number >= a && ln.number <= z)) b.add(ln.from, ln.from, dim);
        pos = ln.to + 1;
      }
    }
    return b.finish();
  }
}, { decorations: (v) => v.decorations });

const focusTheme = EditorView.theme({
  '.cm-line.cm-dim': { opacity: '.32', transition: 'opacity .15s' },
  '.cm-line.cm-dim .cm-lp-block, .cm-line.cm-dim img': { opacity: '.6' }
});

const typewriterPlugin = ViewPlugin.fromClass(class {
  update(u) {
    if (!(u.selectionSet || u.docChanged) || !u.view.hasFocus) return;
    if (u.transactions.some((t) => t.isUserEvent('select.pointer'))) return; // don't jump on a click
    const head = u.state.selection.main.head;
    requestAnimationFrame(() => u.view.dispatch({ effects: EditorView.scrollIntoView(head, { y: 'center' }) }));
  }
});
const typewriterTheme = EditorView.theme({ '.cm-content': { paddingBottom: '50vh !important', paddingTop: '30vh !important' } });

export function writingModes({ focus = false, typewriter = false } = {}) {
  return [focus ? [focusPlugin, focusTheme] : [], typewriter ? [typewriterPlugin, typewriterTheme] : []];
}
