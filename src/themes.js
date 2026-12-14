// Themes and Markdown appearance, both stored as editable JSON files in the
// app's config folder:  themes/<id>.json  and  markdown-style.json.
import * as P from './platform.js';

// Long names in JSON  ->  short CSS variable names used across the app.
const KEYS = {
  background: 'bg', panel: 'pn', chrome: 'ch', border: 'bd', text: 'tx', muted: 'mu',
  accent: 'ac', selection: 'sel', currentLine: 'cur',
  heading: 'h', keyword: 'k', string: 's', comment: 'c', number: 'n', variable: 'v', function: 'f'
};

export const builtinThemes = {
  dark: {
    name: 'Dark', dark: true,
    colors: {
      background: '#1b1d23', panel: '#16181d', chrome: '#22252c', border: '#2d313a', text: '#d7dae0', muted: '#8b93a1',
      accent: '#6cb6ff', selection: '#2a3446', currentLine: '#21242b',
      heading: '#6cb6ff', keyword: '#c792ea', string: '#a5d6a7', comment: '#7f8794', number: '#f2a65a', variable: '#f07178', function: '#82aaff'
    }
  },
  light: {
    name: 'Light', dark: false,
    colors: {
      background: '#ffffff', panel: '#f5f6f8', chrome: '#eceef2', border: '#d9dce2', text: '#1f2328', muted: '#5b6472',
      accent: '#0b62c4', selection: '#dbe8fb', currentLine: '#f3f6fb',
      heading: '#0b62c4', keyword: '#7c3aed', string: '#1a7f37', comment: '#6a737d', number: '#b35900', variable: '#b42318', function: '#0b62c4'
    }
  },
  forest: {
    name: 'Forest', dark: true,
    colors: {
      background: '#1d211e', panel: '#171a18', chrome: '#232824', border: '#323a34', text: '#dbe2dc', muted: '#8e9a91',
      accent: '#8fd19e', selection: '#2c3a30', currentLine: '#222824',
      heading: '#8fd19e', keyword: '#e0a8d8', string: '#d8c58a', comment: '#7c877f', number: '#f2a65a', variable: '#f0918b', function: '#9fc4f0'
    }
  }
};

/** id -> theme object; filled by loadThemes(). Built-ins until then. */
export let themes = { ...builtinThemes };
export let themesDir = '';

/** Reads every themes/*.json, writing the built-ins there first if missing. */
export async function loadThemes(configDir) {
  themesDir = P.join(configDir, 'themes');
  await P.makeDir(themesDir);
  const files = await P.listDir(themesDir);
  const have = new Set(files.map((f) => f.name.toLowerCase()));
  for (const [id, t] of Object.entries(builtinThemes)) {
    if (!have.has(id + '.json')) {
      await P.writeText(P.join(themesDir, id + '.json'), JSON.stringify(t, null, 2) + '\n');
      files.push({ name: id + '.json', path: P.join(themesDir, id + '.json') });
    }
  }
  const next = {};
  for (const f of files) {
    if (!/\.json$/i.test(f.name)) continue;
    const id = f.name.replace(/\.json$/i, '');
    try {
      const t = JSON.parse(await P.readText(f.path));
      if (!t.colors) throw new Error('missing "colors"');
      next[id] = { name: t.name || id, dark: t.dark !== false, colors: { ...builtinThemes[t.dark === false ? 'light' : 'dark'].colors, ...t.colors } };
    } catch (e) {
      console.warn('theme', f.name, e);
      themeErrors.push(`${f.name}: ${e.message}`);
    }
  }
  themes = Object.keys(next).length ? next : { ...builtinThemes };
  return themes;
}
export const themeErrors = [];

export const themePath = (id) => P.join(themesDir, id + '.json');

export function applyTheme(id) {
  const t = themes[id] || themes.dark || Object.values(themes)[0];
  const root = document.documentElement.style;
  for (const [long, short] of Object.entries(KEYS)) {
    const v = t.colors[long];
    if (v) { root.setProperty('--' + short, v); root.setProperty('--' + long, v); }
  }
  document.documentElement.dataset.theme = id;
  root.colorScheme = t.dark ? 'dark' : 'light';
}

