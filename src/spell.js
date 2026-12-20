// Spell check for prose only. Turns on the webview's own checker for Markdown
// and plain text, and marks code (inline, fenced, indented), URLs and HTML as
// "don't check" so they aren't underlined.
import { EditorView, ViewPlugin, Decoration } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { RangeSetBuilder } from '@codemirror/state';

const noSpell = Decoration.mark({ attributes: { spellcheck: 'false' } });
const noSpellLine = Decoration.line({ attributes: { spellcheck: 'false' } });
const CODE = new Set(['InlineCode', 'URL', 'Autolink', 'HTMLTag', 'HTMLBlock', 'CodeText', 'LinkLabel']);

const markCode = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = this.build(view); }
  update(u) { if (u.docChanged || u.viewportChanged || syntaxTree(u.state) !== syntaxTree(u.startState)) this.decorations = this.build(u.view); }
  build(view) {
    const ranges = [];
    const doc = view.state.doc;
    for (const { from, to } of view.visibleRanges) {
      syntaxTree(view.state).iterate({
        from, to,
        enter(n) {
          if (n.name === 'FencedCode' || n.name === 'CodeBlock' || n.name === 'FrontMatter') {
            for (let l = doc.lineAt(n.from).number; l <= doc.lineAt(n.to).number; l++) ranges.push([doc.line(l).from, doc.line(l).from, noSpellLine]);
            return false;
          }
          if (CODE.has(n.name)) { if (n.to > n.from) ranges.push([n.from, n.to, noSpell]); return false; }
        }
      });
    }
    ranges.sort((a, b) => a[0] - b[0] || (a[2] === noSpellLine ? -1 : 1));
    const b = new RangeSetBuilder();
    let lastLine = -1;
    for (const [f, t, d] of ranges) {
      if (d === noSpellLine) { if (f === lastLine) continue; lastLine = f; }
      b.add(f, t, d);
    }
    return b.finish();
  }
}, { decorations: (v) => v.decorations });

/** Extension for a tab: on for Markdown (minus code) and plain text, off for code files. */
export function spellcheck(enabled, lang) {
  if (!enabled || !(lang === 'md' || lang === 'txt')) return EditorView.contentAttributes.of({ spellcheck: 'false' });
  return [EditorView.contentAttributes.of({ spellcheck: 'true', autocorrect: 'off', autocapitalize: 'off' }), lang === 'md' ? markCode : []];
}
