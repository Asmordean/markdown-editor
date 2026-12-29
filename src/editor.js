// CodeMirror setup: one EditorView, one EditorState per tab.
import { Annotation, EditorState, Compartment } from '@codemirror/state';
import {
  EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter,
  drawSelection, dropCursor, rectangularSelection, crosshairCursor, highlightSpecialChars,
  highlightWhitespace
} from '@codemirror/view';
import { defaultKeymap, history, historyField, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
  HighlightStyle, syntaxHighlighting, indentOnInput, bracketMatching, foldGutter, foldKeymap
} from '@codemirror/language';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { autoClose, autoCloseKeys } from './brackets.js';
import { tags as t } from '@lezer/highlight';
import { highlighted } from './extended.js';
import { livePreview } from './livepreview.js';
import { formatBar } from './formatbar.js';
import { writingModes } from './focus.js';
import { colourCodes } from './colourcodes.js';
import { listKeys } from './lists.js';
import { spellcheck } from './spell.js';
import { mistakes } from './mistake.js';
import { columnKeys, overwriteKeys, blockHasWidth, blockSelectionSupport, isBlockMode } from './column.js';
import { showMinimap } from './minimap.js';
import { rowSelection } from './selection.js';
import { searching } from './search.js';
import { hiddenLines } from './hidelines.js';

export const languageConf = new Compartment();
export const wrapConf = new Compartment();
export const whitespaceConf = new Compartment();
export const modeConf = new Compartment();
export const spellConf = new Compartment();
export const diffConf = new Compartment();
export const readOnlyConf = new Compartment();
/** Marks a change that may be made to a read-only document: its file changed on disk, say. */
export const allowEdit = Annotation.define();
/** Read-only: not for typing, and not for commands, menus or widgets that change the text either. */
export const readOnlyExt = (on) => (on ? [EditorState.readOnly.of(true), EditorState.changeFilter.of((tr) => !!tr.annotation(allowEdit))] : []);
export const minimapConf = new Compartment();
export const writingConf = new Compartment();

/** Kate-style minimap scrollbar: a small picture of the whole file you can click or drag. */
export function minimap(on, patient = false) {
  if (!on) return [];
  return showMinimap.compute(['doc'], () => ({
    create: () => { const dom = document.createElement('div'); dom.className = 'fn-minimap'; return { dom }; },
    displayText: 'characters',
    showOverlay: 'always',
    patient
  }));
}

// While any text is selected, the current-line tint is switched off so every selected
// line looks the same (the tint stacked on the selection made one line darker).
const selectionClass = EditorView.editorAttributes.of((view) =>
  view.state.selection.ranges.some((r) => !r.empty) || blockHasWidth(view.state) ? { class: 'cm-hasSelection' } : null);

export const chrome = EditorView.theme({
  '&': { height: '100%', color: 'var(--tx)', backgroundColor: 'var(--bg)', fontSize: 'var(--ed-size)' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: 'var(--ed-lh, 1.6)' },
  '.cm-content': { caretColor: 'var(--ac)', padding: '10px 0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--ac)', borderLeftWidth: '2px' },
  '&.cm-focused': { outline: 'none' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: 'var(--sel) !important' },
  '.cm-activeLine': { backgroundColor: 'var(--cur)' },
  '&.cm-hasSelection .cm-activeLine, &.cm-hasSelection .cm-activeLineGutter': { backgroundColor: 'transparent' },
  '.cm-gutters': { backgroundColor: 'var(--bg)', color: 'var(--mu)', border: 'none' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 14px 0 18px', opacity: '.8' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--cur)', color: 'var(--tx)' },
  '.cm-foldGutter .cm-gutterElement': { color: 'var(--mu)' },
  '.cm-matchingBracket': { backgroundColor: 'var(--sel)', outline: '1px solid var(--bd)' },
  '.cm-selectionMatch': { backgroundColor: 'color-mix(in srgb, var(--ac) 18%, transparent)' },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in srgb, var(--n) 30%, transparent)' },
  '.cm-searchMatch-selected': { backgroundColor: 'color-mix(in srgb, var(--n) 55%, transparent)' },
  // CodeMirror puts them at 300, over the app's menus and dialogs.
  '.cm-panels': { backgroundColor: 'var(--pn)', color: 'var(--tx)', fontFamily: 'var(--ui)', zIndex: '4' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--bd)' },
  '.cm-panel.cm-search input, .cm-panel.cm-search button': { fontSize: '12.5px' },
  '.cm-search-note': { fontSize: '12px', fontWeight: '600' },
  '.cm-textfield': { background: 'var(--bg)', color: 'var(--tx)', border: '1px solid var(--bd)', borderRadius: '5px', padding: '3px 6px' },
  '.cm-button': { backgroundImage: 'none', background: 'var(--ch)', color: 'var(--tx)', border: '1px solid var(--bd)', borderRadius: '5px' },
  '.cm-tooltip': { background: 'var(--pn)', border: '1px solid var(--bd)', color: 'var(--tx)' },
  '.cm-highlightSpace': { backgroundImage: 'radial-gradient(circle at 50% 55%, var(--mu) 12%, transparent 6%)', opacity: '.6' },
  '.cm-highlightTab': { opacity: '.6' },
  '.cm-foldPlaceholder': { background: 'var(--ch)', border: '1px solid var(--bd)', color: 'var(--mu)' }
});