// ------------------------------------------------------------------ Markdown style

// Element name in markdown-style.json  ->  CSS selector inside the Rendered view.
const MD_SELECTORS = {
  document: '.cm-content',
  h1: '.cm-lp-h1', h2: '.cm-lp-h2', h3: '.cm-lp-h3', h4: '.cm-lp-h4', h5: '.cm-lp-h5', h6: '.cm-lp-h6',
  bold: '.cm-lp-strong', italic: '.cm-lp-em', strikethrough: '.cm-lp-strike',
  inlineCode: '.cm-lp-code', codeBlock: '.cm-lp-pre', blockquote: '.cm-lp-quote',
  link: '.cm-lp-link, .cm-editor.cm-rendered .cm-lp-link *', bullet: '.cm-lp-bullet', taskDone: '.cm-lp-done',
  hr: '.cm-lp-hr', image: '.cm-lp-img',
  table: '.cm-lp-block table', tableHeader: '.cm-lp-block th', tableCell: '.cm-lp-block th, .cm-editor.cm-rendered .cm-lp-block td'
};

export const defaultMdStyle = {
  _help: 'How Markdown looks in Rendered mode. Each entry is a set of CSS properties. Colours can use theme variables such as var(--accent), var(--text), var(--muted), var(--border), var(--chrome), var(--heading). Save this file to apply it.',
  _elements: Object.keys(MD_SELECTORS).join(', '),
  document: { 'line-height': '1.7' },
  h1: { 'font-size': '2em', 'font-weight': '700', color: 'var(--text)', 'border-bottom': '1px solid var(--border)' },
  h2: { 'font-size': '1.5em', 'font-weight': '700', color: 'var(--text)' },
  h3: { 'font-size': '1.25em', 'font-weight': '700', color: 'var(--text)' },
  h4: { 'font-size': '1.1em', 'font-weight': '700', color: 'var(--text)' },
  h5: { 'font-weight': '700', color: 'var(--muted)' },
  h6: { 'font-weight': '700', color: 'var(--muted)' },
  bold: { 'font-weight': '700' },
  italic: { 'font-style': 'italic' },
  inlineCode: { background: 'var(--chrome)', color: 'var(--string)' },
  codeBlock: { background: 'var(--chrome)' },
  blockquote: { 'border-left': '3px solid var(--border)', background: 'var(--chrome)', color: 'var(--muted)' },
  link: { color: 'var(--accent)', 'text-decoration': 'underline' },
  bullet: { color: 'var(--muted)' },
  hr: { 'border-top': '2px solid var(--border)' },
  tableHeader: { background: 'var(--chrome)' },
  tableCell: { border: '1px solid var(--border)', padding: '6px 14px' }
};

export let mdStylePath = '';
let mdStyleEl;

export async function loadMdStyle(configDir) {
  mdStylePath = P.join(configDir, 'markdown-style.json');
  let style = defaultMdStyle;
  if (await P.exists(mdStylePath)) {
    try { style = JSON.parse(await P.readText(mdStylePath)); }
    catch (e) { themeErrors.push('markdown-style.json: ' + e.message); }
  } else {
    await P.writeText(mdStylePath, JSON.stringify(defaultMdStyle, null, 2) + '\n');
  }
  applyMdStyle(style);
}

const cssValue = (v) => String(v).replace(/[{}<>;]/g, '');
const cssProp = (p) => p.replace(/[^a-zA-Z-]/g, '');

export function applyMdStyle(style) {
  let css = '';
  for (const [el, props] of Object.entries(style)) {
    const sel = MD_SELECTORS[el];
    if (!sel || typeof props !== 'object') continue;
    const body = Object.entries(props).map(([k, v]) => `${cssProp(k)}: ${cssValue(v)} !important;`).join(' ');
    css += `.cm-editor.cm-rendered ${sel} { ${body} }\n`;
  }
  if (!mdStyleEl) { mdStyleEl = document.createElement('style'); mdStyleEl.id = 'md-style'; document.head.appendChild(mdStyleEl); }
  mdStyleEl.textContent = css;
}
