// Blank space and empty lines at the end of a file don't count as a difference: not for a tab's unsaved
// changes, and not in a comparison.
import { ChangeSet, EditorState } from '@codemirror/state';
import { getOriginalDoc, originalDocChangeEffect } from '@codemirror/merge';

/** Where a Text ends when the blank space at its end is left out. Reads only that space. */
function endOf(doc) {
  let pos = doc.length;
  for (const part of doc.iter(-1)) {
    const kept = part.trimEnd().length;
    if (kept) return pos - part.length + kept;
    pos -= part.length;
  }
  return 0;
}

/**
 * Are two Texts the same, but for blank space at their ends? Different lengths are told apart at once, and
 * parts that two versions share are skipped, so this is cheap enough for every key.
 */
export function sameText(a, b) {
  if (a.eq(b)) return true;
  const end = endOf(a);
  return end === endOf(b) && a.slice(0, end).eq(b.slice(0, end));
}

/** `original` with the end of `doc`, so that a comparison of the two shows no difference there. */
export const withEndOf = (original, doc) => original.slice(0, endOf(original)).append(doc.slice(endOf(doc)));

/** Keeps the compared text's end like the editor's while someone types in a comparison. */
export const ignoreEnd = EditorState.transactionExtender.of((tr) => {
  if (!tr.docChanged) return null;
  const original = getOriginalDoc(tr.startState), doc = tr.newDoc;
  const from = endOf(original), insert = doc.slice(endOf(doc));
  if (original.slice(from).eq(insert)) return null;
  return { effects: originalDocChangeEffect(tr.startState, ChangeSet.of({ from, to: original.length, insert }, original.length)) };
});
