// YAML: finds mistakes and says in plain words how to put them right, lines up spacing, and converts to
// and from JSON. The parser knows what is wrong but names it in its own terms ("Implicit keys need to be
// on a single line"), often some lines away from the cause, so explain() looks at the lines themselves.
// Runs in a worker (yamlworker.js): a large file takes the parser a second or more.
import { Pair, Scalar, isCollection, isMap, isPair, isScalar, isSeq, parseAllDocuments, parseDocument, stringify, visit } from 'yaml';

const MOST = 100; // mistakes shown; one slip can upset every line after it
const PARSE = { prettyErrors: false, logLevel: 'silent', merge: true, intAsBigInt: true };

const short = (s) => (s.length > 30 ? s.slice(0, 29) + '…' : s);
const spaces = (n) => (n === 0 ? 'no spaces' : n === 1 ? '1 space' : n + ' spaces');
const indentOf = (s) => /^\s*/.exec(s)[0].length;
const isDash = (s) => /^\s*-(\s|$)/.test(s);
const isNothing = (s) => /^\s*(#|$)/.test(s);
const KEY = /^("(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^\s#'"[\]{},&*!|>%@`](?:[^:#]|:(?=\S)|#)*?)\s*:(?=\s|$)/;
const NO_SPACE = /^((?:- +)*)((?=[\d.-]*[a-z_])[\w.-]+):(?!\/\/)([^\s:\\].*)$/i; // host:local, but not https://…, C:\… or 12:30
const NO_DASH_SPACE = /^\s*-[^\s\d.-]/;
const BLOCK = /(^|\s)[|>][+-]?\d?[+-]?\s*(#.*)?$/; // a line that starts a text block

/** The text's lines, with where each begins. */
function linesOf(text) {
  const lines = text.split('\n'), starts = [0];
  for (const l of lines) starts.push(starts.at(-1) + l.length + 1);
  const at = (pos) => { // the line `pos` is in
    let a = 0, b = lines.length - 1;
    while (a < b) { const m = (a + b + 1) >> 1; if (starts[m] <= pos) a = m; else b = m - 1; }
    return a;
  };
  return { text, lines, starts, at };
}

/** The dashes and the key a line starts with, each with its column. */
function partsOf(line) {
  const out = [];
  let col = indentOf(line), rest = line.slice(col), m;
  while ((m = /^-\s+(?=\S)|^-$/.exec(rest))) {
    out.push({ kind: 'dash', col, name: short(rest.trim()) });
    col += m[0].length;
    rest = rest.slice(m[0].length);
  }
  m = KEY.exec(rest);
  if (m) {
    const after = rest.slice(m[0].length), gap = indentOf(after);
    out.push({ kind: 'key', col, name: short(m[1]), value: after.trim().replace(/^#.*/, ''), valueCol: col + m[0].length + gap });
  }
  return out;
}

/** What line `n` could be lined up with: the dashes and keys above it that it could belong beside. */
function above({ lines }, n) {
  let found = [], least = Infinity, inText = null;
  for (let i = n - 1, last = null; i >= 0 && least > 0; i--) {
    const line = lines[i];
    if (/^(---|\.\.\.)(\s|$)/.test(line)) break;
    if (isNothing(line)) continue;
    const indent = indentOf(line), parts = partsOf(line);
    if (BLOCK.test(line)) { // what was found inside it is only text
      const own = parts.at(-1)?.col ?? indent;
      if (last !== null && indentOf(lines[last]) > indent && found.every((p) => p.col > own)) inText = { col: indentOf(lines[last]), name: parts.at(-1)?.name ?? '' };
      found = found.filter((p) => p.col <= own);
      least = Infinity;
      for (const p of found) least = Math.min(least, p.col);
    }
    last = i;
    if (indent >= least) continue;
    found.push(...parts.filter((p) => p.col < least));
    least = indent;
  }
  return { found, inText };
}

/** The width of one step of indentation in the file. One space is taken for a slip. */
function stepOf(src) {
  if (src.step) return src.step;
  const seen = {};
  let before = 0;
  for (const l of src.lines.slice(0, 5000)) {
    if (isNothing(l) || l[0] === '\t') continue;
    const n = /^ */.exec(l)[0].length;
    if (n > before + 1) seen[n - before] = (seen[n - before] || 0) + 1;
    before = n;
  }
  return src.step = Number(Object.entries(seen).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 2);
}

/**
 * Moves line `n`, and those after it that start there too, to column `to`. What's under them moves along,
 * unless it's already where it should be under the new place.
 */
function shift({ lines, starts }, n, to, step) {
  const from = indentOf(lines[n]), by = to - from, out = [];
  let stay = null; // whether the lines under the last moved one stay
  for (let i = n; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const indent = indentOf(lines[i]);
    if (indent < from) { if (isNothing(lines[i])) continue; break; }
    if (indent === from) stay = null;
    else if ((stay ??= indent === to + step)) continue;
    out.push(by > 0 ? { from: starts[i], to: starts[i], insert: ' '.repeat(by) } : { from: starts[i], to: starts[i] - by, insert: '' });
  }
  return out;
}

function quoted(s) {
  return /["\\]/.test(s) ? `'${s.replace(/'/g, "''")}'` : `"${s}"`;
}

