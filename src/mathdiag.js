// Math (KaTeX) and diagrams (Mermaid). Both libraries are loaded the first time a
// note uses them, so ForgePad starts as fast as before.
import DOMPurify from 'dompurify';

let katex = null, katexLoading = null;
export function loadKatex() {
  if (katex) return Promise.resolve(katex);
  katexLoading ??= Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(([m]) => (katex = m.default || m));
  return katexLoading;
}

const mathCache = new Map();
/** KaTeX HTML for `tex`, or null until KaTeX has loaded. Errors come back as a red-free message. */
export function mathHtml(tex, display) {
  if (!katex) return null;
  const key = (display ? 'D' : 'I') + tex;
  let h = mathCache.get(key);
  if (h == null) {
    try {
      h = katex.renderToString(tex, { displayMode: display, throwOnError: true, strict: 'ignore', trust: false, output: 'htmlAndMathml' });
    } catch (e) {
      const msg = String(e.message || e).replace(/^KaTeX parse error: /, '');
      h = `<span class="math-err" title="${msg.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))}">⚠ ${tex.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</span>`;
    }
    if (mathCache.size > 500) mathCache.delete(mathCache.keys().next().value);
    mathCache.set(key, h);
  }
  return h;
}

let mermaid = null, mermaidLoading = null, mermaidTheme = '';
function loadMermaid() {
  mermaidLoading ??= import('mermaid').then((m) => (mermaid = m.default || m));
  return mermaidLoading;
}
const svgCache = new Map();
let seq = 0;

const isDark = () => document.documentElement.style.colorScheme !== 'light';

/** SVG for a Mermaid diagram (themed to match the app unless `light`). Rejects with the error text. */
export async function mermaidSvg(code, light = false) {
  const theme = light || !isDark() ? 'default' : 'dark';
  const key = theme + '\n' + code;
  if (svgCache.has(key)) return svgCache.get(key);
  await loadMermaid();
  if (mermaidTheme !== theme) {
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme });
    mermaidTheme = theme;
  }
  const { svg } = await mermaid.render('fp-mmd-' + ++seq, code);
  // Strict mode already escapes labels; this also drops anything active in the SVG.
  const clean = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true, html: true }, ADD_TAGS: ['foreignObject'], FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'a'] });
  if (svgCache.size > 100) svgCache.delete(svgCache.keys().next().value);
  svgCache.set(key, clean);
  return clean;
}

/** Inline $…$ (not "$ 5", not "$5 and $6"): the text between, or null. */
export const INLINE_MATH = /(?<![\\$\w])\$(?=[^\s$])((?:\\\$|[^$\n])+?)(?<=[^\s\\])\$(?![\w$])/g;

/**
 * markdown-it plugin: $…$ becomes <span class="math-i">, a paragraph of $$…$$ (no blank
 * lines inside) becomes <div class="math-d">, both holding the escaped TeX. finishHtml()
 * draws them. Keeps * and _ inside math from turning into emphasis.
 */
export function mathPlugin(md) {
  md.inline.ruler.before('escape', 'math_inline', (state, silent) => {
    if (state.src[state.pos] !== '$') return false;
    const re = new RegExp(INLINE_MATH.source, 'y');
    re.lastIndex = state.pos;
    const prev = state.src[state.pos - 1];
    if (prev && /[\\$\w]/.test(prev)) return false;
    const m = re.exec(state.src);
    if (!m) return false;
    if (!silent) { const t = state.push('math_inline', 'span', 0); t.content = m[1]; }
    state.pos += m[0].length;
    return true;
  });
  md.block.ruler.before('paragraph', 'math_block', (state, start, end, silent) => {
    const first = state.src.slice(state.bMarks[start] + state.tShift[start], state.eMarks[start]);
    if (!first.startsWith('$$')) return false;
    let line = start, text = first.slice(2);
    let closed = /\$\$\s*$/.test(text) && text.trim().length > 0;
    if (closed) text = text.replace(/\$\$\s*$/, '');
    while (!closed && ++line < end) {
      const l = state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line]);
      if (!l.trim()) return false; // blank line: not math
      if (/\$\$\s*$/.test(l)) { text += '\n' + l.replace(/\$\$\s*$/, ''); closed = true; }
      else text += '\n' + l;
    }
    if (!closed) return false;
    if (silent) return true;
    const t = state.push('math_block', 'div', 0);
    t.content = text.trim();
    t.map = [start, line + 1];
    state.line = line + 1;
    return true;
  });
  const e = md.utils.escapeHtml;
  md.renderer.rules.math_inline = (tokens, i) => `<span class="math-i">${e(tokens[i].content)}</span>`;
  md.renderer.rules.math_block = (tokens, i) => `<div class="math-d">${e(tokens[i].content)}</div>\n`;
}

/**
 * Draws math and Mermaid in rendered HTML (print, export, canvas cards): the spans
 * and divs from mathPlugin, and ```math / ```mermaid code blocks. `light` = paper colours.
 */
export async function finishHtml(root, { light = true } = {}) {
  const math = root.querySelectorAll('.math-i, .math-d, pre > code.language-math');
  if (math.length) await loadKatex();
  for (const el of math) {
    const display = !el.classList.contains('math-i');
    const div = document.createElement(display ? 'div' : 'span');
    div.className = display ? 'math-block' : 'math-inline';
    div.innerHTML = mathHtml(el.textContent.trim(), display);
    (el.tagName === 'CODE' ? el.parentElement : el).replaceWith(div);
  }
  for (const code of root.querySelectorAll('pre > code.language-mermaid')) {
    const div = document.createElement('div');
    div.className = 'mermaid-block';
    try { div.innerHTML = await mermaidSvg(code.textContent, light); } catch (e) { div.textContent = 'Diagram error: ' + (e.message || e); }
    code.parentElement.replaceWith(div);
  }
}