export const highlight = HighlightStyle.define([
  { tag: [t.heading1, t.heading2, t.heading3, t.heading4, t.heading5, t.heading6, t.heading], color: 'var(--h)', fontWeight: '700' },
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword, t.modifier], color: 'var(--k)' },
  { tag: [t.string, t.special(t.string), t.regexp, t.character], color: 'var(--s)' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: 'var(--c)', fontStyle: 'italic' },
  // Rendered mode sets these for text in a coloured box.
  { tag: t.quote, color: 'var(--quote-text, var(--c))', fontStyle: 'var(--quote-style, italic)' },
  { tag: [t.number, t.bool, t.null, t.atom, t.literal], color: 'var(--n)' },
  { tag: [t.variableName, t.special(t.variableName), t.self], color: 'var(--v)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName))], color: 'var(--f)' },
  { tag: [t.typeName, t.className, t.namespace, t.tagName], color: 'var(--n)' },
  { tag: [t.propertyName, t.attributeName], color: 'var(--f)' },
  { tag: [t.processingInstruction, t.meta, t.punctuation, t.separator, t.contentSeparator], color: 'var(--mu)' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: highlighted, background: 'var(--hl-source, color-mix(in srgb, #f5c518 30%, transparent))' },
  { tag: [t.link, t.url], color: 'var(--ac)', textDecoration: 'underline' },
  { tag: t.monospace, color: 'var(--s)' },
  { tag: t.invalid, color: 'var(--v)' }
]);

// A small drag image when dragging selected text (WebKitGTK otherwise shows a
// large, scaled-up copy). The ghost is half the editor's text size.
// Drag ghost. The platform's drag image is scaled by the webview (WebKitGTK on HiDPI
// screens draws it at 2x or more), so we hand it a transparent 1x1 image and draw our
// own small preview that follows the pointer instead.
const blankImg = new Image();
blankImg.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
let ghostEl = null;
function moveGhost(e) {
  if (!ghostEl || (!e.clientX && !e.clientY)) return;
  ghostEl.style.transform = `translate(${e.clientX + 12}px, ${e.clientY + 14}px)`;
}
function endGhost() {
  if (ghostEl) ghostEl.remove();
  ghostEl = null;
  document.removeEventListener('dragover', moveGhost, true);
  document.removeEventListener('drag', moveGhost, true);
  document.removeEventListener('drop', endGhost, true);
  document.removeEventListener('dragend', endGhost, true);
}
const dragGhost = EditorView.domEventHandlers({
  dragstart(e, view) {
    if (!e.dataTransfer) return false;
    endGhost();
    const parts = view.state.selection.ranges.filter((r) => !r.empty).map((r) => view.state.sliceDoc(r.from, r.to));
    let text = parts.join('\n');
    if (!text) return false;
    const lines = text.split('\n');
    if (lines.length > 8) text = lines.slice(0, 8).join('\n') + '\n…';
    if (text.length > 600) text = text.slice(0, 600) + '…';
    const g = document.createElement('pre');
    g.className = 'drag-ghost';
    g.textContent = text;
    const size = parseFloat(getComputedStyle(view.contentDOM).fontSize) || 14;
    g.style.fontSize = Math.max(6, size / 2).toFixed(1) + 'px';
    document.body.appendChild(g);
    ghostEl = g;
    moveGhost(e);
    try { e.dataTransfer.setDragImage(blankImg, 0, 0); } catch { /* keep platform image */ }
    document.addEventListener('dragover', moveGhost, true);
    document.addEventListener('drag', moveGhost, true);
    document.addEventListener('drop', endGhost, true);
    document.addEventListener('dragend', endGhost, true);
    return false;
  }
});

const sourceMode = [lineNumbers(), colourCodes, foldGutter(), highlightActiveLineGutter(), listKeys(true)];

/** Extensions for the given view mode. */
export function modeExtensions(mode) {
  return mode === 'rendered' ? [livePreview({ tables: true }), formatBar()] : sourceMode;
}

/**
 * Builds a tab's EditorState.
 * opts: { doc, lang (extension), langId, wrap, whitespace, spell, mode, onUpdate, extraKeys, readOnly,
 *   from } (`from`: what packState gave, instead of doc)
 */
export function createState(opts) {
  const config = {
    doc: opts.doc,
    extensions: [
      modeConf.of(modeExtensions(opts.mode)),
      highlightSpecialChars(),
      history(),
      drawSelection(),
      rowSelection,
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      syntaxHighlighting(highlight),
      bracketMatching(),
      autoClose(),
      rectangularSelection({ eventFilter: (e) => e.button === 0 && (e.altKey || isBlockMode()) }),
      crosshairCursor(),
      blockSelectionSupport,
      dragGhost,
      highlightActiveLine(),
      selectionClass,
      minimapConf.of(minimap(opts.minimap)),
      writingConf.of(writingModes(opts.writing)),
      highlightSelectionMatches(),
      searching,
      hiddenLines,
      languageConf.of(opts.lang || []),
      wrapConf.of(opts.wrap ? EditorView.lineWrapping : []),
      whitespaceConf.of(opts.whitespace ? highlightWhitespace() : []),
      spellConf.of(spellcheck(opts.spell, opts.langId)),
      mistakes,
      diffConf.of([]),
      readOnlyConf.of(readOnlyExt(opts.readOnly)),
      ...(opts.extensions || []),
      keymap.of([
        ...columnKeys,
        ...overwriteKeys,
        ...(opts.extraKeys || []),
        ...autoCloseKeys,
        ...defaultKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...foldKeymap,
        indentWithTab
      ]),
      chrome,
      EditorView.updateListener.of((u) => opts.onUpdate && opts.onUpdate(u))
    ]
  };
  return opts.from ? EditorState.fromJSON(opts.from, config, { history: historyField }) : EditorState.create(config);
}
/** A tab's text, selection and undo history, to move it to another window. */
export const packState = (state) => state.toJSON({ history: historyField });
