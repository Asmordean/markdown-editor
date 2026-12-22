// HTML inside a note, for Rendered mode, drawn tables and canvas cards: the simple tags people
// write in Markdown (<br>, <sub>, <kbd>, <img width>...) and whole blocks such as
// <div align="center">. Only what's listed here is drawn; anything else stays as source.
import DOMPurify from 'dompurify';

/** Tags around text, and the class their text gets in the editor. */
export const TEXT_TAGS = {
  sub: 'cm-lp-sub', sup: 'cm-lp-sup', kbd: 'cm-lp-kbd', mark: 'cm-lp-hl', u: 'cm-lp-u', ins: 'cm-lp-u', small: 'cm-lp-small',
  b: 'cm-lp-strong', strong: 'cm-lp-strong', i: 'cm-lp-em', em: 'cm-lp-em', s: 'cm-lp-strike', del: 'cm-lp-strike', strike: 'cm-lp-strike', a: 'cm-lp-link'
};

/** "<sub>" → { name: 'sub', close: false }; null when it isn't one tag. */
export function tagOf(raw) {
  const m = /^<(\/?)([a-z][a-z0-9-]*)(?=[\s/>])[^]*>$/i.exec(raw);
  return m && { name: m[2].toLowerCase(), close: !!m[1] };
}

// Nothing in a document made this way loads or runs.
const inert = (html) => new DOMParser().parseFromString(html, 'text/html').body;
const measure = (v) => (/^\d+(\.\d+)?(px)?$/.test(v || '') ? parseFloat(v) + 'px' : /^\d+(\.\d+)?%$/.test(v || '') ? v : '');
export const pictureOf = (el) => ({
  src: el.getAttribute('src') || '', alt: el.getAttribute('alt') || '', title: el.getAttribute('title') || '',
  width: measure(el.getAttribute('width')) || measure(el.style.width), height: measure(el.getAttribute('height')) || measure(el.style.height)
});

/** What an <img …> tag shows: { src, alt, title, width, height }, or null. */
export function imgTag(raw) {
  if (tagOf(raw)?.name !== 'img') return null;
  const el = inert(raw).querySelector('img');
  return el?.getAttribute('src') ? pictureOf(el) : null;
}
/** Where an <a href="…"> tag goes. */
export const hrefOf = (raw) => inert(raw).querySelector('a')?.getAttribute('href') || '';

export const sizeStyle = (p) => (p.width ? `width:${p.width};` : '') + (p.height ? `height:${p.height};` : '');

const BLOCK_TAGS = ['div', 'p', 'span', 'center', 'br', 'hr', 'img', 'figure', 'figcaption', 'picture', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'blockquote', 'pre', 'code', 'details', 'summary', 'section', 'article', 'header', 'footer', 'q', 'cite', 'abbr', ...Object.keys(TEXT_TAGS)];
// No style, class, id or event handlers: a note can't restyle the app or cover it.
const BLOCK_ATTRS = ['href', 'src', 'alt', 'title', 'width', 'height', 'align', 'valign', 'colspan', 'rowspan', 'open', 'start'];
const VOID = /^(br|hr|img)$/;
const OPTIONAL = /^(p|li|dt|dd|tr|td|th|thead|tbody|tfoot)$/; // may go without a closing tag

/**
 * A block of HTML made safe to draw, or '' to leave it as source: when it has other tags, a tag
 * opened here is closed further on in the note, or there would be nothing to see. `picture` gives
 * the HTML for each picture, which the note may or may not show.
 */
export function blockHtml(raw, picture) {
  const text = raw.replace(/<!--[^]*?-->/g, ''), open = [];
  for (const m of text.matchAll(/<(\/?)([a-z][a-z0-9-]*)(?=[\s/>])(?:"[^"]*"|'[^']*'|[^"'>])*>/gi)) {
    const name = m[2].toLowerCase();
    if (!BLOCK_TAGS.includes(name)) return '';
    if (VOID.test(name) || OPTIONAL.test(name)) continue;
    if (!m[1]) open.push(name);
    else if (open.pop() !== name) return '';
  }
  if (open.length) return '';
  const body = inert(text);
  const sizes = [...body.querySelectorAll('img')].map(pictureOf);
  const clean = inert(DOMPurify.sanitize(body.innerHTML, { ALLOWED_TAGS: BLOCK_TAGS, ALLOWED_ATTR: BLOCK_ATTRS, ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false }));
  const pictures = [...clean.querySelectorAll('img')];
  if (!clean.textContent.trim() && !pictures.length && !clean.querySelector('hr')) return '';
  pictures.forEach((i, k) => {
    const box = i.ownerDocument.createElement('span'), p = { ...sizes[k], src: i.getAttribute('src') || '' };
    box.innerHTML = p.src ? picture(p) : '';
    i.replaceWith(...box.childNodes);
  });
  return clean.innerHTML;
}

/**
 * The same tags for markdown-it, which otherwise shows a note's HTML as text. They come out
 * without attributes; an <img> becomes a picture like any other.
 */
export function htmlTags(md) {
  md.inline.ruler.before('autolink', 'html_tags', (state, silent) => {
    if (state.src[state.pos] !== '<') return false;
    const raw = /^<\/?[a-z][a-z0-9-]*(?=[\s/>])(?:"[^"]*"|'[^']*'|[^"'<>])*>/i.exec(state.src.slice(state.pos, state.pos + 2000))?.[0];
    const tag = raw && tagOf(raw);
    if (!tag || tag.name === 'a' || !(TEXT_TAGS[tag.name] || tag.name === 'img')) return false;
    const p = tag.name === 'img' && imgTag(raw);
    if (tag.name === 'img' && !p) return false;
    if (!silent && p) {
      const t = state.push('image', 'img', 0);
      t.attrs = [['src', p.src], ['alt', '']];
      if (p.title) t.attrs.push(['title', p.title]);
      t.meta = p;
      t.content = p.alt;
      t.children = [];
      state.md.inline.parse(p.alt.replace(/[\\`*_[\]<>&!$^~]/g, '\\$&'), state.md, state.env, t.children);
    } else if (!silent) state.push('html_inline', '', 0).content = `<${tag.close ? '/' : ''}${tag.name}>`;
    state.pos += raw.length;
    return true;
  });
}
