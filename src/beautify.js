// Format › Beautify: lays a whole file out again, by its language. Prettier does most languages and
// sql-formatter does SQL; each is loaded the first time it's needed. Nothing here runs the file or reads
// a configuration, so a file from someone else is only ever parsed.

const estree = () => import('prettier/plugins/estree');
const babel = () => import('prettier/plugins/babel');
const typescript = () => import('prettier/plugins/typescript');
const postcss = () => import('prettier/plugins/postcss');
const html = () => import('prettier/plugins/html');
const yaml = () => import('prettier/plugins/yaml');
const web = [html, babel, estree, postcss];

const prettier = (parser, plugins, options = {}) => async (text) => {
  const { source = text, indent, ...rest } = options;
  const [{ format }, ...loaded] = await Promise.all([import('prettier/standalone'), ...plugins.map((load) => load())]);
  return format(source, { parser, plugins: loaded.map((m) => m.default ?? m), ...style(text, indent), ...rest });
};
const sql = (language) => async (text) => {
  const { format } = await import('sql-formatter');
  const { tabWidth, useTabs } = style(text);
  return format(text, { language, tabWidth, useTabs }) + '\n';
};

// Prettier keeps a short object on one line, so a file that is all one line would stay like that. A line
// break after each { opens them; lists of plain values still stay together.
const JSON_BRACES = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/.*|\/\*[^]*?\*\/|\{(?!\s*\})/g;
const json = (text) => {
  const source = text.replace(JSON_BRACES, (m) => (m === '{' ? '{\n' : m));
  // For a mistake, the file as it is, so that the message has the right line.
  return prettier('json', [babel, estree], { source })(text).catch(() => prettier('json', [babel, estree])(text));
};

// Prettier writes *this* as _this_. In a note that would also change math such as $x^*$, which it doesn't
// know, so the marks stay as they were typed.
async function markdown() {
  const { default: md } = await import('prettier/plugins/markdown'), { mdast } = md.printers;
  const print = (path, options, child) => {
    const { type, position } = path.node;
    if (type !== 'emphasis' && type !== 'strong') return mdast.print(path, options, child);
    const at = position.start.offset, mark = options.originalText.slice(at, at + (type === 'strong' ? 2 : 1));
    return [mark, ...path.map(child, 'children'), mark];
  };
  return { ...md, printers: { ...md.printers, mdast: { ...mdast, print } } };
}

// By language id (languages.js).
const FORMATTERS = {
  md: prettier('markdown', [markdown, yaml], { embeddedLanguageFormatting: 'off' }),
  js: prettier('babel', [babel, estree]),
  ts: prettier('typescript', [typescript, estree]),
  // Without a version it looks for a composer.json on the disk, which it can't do here. An old one keeps it
  // from adding commas that only newer PHP can read.
  php: prettier('php', [() => import('@prettier/plugin-php/standalone')], { phpVersion: '7.0', indent: 4 }),
  'x:JSON': json,
  'x:JSON-LD': json,
  'x:CSS': prettier('css', [postcss]),
  'x:SCSS': prettier('scss', [postcss]),
  'x:LESS': prettier('less', [postcss]),
  'x:HTML': prettier('html', web),
  'x:Vue': prettier('vue', [...web, typescript]),
  'x:XML': prettier('xml', [() => import('@prettier/plugin-xml')], { xmlWhitespaceSensitivity: 'preserve' }),
  'x:YAML': prettier('yaml', [yaml]),
  'x:SQL': sql('sql'),
  'x:MySQL': sql('mysql'),
  'x:MariaDB SQL': sql('mariadb'),
  'x:PostgreSQL': sql('postgresql'),
  'x:SQLite': sql('sqlite'),
  'x:MS SQL': sql('transactsql'),
  'x:PLSQL': sql('plsql')
};

export const canBeautify = (lang) => Object.hasOwn(FORMATTERS, lang ?? '');

