// The properties some Markdown files start with ("key: value" lines between two --- lines).
// Plain Markdown would read them as a rule and a big heading.
import { tags } from '@lezer/highlight';

const KEY = /^[\w-][\w -]*:(\s|$)/;
const FENCE = /^---[ \t]*$/;

/** Markdown parser extension: properties at the very top become one FrontMatter block. It ends
 *  at the closing ---, or at an empty line while that is still missing. */
export const frontMatter = {
  defineNodes: [{ name: 'FrontMatter', block: true, style: tags.comment }],
  parseBlock: [{
    name: 'FrontMatter',
    before: 'HorizontalRule',
    parse(cx, line) {
      if (cx.lineStart !== 0 || !FENCE.test(line.text) || !KEY.test(cx.peekLine())) return false;
      while (cx.nextLine() && line.text.trim()) {
        if (FENCE.test(line.text)) { cx.nextLine(); break; }
      }
      cx.addElement(cx.elt('FrontMatter', 0, cx.prevLineEnd()));
      return true;
    }
  }]
};

/** The text without its properties, for printing and export. */
export function withoutProperties(text) {
  const m = /^\uFEFF?---[ \t]*\r?\n((?:.*\S.*\r?\n)*?)---[ \t]*(?:\r?\n|$)/.exec(text);
  return m && KEY.test(m[1]) ? text.slice(m[0].length) : text;
}
