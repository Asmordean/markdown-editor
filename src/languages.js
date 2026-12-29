// Picks a CodeMirror language from a file name. The five core languages load
// eagerly; anything else is matched against @codemirror/language-data and
// loaded on demand, so unknown files still get highlighting when possible.
import { StreamLanguage, LanguageDescription } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { extended } from './extended.js';
import { footnotes } from './footnotes.js';
import { javascript } from '@codemirror/lang-javascript';
import { php } from '@codemirror/lang-php';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { languages as extraLanguages } from '@codemirror/language-data';
import { frontMatter } from './frontmatter.js';
import { yamlCheck } from './yamlcheck.js';

export const core = {
  md: { name: 'Markdown', load: () => markdown({ base: markdownLanguage, codeLanguages: extraLanguages, extensions: [frontMatter, footnotes, extended] }) },
  txt: { name: 'Plain text', load: () => [] },
  js: { name: 'JavaScript', load: () => javascript({ jsx: true }) },
  ts: { name: 'TypeScript', load: () => javascript({ typescript: true, jsx: true }) },
  php: { name: 'PHP', load: () => php() },
  sh: { name: 'Shell', load: () => StreamLanguage.define(shell) },
  hex: { name: 'Binary (hex view)', load: () => StreamLanguage.define(hexMode) },
  // JSON Canvas board; its Source mode is the JSON.
  canvas: { name: 'Canvas', load: () => LanguageDescription.matchFilename(extraLanguages, 'x.json')?.load() ?? [] }
};

// Colours the hex view: offset | hex bytes | text.
const hexMode = {
  name: 'hex',
  token(stream) {
    const col = stream.column();
    if (col === 0 && stream.match(/^[0-9A-F]{8}/)) return 'meta';
    if (col < 60) {
      if (stream.eatSpace()) return null;
      if (stream.match(/^00(?=\s)/)) return 'comment';
      if (stream.match(/^[0-9A-F]{2}/)) return 'number';
      stream.next();
      return null;
    }
    stream.skipToEnd();
    return 'string';
  }
};

const extMap = {
  md: 'md', markdown: 'md', mdown: 'md', mkd: 'md', mdx: 'md',
  txt: 'txt', log: 'txt', text: 'txt',
  js: 'js', mjs: 'js', cjs: 'js', jsx: 'js',
  ts: 'ts', tsx: 'ts', mts: 'ts',
  php: 'php', phtml: 'php', php3: 'php', php4: 'php', php5: 'php',
  sh: 'sh', bash: 'sh', zsh: 'sh', ksh: 'sh',
  canvas: 'canvas'
};

/** Language id for a file name. Untitled tabs default to Markdown. */
export function detect(name) {
  if (!name) return 'md';
  const base = name.toLowerCase();
  if (base === '.bashrc' || base === '.zshrc' || base === '.profile' || base === 'pkgbuild') return 'sh';
  const dot = base.lastIndexOf('.');
  if (dot < 0) return 'txt';
  const ext = base.slice(dot + 1);
  if (extMap[ext]) return extMap[ext];
  const d = LanguageDescription.matchFilename(extraLanguages, name);
  return d ? 'x:' + d.name : 'txt';
}

export function displayName(id) {
  if (core[id]) return core[id].name;
  if (id.startsWith('x:')) return id.slice(2);
  return 'Plain text';
}

/** Resolves to a CodeMirror extension for the language id. */
export async function load(id) {
  if (core[id]) return core[id].load();
  if (id.startsWith('x:')) {
    const d = extraLanguages.find((l) => l.name === id.slice(2));
    const support = d && (d.support || (await d.load()));
    if (d) return isYaml(id) ? [support, yamlCheck] : support;
  }
  return [];
}

/** Extra languages offered in the Language menu, beyond the core ones, and those under its Other…. */
export const menuExtras = ['CSS', 'HTML', 'JSON', 'Python', 'SQL', 'XML', 'YAML'];
export const menuOthers = ['C++', 'Dockerfile', 'Go', 'Java', 'PowerShell', 'Rust', 'TOML'];

export const isMarkdown = (id) => id === 'md';
export const isYaml = (id) => id === 'x:YAML';
export const isCanvas = (id) => id === 'canvas';
/** Languages with a Rendered mode (Markdown, and the Canvas board). */
export const hasRendered = (id) => id === 'md' || id === 'canvas';
