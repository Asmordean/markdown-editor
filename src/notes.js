// Vault notes index: names for [[wiki links]], backlinks and #tags.
// Built from every Markdown note in the vault (Rust reads them in one call) and
// kept current as notes are saved.
import * as P from './platform.js';

/** [[Target]], [[Target|Shown text]], [[Target#Heading]]. */
export const WIKI_RE = /\[\[([^[\]\n]+?)\]\]/g;
/** #tag: letters, digits, _ - and / (nested tags), with at least one non-digit. */
export const TAG_RE = /(^|[\s(,;*_~])#([\p{L}\p{N}_/-]*[\p{L}_][\p{L}\p{N}_/-]*)/gu;

/** Splits the inside of [[...]] into its parts. */
export function splitWiki(inner) {
  const bar = inner.indexOf('|');
  const ref = (bar >= 0 ? inner.slice(0, bar) : inner).trim();
  const alias = bar >= 0 ? inner.slice(bar + 1).trim() : '';
  const hash = ref.indexOf('#');
  return { target: (hash >= 0 ? ref.slice(0, hash) : ref).trim(), heading: hash >= 0 ? ref.slice(hash + 1).trim() : '', alias };
}

/** Text with fenced code, inline code and HTML comments blanked out (same length). */
function prose(text) {
  const blank = (m) => m.replace(/[^\n]/g, ' ');
  return text
    .replace(/^ {0,3}(```|~~~)[^\n]*\n[\s\S]*?(^ {0,3}\1[^\n]*$|(?![\s\S]))/gm, blank)
    .replace(/`[^`\n]*`/g, blank)
    .replace(/<!--[\s\S]*?-->/g, blank);
}

/** Plain text of a piece of a Markdown line: no emphasis markers, link syntax or HTML. */
function plain(s, lineStart) {
  if (lineStart) s = s.replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+(?:\[[ xX]\]\s+)?)+/, '');
  return s
    .replace(/!?\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]*>/g, '')
    .replace(/[*~`]+/g, '')
    .replace(/(^|[^\p{L}\p{N}])_+|_+(?=[^\p{L}\p{N}]|$)/gu, '$1')
    .replace(/\s+/g, ' ');
}

const SNIP = 10;
/** Every #tag in a note, with where it is and up to 10 characters of plain text on
 *  each side (never past the end of its line). */
export function tagHits(text) {
  const t = prose(text);
  const hits = [];
  for (const m of t.matchAll(TAG_RE)) {
    const pos = m.index + m[1].length;
    const ls = text.lastIndexOf('\n', pos - 1) + 1;
    let le = text.indexOf('\n', pos); if (le < 0) le = text.length;
    const end = pos + 1 + m[2].length;
    let before = plain(text.slice(ls, pos), true), after = plain(text.slice(end, le), false);
    before = before.length > SNIP ? '…' + before.slice(-SNIP) : before;
    after = after.length > SNIP ? after.slice(0, SNIP) + '…' : after;
    hits.push({ tag: m[2].toLowerCase(), pos, before, label: '#' + m[2], after });
  }
  return hits;
}

/** The wiki-link targets and tags in a note. */
export function parseNote(text) {
  const t = prose(text);
  const links = new Set(), tags = new Set();
  for (const m of t.matchAll(WIKI_RE)) { const { target } = splitWiki(m[1]); if (target) links.add(target.toLowerCase()); }
  const hits = tagHits(text);
  for (const h of hits) tags.add(h.tag);
  return { links: [...links], tags: [...tags], hits };
}

export const noteName = (path) => P.baseName(path).replace(/\.(md|markdown)$/i, '');

export class NoteIndex {
  constructor() { this.vault = ''; this.notes = new Map(); this.names = null; this.listeners = new Set(); this.loading = null; }

  onChange(fn) { this.listeners.add(fn); }
  changed() { this.names = null; for (const fn of this.listeners) fn(); }

  /** Reads the notes in the vault that are new or have changed. */
  async load(vault) {
    this.vault = vault || '';
    if (!vault) { this.notes = new Map(); this.changed(); return; }
    const run = (async () => {
      const known = {};
      for (const n of this.notes.values()) if (n.stamp && P.inside(n.path, vault)) known[n.path] = n.stamp;
      let list = [];
      try { list = await P.readNotes(vault, known); } catch (e) { console.warn('notes index', e); }
      if (this.vault !== vault) return;
      const next = new Map();
      for (const n of list) {
        const had = this.notes.get(n.path);
        if (n.text != null) next.set(n.path, { path: n.path, name: noteName(n.path), ...parseNote(n.text), modified: n.modified, stamp: n.stamp });
        else if (had) next.set(n.path, had);
      }
      this.notes = next;
      this.changed();
    })();
    this.loading = run;
    return run;
  }

  /** A note was saved (or created) with this text. */
  update(path, text) {
    if (!this.vault || !P.inside(path, this.vault) || !/\.(md|markdown)$/i.test(path)) return;
    if (P.baseName(P.dirName(path)).startsWith('.') || /[\\/]\.[^\\/]+[\\/]/.test(path.slice(this.vault.length))) return;
    this.notes.set(path, { path, name: noteName(path), ...parseNote(text), modified: Date.now() });
    this.changed();
  }
  remove(path) { if (this.notes.delete(path)) this.changed(); }

  rel(path) { return path.slice(this.vault.length).replace(/^[\\/]+/, '').replace(/\\/g, '/'); }

  /** Notes by their name in lower case, so that a link needn't look through all of them. */
  named(name) {
    if (!this.names) {
      this.names = new Map();
      for (const n of this.notes.values()) { const k = n.name.toLowerCase(), l = this.names.get(k); if (l) l.push(n); else this.names.set(k, [n]); }
    }
    return this.names.get(name) || [];
  }

  /** The note a link points to, or null. A folder in the link narrows it down; otherwise
   *  a note in the same folder as `from` wins over one elsewhere. */
  resolve(target, from = '') {
    const want = target.replace(/\\/g, '/').replace(/\.(md|markdown)$/i, '').toLowerCase();
    if (!want) return null;
    const hits = this.named(want.split('/').pop()).filter((n) => {
      if (!want.includes('/')) return true;
      const rel = this.rel(n.path).replace(/\.(md|markdown)$/i, '').toLowerCase();
      return rel === want || rel.endsWith('/' + want);
    });
    if (!hits.length) return null;
    const dir = from ? P.dirName(from) : '';
    return (hits.find((n) => P.samePath(P.dirName(n.path), dir)) || hits.sort((a, b) => a.path.length - b.path.length)[0]).path;
  }

  /** Notes that link to `path`. */
  backlinks(path) {
    const name = noteName(path).toLowerCase();
    const rel = this.rel(path).replace(/\.(md|markdown)$/i, '').toLowerCase();
    return [...this.notes.values()]
      .filter((n) => n.path !== path && n.links.some((l) => l === name || l === rel || rel.endsWith('/' + l)) )
      .filter((n) => n.links.some((l) => this.resolve(l, n.path) === path))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** tag → notes, sorted by tag. */
  tags() {
    const m = new Map();
    for (const n of this.notes.values()) for (const t of n.tags) { if (!m.has(t)) m.set(t, []); m.get(t).push(n); }
    for (const list of m.values()) list.sort((a, b) => a.name.localeCompare(b.name));
    return new Map([...m.entries()].sort((a, b) => a[0].localeCompare(b[0])));
  }

  /** Every place a tag is used, note by note (by name), in order within each note. */
  tagPlaces(tag) {
    const out = [];
    for (const n of this.all()) if (n.tags.includes(tag)) for (const h of n.hits) if (h.tag === tag) out.push({ ...h, path: n.path, name: n.name });
    return out;
  }

  all() { return [...this.notes.values()].sort((a, b) => a.name.localeCompare(b.name)); }
}

export const notes = new NoteIndex();
