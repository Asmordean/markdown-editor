// The addresses a note keeps apart from its text: "[label]: address "Title"" lines, used by
// [text][label], [label][], [label] and the same forms with a ! in front for pictures; and which
// footnotes ("[^label]: text") it has.
import { Facet } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { footnoteLabel } from './footnotes.js';

/** For the editor in a table cell: the references of the note around it. */
export const outerReferences = Facet.define({ combine: (v) => v[0] || null });

/** Labels match whatever their case and spacing. */
const labelKey = (s) => s.trim().replace(/\s+/g, ' ').toLowerCase().toUpperCase();

/** \) and &amp; as the characters they stand for: set by livepreview.js, which has the Markdown reader. */
let plain = (s) => s;
export function setUnescape(fn) { plain = fn; }

/** An address as written in the note, without its < > and escapes. */
export const addressOf = (raw) => plain(raw.startsWith('<') && raw.endsWith('>') ? raw.slice(1, -1) : raw);
/** A title as written, without its quotes and escapes. */
export const titleOf = (raw) => plain(raw.slice(1, -1));

const byTree = new WeakMap();
/** { map: label → { url, raw, title }, notes: footnote label → its number, in the order they're used (0: never used), key: both as one string, to see whether any changed } */
export function references(state, tree = syntaxTree(state)) {
  const outer = state.facet(outerReferences);
  if (outer) return outer;
  let r = byTree.get(tree);
  if (r) return r;
  const map = new Map(), notes = new Map();
  tree.iterate({
    enter: (n) => {
      if (n.name === 'FootnoteDefinition') {
        const m = n.node.getChild('FootnoteMark');
        if (m) notes.set(footnoteLabel(state.sliceDoc(m.from, m.to)), 0);
        return;
      }
      if (n.name !== 'LinkReference') return /^(Document|Blockquote|BulletList|OrderedList|ListItem)$/.test(n.name) ? undefined : false;
      const l = n.node.getChild('LinkLabel'), u = n.node.getChild('URL'), t = n.node.getChild('LinkTitle');
      if (!l || !u) return false;
      const label = labelKey(state.sliceDoc(l.from + 1, l.to - 1));
      if (!label || map.has(label)) return false; // the first one counts
      const raw = state.sliceDoc(u.from, u.to);
      map.set(label, { url: addressOf(raw), raw, title: t ? titleOf(state.sliceDoc(t.from, t.to)) : '' });
      return false;
    }
  });
  let used = 0;
  if (notes.size) tree.iterate({ enter: (n) => {
    if (n.name !== 'FootnoteRef') return;
    const label = footnoteLabel(state.sliceDoc(n.from, n.to));
    if (notes.get(label) === 0) notes.set(label, ++used);
  } });
  r = { map, notes, key: map.size || notes.size ? JSON.stringify([[...map], [...notes]]) : '' };
  byTree.set(tree, r);
  return r;
}

/** Do these ranges of a tree hold any "[label]: address" lines, footnotes or marks of them? */
export function hasReferences(tree, ranges) {
  let hit = false;
  for (const r of ranges) if (!hit) tree.iterate({ from: r.from, to: r.to, enter: (n) => { if (n.name === 'LinkReference' || n.name === 'FootnoteDefinition' || n.name === 'FootnoteRef') hit = true; return !hit; } });
  return hit;
}
/** After an edit that touched none of them: the new tree has the same references as the old one. */
export const keepReferences = (tree, old) => { if (!byTree.has(tree) && byTree.has(old)) byTree.set(tree, byTree.get(old)); };

/**
 * Where a Link or Image node goes: { url, raw (as written), title }, or null when it names a
 * label the note doesn't have, which makes it plain text in brackets.
 */
export function destination(state, node, refs = references(state)) {
  const url = node.getChild('URL');
  if (url) {
    const raw = state.sliceDoc(url.from, url.to), t = node.getChild('LinkTitle');
    return { url: addressOf(raw), raw, title: t ? titleOf(state.sliceDoc(t.from, t.to)) : '' };
  }
  const marks = node.getChildren('LinkMark'), label = node.getChild('LinkLabel');
  if (marks.length > 2) return { url: '', raw: '', title: '' }; // [text]()
  let name = label ? state.sliceDoc(label.from + 1, label.to - 1) : '';
  if (!name.trim() && marks.length >= 2) name = state.sliceDoc(marks[0].to, marks[1].from);
  return refs.map.get(labelKey(name)) || null;
}

/** The same references for markdown-it, for a piece of the note rendered by itself (a table). */
export const forMarkdownIt = (refs) => Object.fromEntries([...refs.map].map(([k, v]) => [k, { href: v.url, title: v.title }]));
