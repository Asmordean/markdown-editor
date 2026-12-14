// Builds the side panel's Outline (Markdown headings) or Symbols (code functions).
import { syntaxTree, ensureSyntaxTree } from '@codemirror/language';

/** Returns [{ level, text, from }] for the state's document. */
export function buildOutline(state, lang) {
  if (lang === 'md') return markdownHeadings(state);
  return codeSymbols(state.doc, lang);
}

function markdownHeadings(state) {
  const tree = ensureSyntaxTree(state, state.doc.length, 150) || syntaxTree(state);
  const out = [];
  tree.iterate({
    enter(n) {
      const m = /^(ATX|Setext)Heading(\d)$/.exec(n.name);
      if (!m) return n.name === 'Document' || n.name === 'Blockquote' || n.name === 'ListItem' || /List$/.test(n.name) ? undefined : false;
      const raw = state.doc.sliceString(n.from, n.to).split('\n')[0];
      const text = raw.replace(/^\s*#{1,6}\s*/, '').replace(/\s+#+\s*$/, '')
        .replace(/[*_`~]/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim();
      out.push({ level: +m[2], text: text || '(untitled)', from: n.from });
      return false;
    }
  });
  return out;
}

const patterns = {
  js: [
    /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,
    /^\s*(?:export\s+)?(?:default\s+)?class\s+([A-Za-z_$][\w$]*)/,
    /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/,
    /^\s{2,}(?:static\s+)?(?:async\s+)?(?!if\b|for\b|while\b|switch\b|catch\b|return\b)([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/
  ],
  php: [
    /^\s*(?:abstract\s+|final\s+)?(?:class|interface|trait|enum)\s+([A-Za-z_]\w*)/,
    /^\s*(?:(?:public|private|protected|static|abstract|final)\s+)*function\s+&?\s*([A-Za-z_]\w*)/
  ],
  sh: [
    /^\s*function\s+([A-Za-z_][\w-]*)/,
    /^\s*([A-Za-z_][\w-]*)\s*\(\)\s*\{?/
  ]
};
patterns.ts = patterns.js;

function codeSymbols(doc, lang) {
  const pats = patterns[lang];
  if (!pats) return [];
  const out = [];
  const max = Math.min(doc.lines, 50000);
  for (let i = 1; i <= max; i++) {
    const line = doc.line(i);
    const text = line.text;
    if (text.length > 400) continue;
    for (let p = 0; p < pats.length; p++) {
      const m = pats[p].exec(text);
      if (m) {
        const isClass = /\bclass\b|\binterface\b|\btrait\b|\benum\b/.test(text.slice(0, m.index + m[0].length));
        const indent = /^\s*/.exec(text)[0].length;
        out.push({ level: isClass ? 1 : indent > 0 ? 2 : 1, text: m[1] + (isClass ? '' : '()'), from: line.from });
        break;
      }
    }
  }
  return out;
}
