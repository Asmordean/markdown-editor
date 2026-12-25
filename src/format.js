// Bold, italic, strikethrough, code and links for selected text (#25), worked out from the
// parsed Markdown rather than the characters around the selection: "**" goes on and off the
// right places when a selection starts or ends inside other formatting.
// Every result is parsed again before it's used. If the text would read differently, or the
// symbols wouldn't work where they ended up, the next way of writing it is tried.
import { ChangeSet, Text } from '@codemirror/state';
import { ensureSyntaxTree, language, syntaxTree } from '@codemirror/language';
import { WIKI_RE } from './notes.js';
import { INLINE_MATH } from './mathdiag.js';

const NODE = { strong: 'StrongEmphasis', em: 'Emphasis', strike: 'Strikethrough', sub: 'Subscript', sup: 'Superscript', code: 'InlineCode' };
const KIND = Object.fromEntries(Object.entries(NODE).map(([k, n]) => [n, k]));
const MARKS = { strong: ['**', '__'], em: ['*', '_'], strike: ['~~'], sub: ['~'], sup: ['^'] };
export const KINDS = Object.keys(NODE);
/** What holds text with inline formatting. Each is worked on by itself. */
const HOLDERS = /^(Paragraph|ATXHeading\d|SetextHeading\d|Task|TableCell)$/;

// ---------------------------------------------------------------- reading a piece of Markdown

/**
 * The formatting in `text`: spans and links { from, to, inFrom, inTo }, where "in" is the text inside the symbols,
 * atoms (never cut in two) and the positions of characters that don't show.
 */
function read(parser, text, inCell) {
  const spans = [], links = [], atoms = [], hidden = new Set(), raw = [];
  const hide = (n) => { for (let i = n.from; i < n.to; i++) hidden.add(i); };
  parser.parse(text).iterate({ enter: (n) => {
    const kind = KIND[n.name];
    if (kind) {
      const a = n.node.firstChild, b = n.node.lastChild;
      spans.push({ kind, from: n.from, to: n.to, inFrom: a.to, inTo: b.from });
      hide(a); hide(b);
      if (kind === 'code') { raw.push({ from: n.from, to: n.to }); return false; }
      return;
    }
    if (n.name === 'Escape') { hidden.add(n.from); atoms.push({ from: n.from, to: n.to, escape: true }); return; }
    if (n.name === 'Link') {
      const m = n.node.getChildren('LinkMark'), url = n.node.getChild('URL');
      // The inside of [[a wiki link]] parses as a link too.
      if (text[n.from - 1] === '[' && text[n.to] === ']') return false;
      if (!url && !n.node.getChild('LinkLabel')) return; // just text in brackets
      if (m.length > 1) links.push({ from: n.from, to: n.to, inFrom: m[0].to, inTo: m[1].from, url: url && { from: url.from, to: url.to } });
      return;
    }
    if (/^(Image|URL|Autolink|HTMLTag|LinkLabel|LinkTitle|Entity|FootnoteRef|HighlightMark)$/.test(n.name)) { atoms.push({ from: n.from, to: n.to }); return false; }
  } });
  const inRaw = (p) => raw.some((r) => p >= r.from && p < r.to);
  for (const re of [WIKI_RE, INLINE_MATH]) for (const m of text.matchAll(re)) if (!inRaw(m.index)) atoms.push({ from: m.index, to: m.index + m[0].length });
  // In a table, | inside code is written \| as well.
  if (inCell) for (const r of raw) for (let i = r.from; i < r.to - 1; i++) if (text[i] === '\\' && text[i + 1] === '|') hidden.add(i);
  return { spans, links, atoms, hidden };
}

/** The characters that show (spaces aside), each with its formatting. */
function shown(text, r) {
  const out = [];
  for (let i = 0; i < text.length; i++) {
    if (r.hidden.has(i) || /\s/.test(text[i])) continue;
    out.push({ ch: text[i], at: i, kinds: new Set(r.spans.filter((s) => i >= s.inFrom && i < s.inTo).map((s) => s.kind)) });
  }
  return out;
}

// ---------------------------------------------------------------- which text is meant