/** The indentation and quotes a file already uses, so that beautifying it doesn't change them. */
function style(text, usual = 2) {
  let tabs = 0, spaces = 0, before = 0;
  const steps = {};
  for (const line of text.split('\n', 5000)) {
    if (!line.trim()) continue;
    if (line[0] === '\t') { tabs++; before = 0; continue; }
    const n = line.length - line.trimStart().length;
    if (n) spaces++;
    // 1 is a comment's " *", and 3 or more than 4 is mostly text lined up with something.
    if (n - before === 2 || n - before === 4) steps[n - before] = (steps[n - before] || 0) + 1;
    before = n;
  }
  const single = text.split("'").length, double = text.split('"').length;
  const useTabs = tabs > spaces, two = steps[2] || 0, four = steps[4] || 0;
  return { useTabs, tabWidth: useTabs || four > two ? 4 : two ? 2 : usual, singleQuote: single > double };
}

const SPACE = /\s/;
const LOOK = 60, SURE = 6; // how far to look for where two texts meet again, and how many characters must match

/** How far from i and j the next line is that both texts have, or null. */
function nextSameLine(a, b, i, j) {
  const near = b.slice(j, j + 20000);
  let at = a.indexOf('\n', i);
  for (let n = 0; n < 200 && at >= 0; n++) {
    const end = a.indexOf('\n', at + 1), line = a.slice(at + 1, end < 0 ? a.length : end), text = line.trim();
    const found = text.length >= 12 ? near.indexOf(text) : -1;
    if (found >= 0) return [at + 1 + line.indexOf(text) - i, found];
    at = end;
  }
  return null;
}

/**
 * What to change in `a` to get `b`, in one pass. A general diff gives up on a large file that changes all
 * over and replaces everything, which loses the caret and folds. Here nearly all changes are blank space.
 */
export function changesBetween(a, b) {
  const out = [];
  const add = (from, to, insert) => {
    const last = out.at(-1);
    if (last?.to === from) { last.to = to; last.insert += insert; } else out.push({ from, to, insert });
  };
  const run = (s, i) => { while (i < s.length && SPACE.test(s[i])) i++; return i; };
  const meets = (i, j) => {
    for (let n = 0; n < SURE; n++, i++, j++) {
      i = run(a, i); j = run(b, j);
      if (i >= a.length || j >= b.length) return i >= a.length && j >= b.length;
      if (a[i] !== b[j]) return false;
    }
    return true;
  };
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    const i2 = run(a, i), j2 = run(b, j);
    if (i2 > i || j2 > j) {
      if (a.slice(i, i2) !== b.slice(j, j2)) add(i, i2, b.slice(j, j2));
      i = i2; j = j2;
    } else if (a[i] === b[j]) { i++; j++; } else {
      let skip = null;
      for (let sum = 1; sum <= LOOK && !skip; sum++) {
        for (let x = 0; x <= sum && !skip; x++) if (i + x <= a.length && j + sum - x <= b.length && meets(i + x, j + sum - x)) skip = [x, sum - x];
      }
      const [x, y] = skip || nextSameLine(a, b, i, j) || [a.length - i, b.length - j];
      add(i, i + x, b.slice(j, j + y));
      i += x; j += y;
    }
  }
  return out;
}

/** The whole text, laid out again. Throws as beautify() does. */
export const laidOut = (text, lang) => FORMATTERS[lang](text);

/** The changes that beautify `text`. Throws when the file has a mistake that keeps it from being read. */
export const beautify = async (text, lang) => changesBetween(text, await FORMATTERS[lang](text));

/** Where and what the mistake in an error from beautify() is: { line, column, message }, or null if it isn't about the text. */
export function mistakeIn(error, text) {
  let { line, column } = error?.loc?.start ?? {};
  let message = String(error?.message ?? error).split('\n')[0];
  const place = / at line (\d+) column (\d+)/.exec(message); // sql-formatter only says it in words
  if (place) [line, column] = [Number(place[1]), Number(place[2])];
  if (!error?.loc && !place) return null;
  if (!line || !column) { // plugin-xml, when the file stops too early
    const lines = text.split('\n');
    return { line: lines.length, column: lines.at(-1).length + 1, message: 'The file ends before everything in it is closed' };
  }
  message = message.replace(/\s*\(\d+:\d+\)$/, '').replace(/^CssSyntaxError: |^Parse Error : (syntax error, )?/, '')
    .replace(/ (at|on) line \d+( column \d+)?\.?$/, '').replace(/ For more info see \S+$/, '').replace(/\.$/, '');
  return { line, column, message: message[0].toUpperCase() + message.slice(1) };
}
