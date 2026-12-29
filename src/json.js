// Tools for JSON: minify, sort keys, copy a value's path, and lists of objects to rows and back. They work on
// the text itself instead of going through JSON.parse, which would round long numbers, drop keys that are there
// twice and fail on the comments and trailing commas that settings files have.

const DEEPEST = 1000; // levels; more would run out of stack

/**
 * Reads JSON (also with comments and trailing commas) into { type, from, to, items }. An array's items are values,
 * an object's are { keyFrom, keyTo, value, … }. Throws an Error with `at`, a place in the text, for a mistake.
 */
export function parseJson(text) {
  let i = 0, comments = 0;
  const fail = (message, at = i) => { throw Object.assign(Error(message), { at }); };

  /** Skips blank space and comments; returns where each comment is. */
  function skip() {
    const seen = [];
    for (;;) {
      while (text[i] === ' ' || text[i] === '\n' || text[i] === '\t' || text[i] === '\r' || text[i] === '\uFEFF') i++;
      if (text[i] !== '/') break;
      const from = i;
      if (text[i + 1] === '/') { i = text.indexOf('\n', i); if (i < 0) i = text.length; } else if (text[i + 1] === '*') {
        i = text.indexOf('*/', i + 2) + 2;
        if (i < 2) fail('This comment is never closed', from);
      } else fail('A value or name can’t start with /');
      seen.push({ from, to: i });
    }
    comments += seen.length;
    return seen;
  }
  function string() {
    const from = i++;
    for (;; i++) {
      const c = text[i];
      if (c === undefined || c === '\n') fail('This text has no closing quote', from);
      if (c === '"') break;
      if (c < ' ') fail('A tab or other control character in text has to be written with a \\');
      if (c !== '\\') continue;
      if (!/^(?:["\\/bfnrt]|u[\da-fA-F]{4})/.test(text.slice(i + 1, i + 6))) fail('A \\ in text can’t be followed by this; write \\\\ for a backslash');
      i++;
    }
    i++;
  }
  function value(depth) {
    const from = i, c = text[i];
    if (depth > DEEPEST) fail('This is nested too deeply');
    if (c === '"') { string(); return { type: 'string', from, to: i }; }
    if (c === '{') return object(depth);
    if (c === '[') return array(depth);
    if (c === undefined) fail('The JSON ends before everything in it is closed');
    const word = /^[^\s,:[\]{}"/]+/.exec(text.slice(i, i + 400))?.[0];
    if (!word) fail(`A value should be here, not ${c}`);
    if (/^(?:true|false|null)$/.test(word)) { i += word.length; return { type: word === 'null' ? 'null' : 'boolean', from, to: i }; }
    if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(word)) fail(c === "'" ? 'JSON uses double quotes (")' : `${word.length > 30 ? 'This' : word} isn’t a JSON value; text needs double quotes`);
    i += word.length;
    return { type: 'number', from, to: i };
  }
  function array(depth) {
    const from = i++, items = [];
    skip();
    while (text[i] !== ']') {
      items.push(value(depth + 1));
      skip();
      if (text[i] === ',') { i++; skip(); } else if (text[i] !== ']') fail(text[i] === undefined ? 'The JSON ends before this [ is closed' : 'A comma or ] is missing before this', text[i] === undefined ? from : i);
    }
    return { type: 'array', from, to: ++i, items };
  }
  // Each member also has what sorting needs: it starts at `start` (its key, or the comments on the lines above
  // it), and `trail` is a comment after it on the same line. Both move with it.
  function object(depth) {
    const from = i++, items = [], first = i;
    const nextLine = (seen, after) => { // which comments are on the line of `after`, and which belong to what follows
      const n = seen.findIndex((c) => text.slice(after, c.from).includes('\n')), own = n < 0 ? seen : seen.slice(0, n);
      const ended = !own.length || text[i] === '}' || text.slice(own.at(-1).to, i).includes('\n');
      // A comment with an empty line under it is about more than what follows (a heading, say), so it stays.
      let start = i;
      for (let k = seen.length - 1; k >= (ended ? own.length : 0) && !/\n\s*\n/.test(text.slice(seen[k].to, start)); k--) start = seen[k].from;
      return { trail: ended ? own.at(-1)?.to ?? after : after, start };
    };
    let { start } = nextLine(skip(), first);
    while (text[i] !== '}') {
      const m = { start, keyFrom: i, comma: -1 };
      if (text[i] === undefined) fail('The JSON ends before this { is closed', from);
      if (text[i] !== '"') fail(/[\w$']/.test(text[i]) ? 'A name needs double quotes (")' : 'A name in double quotes should be here');
      string();
      m.keyTo = i;
      skip();
      if (text[i] !== ':') fail('A colon (:) is missing before this');
      i++;
      skip();
      m.value = value(depth + 1);
      const seen = skip();
      m.end = m.value.to;
      if (text[i] === ',') {
        if (seen.length) m.end = i; // a comment before the comma
        m.comma = i++;
        const after = i;
        ({ trail: m.trail, start } = nextLine(skip(), after));
        m.trailFrom = after;
      } else if (text[i] === '}') {
        m.trail = nextLine(seen, m.end).trail;
        m.trailFrom = m.end;
      } else fail(text[i] === undefined ? 'The JSON ends before this { is closed' : 'A comma or } is missing before this', text[i] === undefined ? from : i);
      items.push(m);
    }
    return { type: 'object', from, to: ++i, items };
  }

  skip();
  const root = value(0);
  skip();
  if (i < text.length) fail('There’s something after the end of the JSON');
  return Object.assign(root, { comments });
}

const keyOf = (text, m) => JSON.parse(text.slice(m.keyFrom, m.keyTo));

/** The JSON without blank space and comments. `comments`: how many were left out. */
export function minifyJson(text) {
  const root = parseJson(text), out = [];
  (function put(n) {
    if (!n.items) { out.push(text.slice(n.from, n.to)); return; }
    out.push(n.type === 'array' ? '[' : '{');
    n.items.forEach((m, k) => {
      if (k) out.push(',');
      if (m.value) out.push(text.slice(m.keyFrom, m.keyTo), ':');
      put(m.value ?? m);
    });
    out.push(n.type === 'array' ? ']' : '}');
  })(root);
  return { text: out.join(''), comments: root.comments };
}

/**
 * Alphabetical order, with item 2 before item 10. Words that differ only in case count as the same and stay in
 * the order they were in. English for a computer without a language (LANG=C): its own order puts Z before a,
 * and its name may not even be one that Intl accepts.
 */
const language = new Intl.Collator().resolvedOptions().locale;
export const byName = new Intl.Collator(/posix|^(?:c|und)\b/i.test(language) ? 'en' : language, { numeric: true, sensitivity: 'accent' });

/** The JSON with the names in every object in order. Only whole members move, so the layout stays. */
export function sortJsonKeys(text, descending = false) {
  const root = parseJson(text), way = descending ? -1 : 1;
  const show = (n) => {
    if (!n.items?.length) return text.slice(n.from, n.to);
    if (n.type === 'array') {
      let out = '', at = n.from;
      for (const m of n.items) { out += text.slice(at, m.from) + show(m); at = m.to; }
      return out + text.slice(at, n.to);
    }
    const { items } = n, order = items.map((m) => ({ m, key: keyOf(text, m) })).sort((a, b) => way * byName.compare(a.key, b.key));
    let out = text.slice(n.from, items[0].start);
    order.forEach(({ m }, k) => {
      const place = items[k]; // whose comma and blank space are used
      const trail = text.slice(m.trailFrom, m.trail);
      out += text.slice(m.start, m.value.from) + show(m.value) + text.slice(m.value.to, m.end);
      if (place.comma >= 0) out += (place.end === place.value.to ? text.slice(place.end, place.comma) : '') + ',';
      const gap = text.slice(place.trail, items[k + 1]?.start ?? n.to);
      out += trail + (/\/\/[^\n]*$/.test(trail) && !/^[ \t]*\n/.test(gap) ? '\n' : '') + gap;
    });
    return out;
  };
  return text.slice(0, root.from) + show(root) + text.slice(root.to);
}

const PLAIN_NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;

/**
 * The path of the name or value at `pos`, as JSONPath: $.servers[0].name. Only reads up to there, so a file
 * with a mistake further on, or half typed, has paths too.
 */
export function jsonPathAt(text, pos) {
  // At the indentation of a line, what that line starts with.
  const line = text.lastIndexOf('\n', pos - 1) + 1;
  if (!text.slice(line, pos).trim()) pos += /^[^\S\n]*/.exec(text.slice(pos))[0].length;
  const stack = []; // { list, key, next }
  const enter = () => { const top = stack.at(-1); if (top?.list && top.next !== null) { top.key = top.next; top.next = null; } };
  let i = 0;
  while (i < text.length && i <= pos) {
    const c = text[i];
    if (c === '"') {
      const from = i++;
      while (i < text.length && text[i] !== '"' && text[i] !== '\n') i += text[i] === '\\' ? 2 : 1;
      i++;
      enter();
      const top = stack.at(-1);
      if (!top || top.list || !top.name) continue;
      try { top.key = JSON.parse(text.slice(from, i)); } catch { top.key = text.slice(from + 1, i - 1); }
      top.name = false;
    } else if (c === '/' && text[i + 1] === '/') { const e = text.indexOf('\n', i); i = e < 0 ? text.length : e; } else if (c === '/' && text[i + 1] === '*') {
      const e = text.indexOf('*/', i + 2);
      i = e < 0 ? text.length : e + 2;
    } else if (c === '{' || c === '[') {
      enter();
      if (i++ < pos) stack.push(c === '[' ? { list: true, key: null, next: 0 } : { list: false, key: null, name: true });
    } else if (c === '}' || c === ']') { stack.pop(); i++; } else if (c === ',') {
      const top = stack.at(-1);
      if (i++ < pos && top) { if (top.list) top.next = (top.key ?? -1) + 1; else top.name = true; }
    } else { if (!/[\s:]/.test(c)) enter(); i++; }
  }
  return '$' + stack.filter((s) => s.key !== null).map(({ list, key }) => (list ? `[${key}]` : PLAIN_NAME.test(key) ? '.' + key
    : `['${JSON.stringify(key).slice(1, -1).replace(/\\"/g, '"').replace(/'/g, "\\'")}']`)).join('');
}

const MOST_CELLS = 3e6;

/**
 * Rows of cells for JSON, the names first. A list of objects gives a row for each; one object gives a row for
 * each name in it, or its list if that's all it has. Objects inside become columns such as address.city.
 */
export function jsonToRows(text) {
  let root = parseJson(text);
  const raw = (n) => text.slice(n.from, n.to);
  const cell = (n) => (n.type === 'string' ? JSON.parse(raw(n)) : n.type === 'null' ? '' : n.items ? minifyJson(raw(n)).text : raw(n));
  const flat = (n, row = new Map(), before = '') => {
    for (const m of n.items) {
      const name = before + keyOf(text, m);
      if (m.value.type === 'object' && m.value.items.length) flat(m.value, row, name + '.');
      else row.set(name, cell(m.value));
    }
    return row;
  };
  if (root.type === 'object' && root.items.length === 1 && root.items[0].value.type === 'array') root = root.items[0].value;
  if (!root.items) return [['value'], [cell(root)]];
  if (!root.items.length) return [];

  let list;
  if (root.type === 'object') {
    if (root.items.length < 2 || !root.items.every((m) => m.value.type === 'object')) return [['name', 'value'], ...flat(root)];
    // Objects by name: the names are the first column.
    list = root.items.map((m) => new Map([['name', keyOf(text, m)], ...[...flat(m.value)].map(([k, v]) => [k === 'name' ? 'name 2' : k, v])]));
  } else if (root.items.every((m) => m.type === 'array')) return root.items.map((m) => (m.items.length ? m.items.map(cell) : ['']));
  else list = root.items.map((m) => (m.type === 'object' ? flat(m) : new Map([['value', cell(m)]])));

  const names = [...new Set(list.flatMap((row) => [...row.keys()]))];
  if (!names.length) return [];
  if (names.length * list.length > MOST_CELLS) throw Object.assign(Error('This gives too many cells for a table'), { tooLarge: true });
  return [names, ...list.map((row) => names.map((k) => row.get(k) ?? ''))];
}

const NUMBER = /^-?(?:0|[1-9]\d{0,14})(?:\.\d{1,15})?$/; // longer ones would be rounded by what reads the file

/**
 * A list of objects for rows of cells, the first being the names. A column is numbers or true/false when all its
 * cells are; in any other, they stay text (007, a phone number, part numbers of which some are only digits).
 */
export function rowsToJson([head, ...rows]) {
  const cols = rows.reduce((n, r) => Math.max(n, r.length), head.length), used = new Set();
  const names = Array.from({ length: cols }, (_, c) => {
    const base = head[c]?.trim() || `Column ${c + 1}`;
    let name = base;
    for (let n = 2; used.has(name); n++) name = `${base} ${n}`;
    used.add(name);
    return JSON.stringify(name);
  });
  const bare = names.map((_, c) => {
    const cells = rows.map((r) => (r[c] ?? '').trim()).filter(Boolean);
    return cells.length > 0 && (cells.every((s) => NUMBER.test(s)) || cells.every((s) => s === 'true' || s === 'false'));
  });
  if (!rows.length) return '[]\n';
  return '[\n' + rows.map((r) => '  {\n' + names.map((name, c) => {
    const s = r[c] ?? '';
    return `    ${name}: ${bare[c] ? s.trim() || 'null' : JSON.stringify(s)}`;
  }).join(',\n') + '\n  }').join(',\n') + '\n]\n';
}