/** Grows or shrinks [a, b] to whole things: never half a link address, symbol or formula. */
function tidy(text, r, a, b, kind) {
  for (let again = true; again;) {
    again = false;
    const set = (x, y) => { if (x !== a || y !== b) { a = x; b = y; again = true; } };
    while (a < b && /\s/.test(text[a])) a++;
    while (b > a && /\s/.test(text[b - 1])) b--;
    if (a >= b) return null;
    const whole = [...r.atoms, ...(kind === 'code' ? [] : r.spans.filter((s) => s.kind === 'code'))];
    for (const x of whole) {
      if (a > x.from && a < x.to) set(x.from, b);
      if (b > x.from && b < x.to) set(a, x.to);
    }
    for (const l of r.links) {
      const inside = a >= l.inFrom && b <= l.inTo;
      if (!inside && b > l.from && a < l.to) set(Math.min(a, l.from), Math.max(b, l.to));
    }
    for (const s of r.spans) {
      if (s.kind === 'code' && kind !== 'code') continue;
      if (a > s.from && a < s.inFrom) set(b >= s.to ? s.from : s.inFrom, b);
      else if (a > s.inTo && a < s.to) set(s.to, b);
      if (b > s.inTo && b < s.to) set(a, a <= s.from ? s.to : s.inTo);
      else if (b > s.from && b < s.inFrom) set(a, s.from);
      if (a >= b) return null;
      // All of something, plus text on one side of it: take its symbols along.
      if (a === s.inFrom && b >= s.to) set(s.from, b);
      if (b === s.inTo && a <= s.from) set(a, s.to);
    }
  }
  return { a, b };
}

const covers = (chars, a, b, kind) => {
  const mine = chars.filter((c) => c.at >= a && c.at < b);
  return mine.length > 0 && mine.every((c) => c.kinds.has(kind));
};

// ---------------------------------------------------------------- writing it

const apply = (text, edits) => ChangeSet.of(edits, text.length).apply(Text.of(text.split('\n'))).toString();
const trimmed = (text, a, b) => {
  while (a < b && /\s/.test(text[a])) a++;
  while (b > a && /\s/.test(text[b - 1])) b--;
  return [a, b];
};

/** Cuts [a, b] where it runs into or out of other formatting, so symbols never overlap: **a *b*** *c*. */
function pieces(r, a, b, kind) {
  for (const s of r.spans) {
    if (s.kind === kind || s.kind === 'code') continue;
    if (a > s.inFrom && a <= s.inTo && b >= s.to) return [...pieces(r, a, s.inTo, kind), ...pieces(r, s.to, b, kind)];
    if (b < s.inTo && b >= s.inFrom && a <= s.from) return [...pieces(r, a, s.from, kind), ...pieces(r, s.inFrom, b, kind)];
  }
  return a < b ? [[a, b]] : [];
}

const strip = (s) => [{ from: s.from, to: s.inFrom }, { from: s.inTo, to: s.to }];
/** The own-kind spans [a, b] overlaps or touches become part of it. A space between two bold words doesn't keep them apart. */
function join(text, r, a, b, kind) {
  let x = a, y = b;
  if (kind !== 'code') { while (/[ \t]/.test(text[x - 1] || '')) x--; while (/[ \t]/.test(text[y] || '')) y++; }
  const own = r.spans.filter((s) => s.kind === kind && s.to >= x && s.from <= y);
  return { own, a: Math.min(a, ...own.map((s) => s.from)), b: Math.max(b, ...own.map((s) => s.to)) };
}

function* turnOn(text, r, a, b, kind, inCell) {
  if (kind === 'code') { yield* codeOn(text, r, a, b, inCell); return; }
  const j = join(text, r, a, b, kind);
  const wrap = (parts, mark) => {
    const edits = j.own.flatMap(strip);
    for (const p of parts) {
      const [x, y] = trimmed(text, ...p);
      if (x < y) edits.push({ from: x, insert: mark }, { from: y, insert: mark });
    }
    return edits;
  };
  const parts = pieces(r, j.a, j.b, kind);
  for (const m of MARKS[kind]) yield { edits: wrap(parts, m) };
  // Around everything it touches, then out to whole words: more than was asked, but it works.
  let { a: x, b: y } = j;
  for (let i = 0; i < 2; i++) for (const s of r.spans) if (s.kind !== kind && s.to > x && s.from < y && !(s.inFrom <= x && s.inTo >= y)) { x = Math.min(x, s.from); y = Math.max(y, s.to); }
  for (const m of MARKS[kind]) yield { edits: wrap([[x, y]], m), loose: true };
  while (x > 0 && !/\s/.test(text[x - 1]) && !r.hidden.has(x - 1)) x--;
  while (y < text.length && !/\s/.test(text[y]) && !r.hidden.has(y)) y++;
  for (const m of MARKS[kind]) yield { edits: wrap([[x, y]], m), loose: true };
}

