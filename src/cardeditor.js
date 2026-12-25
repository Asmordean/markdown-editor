// The editor inside a canvas text card: the same Typora-style editing as Rendered
// mode (formatting stays, symbols show only on the line you're on).
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { syntaxHighlighting } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { completionStatus, closeCompletion } from '@codemirror/autocomplete';
import { autoClose, autoCloseKeys } from './brackets.js';
import { spellOn, spellcheck } from './spell.js';
import { Prec } from '@codemirror/state';
import { docDir, docPath, livePreview } from './livepreview.js';
import { dirName } from './platform.js';
import { extended } from './extended.js';
import { footnotes } from './footnotes.js';
import { highlight } from './editor.js';
import { wikiExtension } from './wiki.js';
import { tableKeys } from './table.js';

const wrap = (mark) => (view) => {
  const changes = view.state.changeByRange((r) => ({
    changes: [{ from: r.from, insert: mark }, { from: r.to, insert: mark }],
    range: r.empty ? { anchor: r.from + mark.length } : { anchor: r.from + mark.length, head: r.to + mark.length }
  }));
  view.dispatch(changes);
  return true;
};

const cardTheme = EditorView.theme({
  '&': { height: '100%', color: 'var(--tx)', background: 'transparent' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--prose)', lineHeight: '1.5', overflow: 'auto' },
  // !important: these beat Rendered mode's page layout (wide margins, 30vh bottom padding).
  '&.cm-rendered .cm-content': { maxWidth: 'none !important', margin: '0 !important', padding: '10px 14px !important', fontSize: '14px !important', caretColor: 'var(--ac)' },
  '.cm-cursor': { borderLeftColor: 'var(--ac)', borderLeftWidth: '2px' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection': { backgroundColor: 'var(--sel) !important' },
  '.cm-line.cm-lp-h1': { fontSize: '1.6em !important', paddingTop: '0 !important', borderBottom: 'none !important' },
  '.cm-line.cm-lp-h2': { fontSize: '1.3em !important', paddingTop: '.2em !important' }
});

/**
 * A card editor in `parent`, for a card of the canvas at `path`. onDone(text) runs once when editing ends (Esc, or
 * focus leaving the card).
 */
export function cardEditor(parent, text, path, onDone, at = null, hint = null) {
  let done = false;
  const finish = () => { if (done) return; done = true; const t = view.state.doc.toString(); view.destroy(); onDone(t); };
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: text,
      extensions: [
        history(), drawSelection(), autoClose(),
        markdown({ base: markdownLanguage, extensions: [footnotes, extended] }),
        syntaxHighlighting(highlight),
        livePreview(), docDir.of(dirName(path)), docPath.of(path),
        wikiExtension(),
        spellcheck(spellOn(), 'md'),
        // Esc closes an open suggestion list first, otherwise finishes the card.
        Prec.highest(EditorView.domEventHandlers({
          keydown: (e, v) => {
            if (e.key !== 'Escape') return false;
            if (completionStatus(v.state)) closeCompletion(v); else finish();
            e.preventDefault();
            return true;
          }
        })),
        keymap.of([
          { key: 'Mod-Enter', run: () => { finish(); return true; } },
          { key: 'Mod-b', run: wrap('**') }, { key: 'Mod-i', run: wrap('*') }, { key: 'Mod-`', run: wrap('`') },
          ...tableKeys, ...autoCloseKeys, ...defaultKeymap, ...historyKeymap
        ]),
        cardTheme,
        EditorView.domEventHandlers({
          blur: (e) => {
            // Autocomplete and other popups live inside the editor; a click on them isn't leaving.
            setTimeout(() => { if (!done && !view.dom.contains(document.activeElement)) finish(); }, 0);
            return false;
          }
        })
      ]
    })
  });
  view.dom.classList.add('cv-cm');
  view.focus();
  // The caret goes where the card was double-clicked (or at the end).
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  if (hint) {
    const hits = [...text.matchAll(hint.re)];
    const h = hits[hint.nth] || hits[hits.length - 1];
    if (h) { view.dispatch({ selection: { anchor: h.index + Math.min(hint.off, hint.word.length) } }); at = null; }
  }
  if (at) view.requestMeasure({
    read: () => view.posAtCoords(at, false),
    write: (pos) => { if (pos != null) setTimeout(() => { if (!done) view.dispatch({ selection: { anchor: pos } }); }, 0); }
  });
  return { view, finish };
}