/** A mistake about where line `n` starts, or null if its place looks right. */
function notLinedUp(src, n) {
  const step = stepOf(src);
  const line = src.lines[n], col = indentOf(line), at = src.starts[n] + col, own = partsOf(line)[0];
  const { found, inText } = above(src, n);
  if (inText && !own && inText.col !== col) {
    return { from: at, message: `This line belongs to the text of “${inText.name}”, so it needs ${spaces(inText.col)} before it.`, spacing: true,
      fixes: [{ label: 'Line it up', changes: shift(src, n, inText.col, step) }] };
  }
  if (!own) return null;
  const like = found.filter((p) => p.kind === own.kind).sort((a, b) => Math.abs(a.col - col) - Math.abs(b.col - col));
  if (!like.length || like[0].col === col) return null;
  let near = like.filter((p) => Math.abs(p.col - col) === Math.abs(like[0].col - col));
  if (near.length > 1) { // the line under it can show which of them was meant
    let next = n + 1;
    while (next < src.lines.length && isNothing(src.lines[next])) next++;
    const under = next < src.lines.length ? indentOf(src.lines[next]) : 0;
    const meant = under > col ? near.filter((p) => p.col + step === under) : [];
    if (meant.length === 1) near = meant;
  }
  const [a, b] = near;
  return {
    from: at, spacing: true,
    message: `Not lined up. This line has ${spaces(col)} before it, but “${a.name}” above has ${spaces(a.col)}${b ? ` and “${b.name}” has ${spaces(b.col)}` : ''}.`,
    fixes: near.map((p) => ({ label: b ? (p.col === 1 ? '1 space' : p.col + ' spaces') : 'Line it up', changes: shift(src, n, p.col, step) }))
  };
}

/** Tabs before line `n`, and before those right after it. */
function tabs(src, n) {
  const step = stepOf(src);
  const { lines, starts } = src, changes = [];
  for (let i = n; i < lines.length && (i === n || !lines[i].trim() || lines[i][0] === '\t'); i++) {
    const [ws] = /^[ \t]*/.exec(lines[i]);
    if (!ws.includes('\t') || !lines[i].trim()) continue;
    let width = 0;
    for (const c of ws) width += c === '\t' ? step - (width % step) : 1;
    changes.push({ from: starts[i], to: starts[i] + ws.length, insert: ' '.repeat(width) });
  }
  return { from: starts[n], to: starts[n] + indentOf(lines[n]), message: 'YAML doesn’t allow tabs at the start of a line, only spaces.', spacing: true, fixes: [{ label: 'Use spaces', changes }] };
}