function* codeOn(text, r, a, b, inCell) {
  const j = join(text, r, a, b, 'code');
  // Symbols inside code would show as they are, so they go.
  const inner = r.spans.filter((s) => s.kind !== 'code' && s.from >= j.a && s.to <= j.b);
  const base = [...j.own, ...inner].flatMap(strip);
  for (const e of r.atoms) if (e.escape && e.from >= j.a && e.to <= j.b && !(inCell && text[e.from + 1] === '|')) base.push({ from: e.from, to: e.from + 1 });
  const edits = [...base];
  for (const p of pieces({ ...r, spans: r.spans.filter((s) => !inner.includes(s)) }, j.a, j.b, 'code')) {
    const [x, y] = trimmed(text, ...p);
    if (x >= y) continue;
    let body = '';
    for (let i = x; i < y; i++) if (!base.some((e) => i >= e.from && i < e.to)) body += text[i];
    const longest = Math.max(0, ...(body.match(/`+/g) || []).map((m) => m.length));
    const fence = '`'.repeat(longest + 1), pad = /^`|`$/.test(body) ? ' ' : '';
    edits.push({ from: x, insert: fence + pad }, { from: y, insert: pad + fence });
  }
  yield { edits };
}

function* turnOff(text, r, a, b, kind, inCell) {
  const own = r.spans.filter((s) => s.kind === kind && s.to > a && s.from < b);
  const anyText = (x, y) => { for (let i = x; i < y; i++) if (!r.hidden.has(i)) return true; return false; };
  for (const escape of kind === 'code' ? [false, true] : [false]) {
    const edits = [];
    for (const s of own) {
      const open = text.slice(s.from, s.inFrom), close = text.slice(s.inTo, s.to);
      const [la, lb] = trimmed(text, s.inFrom, Math.max(s.inFrom, Math.min(a, s.inTo)));
      const [ra, rb] = trimmed(text, Math.min(s.inTo, Math.max(b, s.inFrom)), s.inTo);
      if (anyText(la, lb)) edits.push({ from: lb, insert: close }); else edits.push({ from: s.from, to: s.inFrom });
      if (anyText(ra, rb)) edits.push({ from: ra, insert: open }); else edits.push({ from: s.inTo, to: s.to });
      // What was code would turn into symbols: \* keeps it the text it was.
      if (escape) for (let i = Math.max(a, s.inFrom); i < Math.min(b, s.inTo); i++) {
        if (/[\\`*_~[\]<$]/.test(text[i]) && !(inCell && text[i] === '\\' && text[i + 1] === '|')) edits.push({ from: i, insert: '\\' });
      }
    }
    yield { edits };
  }
  if (kind !== 'code') yield { edits: own.flatMap(strip), loose: true };
}

/** The first way of writing it that reads right, or null. */
function attempt(parser, text, r, a, b, kind, on, inCell) {
  const before = shown(text, r);
  for (const { edits, loose } of (on ? turnOn : turnOff)(text, r, a, b, kind, inCell)) {
    const out = apply(text, edits), after = shown(out, read(parser, out, inCell));
    if (after.length !== before.length) continue;
    const ok = before.every((c, i) => {
      const d = after[i], mine = c.at >= a && c.at < b;
      if (c.ch !== d.ch) return false;
      if (mine ? d.kinds.has(kind) !== on : !loose && d.kinds.has(kind) !== c.kinds.has(kind)) return false;
      return (mine && kind === 'code') || KINDS.every((k) => k === kind || d.kinds.has(k) === c.kinds.has(k));
    });
    if (ok) return edits;
  }
  return null;
}

/** Is all of the text in [a, b] formatted this way? null when there's no text to format. */
export function isFormatted(parser, text, a, b, kind, inCell = false) {
  const r = read(parser, text, inCell), t = tidy(text, r, a, b, kind);
  return t && covers(shown(text, r), t.a, t.b, kind);
}

/** Edits that turn one kind of formatting on or off in [a, b], or null if it can't be done. */
export function formatEdits(parser, text, a, b, kind, on, inCell = false) {
  const r = read(parser, text, inCell), t = tidy(text, r, a, b, kind);
  if (!t) return null;
  if (on && covers(shown(text, r), t.a, t.b, kind)) return [];
  if (!on && !r.spans.some((s) => s.kind === kind && s.to > t.a && s.from < t.b)) return [];
  return attempt(parser, text, r, t.a, t.b, kind, on, inCell);
}

/** An address as it's written in a note. */
export function writeUrl(url) {
  let u = url.trim().replace(/[\r\n]+/g, '');
  if (u.startsWith('<') && u.endsWith('>')) u = u.slice(1, -1);
  if (/^www\.\S+$/i.test(u)) u = 'https://' + u;
  let depth = 0;
  for (const c of u) { if (c === '(') depth++; else if (c === ')' && --depth < 0) break; }
  u = u.replace(/</g, '%3C').replace(/>/g, '%3E');
  return /\s/.test(u) || depth !== 0 ? `<${u}>` : u;
}

/** Edits that make [a, b] a link, or give the link it's in another address. Null if it can't be one. */
export function linkEdits(parser, text, a, b, url, inCell = false) {
  const r = read(parser, text, inCell), t = tidy(text, r, a, b, 'link');
  if (!t || !url.trim()) return null;
  const addr = writeUrl(url), at = r.links.find((l) => t.a >= l.from && t.b <= l.to);
  if (at) return at.url ? [{ from: at.url.from, to: at.url.to, insert: addr }] : null;
  let { a: x, b: y } = t;
  for (let i = 0; i < 2; i++) for (const s of r.spans) if (s.to > x && s.from < y && !(s.inFrom <= x && s.inTo >= y)) { x = Math.min(x, s.from); y = Math.max(y, s.to); }
  // Links can't hold links: those inside become text.
  const inner = r.links.filter((l) => l.from >= x && l.to <= y).flatMap((l) => [{ from: l.from, to: l.inFrom }, { from: l.inTo, to: l.to }]);
  for (const escape of [false, true]) {
    const edits = [...inner, { from: x, insert: '[' }, { from: y, insert: `](${addr})` }];
    if (escape) for (let i = x; i < y; i++) if (/[[\]]/.test(text[i]) && text[i - 1] !== '\\' && !inner.some((e) => i >= e.from && i < e.to)) edits.push({ from: i, insert: '\\' });
    const out = apply(text, edits), l = read(parser, out, inCell).links;
    if (l.length === r.links.length - inner.length / 2 + 1 && l.some((n) => n.from === x && n.url && out.slice(n.url.from, n.url.to) === addr)) return edits;
  }
  return null;
}

// ---------------------------------------------------------------- in the editor

/**
 * The pieces of text in a range that can hold formatting: { from, text, a, b } with a and b inside text.
 * `cell` is true in the editor of one table cell.
 */
function holders(state, from, to, cell) {
  const tree = ensureSyntaxTree(state, to, 200) || syntaxTree(state), out = [];
  tree.iterate({ from, to, enter: (n) => {
    if (!HOLDERS.test(n.name)) return;
    if (n.name === 'Paragraph' && /^\s*\$\$/.test(state.sliceDoc(n.from, n.from + 200))) return false; // a formula
    let text = state.sliceDoc(n.from, n.to);
    // "> " on later lines isn't part of the text.
    const base = n.from;
    n.node.cursor().iterate((q) => { if (q.name === 'QuoteMark') text = text.slice(0, q.from - base) + ' '.repeat(q.to - q.from) + text.slice(q.to - base); });
    let start = 0;
    if (n.name === 'Task') start = n.node.firstChild.to - n.from;
    else if (n.name.startsWith('ATX')) start = n.node.firstChild.to - n.from;
    let end = text.length;
    const last = n.node.lastChild;
    if (/^(ATX|Setext)/.test(n.name) && last?.name === 'HeaderMark' && last.from > n.from) end = last.from - n.from;
    const a = Math.max(start, from - n.from), b = Math.min(end, to - n.from);
    if (a < b && text.slice(a, b).trim()) out.push({ from: n.from, text, a, b, inCell: cell || n.name === 'TableCell' });
    return false;
  } });
  return out;
}

const parserOf = (state) => state.facet(language)?.parser;
const isMd = (state) => syntaxTree(state).type.name === 'Document';

/** Which formatting the whole selection has: { strong, em, strike, code }, or null if there's no text to format. */
export function formatsIn(state, cell) {
  const p = parserOf(state);
  if (!p || !isMd(state)) return null;
  const hs = state.selection.ranges.flatMap((r) => (r.empty ? [] : holders(state, r.from, r.to, cell)));
  const out = {};
  for (const k of KINDS) {
    const all = hs.map((h) => isFormatted(p, h.text, h.a, h.b, k, h.inCell)).filter((x) => x != null);
    if (!all.length) return null;
    out[k] = all.every(Boolean);
  }
  return out;
}

/** Runs `edit(holder, parser)` on all selected text, one piece after the other, as one change. */
function change(state, cell, edit) {
  const p = parserOf(state);
  let cur = state, all = ChangeSet.empty(state.doc.length), failed = false;
  for (const r of state.selection.ranges) {
    if (r.empty) continue;
    // Later pieces first, so the earlier ones keep their place.
    for (const h of holders(cur, all.mapPos(r.from, 1), all.mapPos(r.to, -1), cell).reverse()) {
      const edits = edit(h, p);
      if (!edits) { failed = true; continue; }
      const set = cur.changes(edits.map((e) => ({ from: e.from + h.from, to: (e.to ?? e.from) + h.from, insert: e.insert })));
      all = all.compose(set);
      cur = cur.update({ changes: set, filter: false }).state; // carets in one paragraph each see what the last one did
    }
  }
  return { changes: all, failed };
}

function dispatch(view, { changes, failed }) {
  if (changes.empty) return !failed;
  const { state } = view;
  view.dispatch({ changes, selection: state.selection.map(changes), userEvent: 'input.format', scrollIntoView: true });
  return true;
}

/** Turns one kind of formatting on in the whole selection, or off if all of it has it. False if it couldn't. */
export function toggleFormat(view, kind, cell) {
  const now = formatsIn(view.state, cell);
  return !!now && dispatch(view, change(view.state, cell, (h, p) => formatEdits(p, h.text, h.a, h.b, kind, !now[kind], h.inCell)));
}

/** Takes off bold, italic, strikethrough and code. Links stay: they're more than looks. */
export function clearFormat(view, cell) {
  if (!formatsIn(view.state, cell)) return false;
  return dispatch(view, change(view.state, cell, (h, p) => {
    let { text, a, b } = h, all = ChangeSet.empty(text.length);
    for (const k of ['code', 'strong', 'em', 'strike', 'sub', 'sup']) {
      const edits = formatEdits(p, text, a, b, k, false, h.inCell);
      if (!edits?.length) continue;
      const set = ChangeSet.of(edits, text.length);
      text = set.apply(Text.of(text.split('\n'))).toString(); a = set.mapPos(a, -1); b = set.mapPos(b, 1);
      all = all.compose(set);
    }
    const edits = [];
    all.iterChanges((from, to, _a, _b, ins) => edits.push({ from, to, insert: ins.toString() }));
    return edits;
  }));
}

/** Makes the selection a link to this address. False if it can't be one. */
export function linkSelection(view, url, cell) {
  const { state } = view, r = state.selection.main;
  if (r.empty || !isMd(state) || holders(state, r.from, r.to, cell).length !== 1) return false;
  const c = change(state, cell, (h, p) => linkEdits(p, h.text, h.a, h.b, url, h.inCell));
  return !c.failed && !c.changes.empty && dispatch(view, c);
}