function noSpace(src, n) {
  const line = src.lines[n], col = indentOf(line), m = NO_SPACE.exec(line.slice(col));
  if (!m || KEY.test(line.slice(col + m[1].length))) return null;
  const at = src.starts[n] + col + m[1].length, colon = at + m[2].length;
  return { from: at, to: colon + 1, message: `“${short(m[2])}:” needs a space after the colon.`, spacing: true, fixes: [{ label: 'Add space', changes: [{ from: colon + 1, to: colon + 1, insert: ' ' }] }] };
}

/** The plain value of the key on line `n`, when quotes around it would help. */
function needsQuotes(src, n, message) {
  const line = src.lines[n], key = partsOf(line).findLast((p) => p.kind === 'key');
  const start = key?.value ? key.valueCol : /^\s*(- +)*/.exec(line)[0].length;
  const value = line.slice(start).replace(/\s+#.*$/, '').trimEnd(), from = src.starts[n] + start;
  if (!value || /^['"]/.test(value)) return null;
  return { from, to: from + value.length, message, fixes: [{ label: 'Add quotes', changes: [{ from, to: from + value.length, insert: quoted(value) }] }] };
}

/** One parser error in plain words: { from, to?, message, fixes?, spacing? }. */
function explain(src, nodes, error) {
  const { lines, starts, text } = src, pos = Math.min(error.pos[0], text.length), n = src.at(pos), line = lines[n];
  const key = partsOf(line).findLast((p) => p.kind === 'key');

  switch (error.code) {
    case 'DUPLICATE_KEY': {
      const first = nodes.firstKey(pos);
      const name = short(text.slice(pos, first?.end ?? pos + 1));
      return { from: pos, to: first?.end, message: first ? `“${name}” is on line ${src.at(first.pos) + 1} already. Only one of them would count.` : 'This key is used twice.' };
    }
    case 'BAD_SCALAR_START':
      return needsQuotes(src, n, `Text can’t start with ${text[pos]} unless it’s in quotes.`) ?? { from: pos, message: `Text can’t start with ${text[pos]} unless it’s in quotes.` };
    case 'BAD_DQ_ESCAPE': {
      const node = nodes.quotes.find((q) => q.from <= pos && q.to >= pos), raw = node && text.slice(node.from + 1, node.to - 1);
      return { from: pos, to: error.pos[1], message: `${text.slice(pos, pos + 2)} has no meaning in double quotes. For a backslash, write \\\\ or use single quotes.`,
        fixes: raw && !raw.includes('\\"') ? [{ label: 'Change quotes', changes: [{ from: node.from, to: node.to, insert: `'${raw.replace(/'/g, "''")}'` }] }] : [] };
    }
    case 'TAB_AS_INDENT': return tabs(src, n);
  }

  // A quote or bracket that is never closed takes in the lines after it, and the error is where that ends.
  const quote = nodes.quotes.find((q) => q.from < pos && (q.open || (q.lines && q.to >= pos - 1)));
  if (quote) return { from: quote.from, to: quote.from + 1, message: 'This quote is never closed, or it’s closed too late.' };
  if (/^Flow|flow (map|seq)|flow collection/i.test(error.message)) {
    const open = nodes.brackets.findLast((b) => b < pos);
    if (open !== undefined && (error.code === 'BAD_INDENT' || error.code === 'MISSING_CHAR')) return { from: open, to: open + 1, message: `This ${text[open]} is never closed.` };
  }

  if (/^\s*\t/.test(line)) return tabs(src, n);
  const missing = noSpace(src, n);
  if (missing) return missing;
  if (key && /:(\s|$)/.test(key.value) && !/^['"[{&!|>]/.test(key.value)) {
    const it = needsQuotes(src, n, `The text after “${key.name}:” has another colon and space in it, so it needs quotes.`);
    if (it) return it;
  }
  if (key?.value.startsWith('{{')) {
    const it = needsQuotes(src, n, 'Text that starts with {{ needs quotes around it.');
    if (it) return it;
  }
  if (key && /^-\s/.test(key.value)) return { from: starts[n] + key.valueCol, message: `A list can’t start on the same line as “${key.name}:”. Put it on the next line.` };

  // A value with a further-indented line under it: that line is the one in the wrong place.
  let next = n + 1;
  while (next < lines.length && isNothing(lines[next])) next++;
  if (key?.value && next < lines.length && indentOf(lines[next]) > key.col) {
    const it = /^\s*\t/.test(lines[next]) ? tabs(src, next) : noSpace(src, next) ?? notLinedUp(src, next);
    if (it) return it;
  }
  const place = notLinedUp(src, n);
  if (place) return place;

  const start = starts[n] + indentOf(line), { found } = above(src, n), beside = found.find((p) => p.col === indentOf(line));
  const after = nodes.quotes.find((q) => q.from >= starts[n] && q.to <= pos && !text.slice(q.to, pos).trim());
  if (after) {
    return { from: after.to, message: `There’s more text after the closing quote.${text[after.from] === "'" ? ' Inside single quotes, an apostrophe is written twice.' : ' Inside double quotes, a quote is written \\".'}` };
  }
  if (beside?.kind === 'dash' && !isDash(line)) return { from: start, message: 'The lines above are a list, so this line can’t start here. Put “- ” before it, or change its spacing.' };
  if (beside?.kind === 'key' && isDash(line)) return { from: start, message: `A list item can’t go here: the lines above are “key: value”.` };
  if (!key && !isDash(line) && line.trim()) return { from: start, message: `“${short(line.trim())}” has no colon after it, so it isn’t clear what it belongs to.` };
  return { unclear: true, from: pos, to: Math.max(pos + 1, Math.min(error.pos[1], starts[n] + line.length)), message: error.message.replace(/\.?$/, '.') };
}

/** Mistakes that are correct YAML, but don't mean what they look like. */
function doubtful(src, doc, add) {
  const { text, lines, starts } = src, anchors = new Set();
  visit(doc, {
    Node(_, node) { if (node.anchor) anchors.add(node.anchor); },
    Alias(_, node) {
      if (anchors.has(node.source)) return;
      const from = node.range[0], message = `*${short(node.source)} refers to an anchor (&${short(node.source)}) that isn’t above it. If it’s only text, it needs quotes.`;
      add({ fixes: needsQuotes(src, src.at(from), '')?.fixes, from, to: node.range[1], message, stops: true });
    },
    Pair(_, pair) {
      const v = pair.value;
      if (isMap(v) && v.flow && text.startsWith('{{', v.range[0])) add(needsQuotes(src, src.at(v.range[0]), 'Text that starts with {{ needs quotes around it.'));
    },
    Scalar(key, node, path) {
      if (node.type !== Scalar.PLAIN || key === 'key' || !node.range || path.some((p) => isCollection(p) && p.flow)) return;
      const [from, to] = node.range, first = src.at(from), last = src.at(Math.max(from, to - 1));
      const ownLine = !text.slice(starts[first], from).trim(), holder = path.at(-1);
      if (ownLine && !isSeq(holder)) {
        for (let i = first; i <= last; i++) { if (isPair(holder) || last > first) add(noSpace(src, i)); }
        const all = lines.slice(first, last + 1);
        if (last > first && NO_DASH_SPACE.test(all[0]) && all.every((l) => isDash(l) || NO_DASH_SPACE.test(l))) {
          for (let i = first; i <= last; i++) {
            const at = starts[i] + indentOf(lines[i]);
            if (!isDash(lines[i])) add({ from: at, message: 'A list item needs a space after the dash.', spacing: true, fixes: [{ label: 'Add space', changes: [{ from: at + 1, to: at + 1, insert: ' ' }] }] });
          }
          return;
        }
      }
      for (let i = first + 1; i <= last; i++) {
        if (!isDash(lines[i])) continue;
        const it = notLinedUp(src, i);
        add(it ?? { from: starts[i] + indentOf(lines[i]), message: `This isn’t read as a list: it’s part of the text that starts on line ${first + 1}.` });
        if (it) return; // the fix moves the lines after it too
      }
    }
  });
}

/** Whether it's a template that makes YAML (Helm, Jinja), which isn't YAML until it's filled in. */
const isTemplate = (text) => /^\s*(\{%|\{\{[-~]?\s*((if|else|end|range|with|define|include|template|block|toYaml)\b|\/\*|#|\$))/m.test(text);

/**
 * The mistakes in YAML text, in order: { from, to, message, stops, spacing?, fixes: [{ label, changes }] }.
 * `stops` marks those that keep it from being read. `template`: it can't be checked.
 */
export function check(text, most = MOST) {
  const src = linesOf(text), docs = [].concat(parseAllDocuments(text, PARSE)), list = [], taken = new Set();
  const add = (m) => {
    if (!m || list.length >= most || (m.unclear && list.length)) return;
    const line = src.at(m.from);
    if (taken.has(line)) return; // the first is the cause; the others mostly follow from it
    taken.add(line);
    list.push({ stops: false, ...m, fixes: (m.fixes ?? []).filter((f) => f.changes.length), to: Math.max(m.to ?? 0, m.from) });
  };
  const errors = docs.flatMap((d) => d.errors);
  if (errors.length && isTemplate(text)) return { mistakes: [], template: true };
  if (errors.length) {
    const nodes = nodesOf(docs, src);
    let end = -1;
    for (const e of errors.slice(0, most)) {
      // The parser goes on about the same place with other errors.
      if (e.code !== 'DUPLICATE_KEY' && e.pos[0] < end) continue;
      if (e.code !== 'DUPLICATE_KEY') end = Math.max(end, e.pos[1]);
      add({ ...explain(src, nodes, e), stops: true });
    }
  }
  // After a mistake in the structure, the rest was only guessed at.
  if (!errors.some((e) => e.code !== 'DUPLICATE_KEY')) for (const d of docs) doubtful(src, d, add);
  return { mistakes: list.sort((a, b) => a.from - b.from) };
}

const shapeOf = (s) => ({ lines: s.includes('\n'), open: s.length < 2 || s.at(-1) !== s[0] || (s[0] === '"' && /[^\\](\\\\)*\\"$/.test(s)) });

/** What explain() needs from the parsed documents: quoted texts, opening brackets, and keys used twice. */
function nodesOf(docs, src) {
  const quotes = [], brackets = [];
  for (const d of docs) {
    visit(d, {
      Scalar(_, { type, range }) {
        if (type === Scalar.QUOTE_DOUBLE || type === Scalar.QUOTE_SINGLE) quotes.push({ from: range[0], to: range[1], ...shapeOf(src.text.slice(range[0], range[1])) });
      },
      Collection(_, node) { if (node.flow && node.range) brackets.push(node.range[0]); }
    });
  }
  const firstKey = (pos) => {
    let out = null;
    for (const d of docs) {
      visit(d, { Map(_, map) {
        const same = map.items.find((p) => p.key?.range?.[0] === pos);
        if (!same) return;
        const first = map.items.find((p) => p !== same && isScalar(p.key) && p.key.value === same.key.value);
        if (first) out = { pos: first.key.range[0], end: same.key.range[1] };
        return visit.BREAK;
      } });
    }
    return out;
  };
  return { quotes, brackets: brackets.sort((a, b) => a - b), firstKey };
}

const apply = (text, changes) => {
  let out = '', at = 0;
  for (const c of changes) { out += text.slice(at, c.from) + c.insert; at = c.to; }
  return out + text.slice(at);
};

/** The text with its spacing put right where only one way fits, and how many mistakes are left. */
export function fixSpacing(text) {
  const until = Date.now() + 10000, seen = new Set();
  for (;;) {
    const { mistakes, template } = check(text, 5000);
    const changes = [];
    for (const m of mistakes) {
      if (m.spacing && m.fixes.length === 1 && m.fixes[0].changes[0].from >= (changes.at(-1)?.to ?? 0)) changes.push(...m.fixes[0].changes);
    }
    seen.add(text);
    const next = apply(text, changes);
    if (!changes.length || seen.has(next) || Date.now() > until) return { text, left: mistakes.length, template };
    text = next;
  }
}

/** JSON text for what toJS() gives. Maps keep the order of their keys, and BigInts all their digits. */
function writeJson(value, inside = []) {
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'number' && !Number.isFinite(value)) return Number.isNaN(value) ? '".nan"' : value > 0 ? '".inf"' : '"-.inf"';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (inside.includes(value)) throw Error('An anchor in this file contains itself, which JSON can’t do');
  const deeper = [...inside, value], pad = '  '.repeat(deeper.length), end = '  '.repeat(inside.length);
  if (Array.isArray(value)) return value.length ? `[\n${value.map((v) => pad + writeJson(v, deeper)).join(',\n')}\n${end}]` : '[]';
  if (!(value instanceof Map)) return JSON.stringify(value);
  const name = (k) => JSON.stringify(typeof k === 'string' ? k : typeof k === 'object' && k !== null ? writeJson(k).replace(/\s*\n\s*/g, ' ') : String(k));
  return value.size ? `{\n${[...value].map(([k, v]) => `${pad}${name(k)}: ${writeJson(v, deeper)}`).join(',\n')}\n${end}}` : '{}';
}

/** YAML to JSON: { json, documents }, or { mistakes, template } when it can't be read. Several documents become a list. */
export function toJson(text) {
  const { mistakes, template } = check(text);
  if (template || mistakes.some((m) => m.stops)) return { mistakes: mistakes.filter((m) => m.stops), template };
  const docs = [].concat(parseAllDocuments(text, PARSE)).filter((d) => d.contents);
  if (!docs.length) return { documents: 0 };
  const values = docs.map((d) => d.toJS({ mapAsMap: true }));
  return { json: writeJson(docs.length > 1 ? values : values[0]) + '\n', documents: docs.length };
}

const JSON_COMMENTS = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/([^\n]*)|\/\*([^]*?)\*\/([ \t]*(?=\n|$))?/g;
// yes, no and on, among others, get quotes: older YAML readers take them for true and false.
const WRITE = { compat: 'yaml-1.1', lineWidth: 0 };

/**
 * JSON to YAML, with its comments. Null when it can't be read. `strict`: only what JSON allows; otherwise
 * also 'a' and names without quotes, in text that was laid out first ({a:1} would be one name in YAML).
 */
export function toYaml(text, strict = true) {
  const bare = text.replace(JSON_COMMENTS, (m, line, block) => (line === undefined && block === undefined ? m : ''));
  let value;
  if (strict) { try { value = JSON.parse(bare.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, (m) => (m === ',' ? '' : m))); } catch { return null; } }
  // JSON is YAML too, so this keeps the comments and writes numbers as they were (1.0, 12345678901234567890).
  const source = text.replace(JSON_COMMENTS, (m, line, block, last) => {
    if (line !== undefined) return ' #' + line;
    if (block === undefined) return m[0] === "'" ? `"${m.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"')}"` : m;
    return last === undefined ? ' ' : block.split('\n').map((l) => l.replace(/^\s*\*+(?=\s|$)/, '').trim()).filter(Boolean).map((l) => ' # ' + l).join('\n');
  });
  const doc = parseDocument(source, { ...PARSE, compat: 'yaml-1.1', merge: false });
  if (doc.errors.length || !doc.contents) return strict ? stringify(value, WRITE) : null;
  visit(doc, {
    Collection(_, node) { if (node.items.length) node.flow = false; },
    Scalar(_, node) { if (typeof node.value === 'string') node.type = undefined; },
    Pair(_, pair) { if (pair.value === null) return new Pair(pair.key, new Scalar(null)); }
  });
  return doc.toString(WRITE);
}
