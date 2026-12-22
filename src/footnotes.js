// Footnotes: "text[^1]" and, anywhere in the note, "[^1]: what it says", with more paragraphs
// indented by four spaces. This is what the editor's Markdown parser needs for them; print,
// HTML, Word and canvas cards read them with the markdown-it-footnote plugin.
import { tags } from '@lezer/highlight';

const REF = /^\[\^([^\s[\]]+)\]/;
const DEF = /^\[\^([^\s[\]]+)\]:/;
const startsNote = (line) => line.next === 91 && line.indent < line.baseIndent + 4 && DEF.exec(line.text.slice(line.pos));

/** Markdown parser extension: FootnoteRef, and FootnoteDefinition holding a FootnoteMark and blocks. */
export const footnotes = {
  defineNodes: [
    { name: 'FootnoteRef', style: tags.link },
    { name: 'FootnoteMark', style: tags.processingInstruction },
    {
      name: 'FootnoteDefinition',
      block: true,
      composite(cx, line, width) {
        if (line.next >= 0 && line.indent < line.baseIndent + width) return false;
        line.moveBaseColumn(line.baseIndent + width);
        return true;
      }
    }
  ],
  parseBlock: [{
    name: 'FootnoteDefinition',
    before: 'Blockquote',
    parse(cx, line) {
      const m = startsNote(line);
      if (!m) return false;
      const from = cx.lineStart + line.pos;
      cx.startComposite('FootnoteDefinition', line.pos, 4);
      cx.addElement(cx.elt('FootnoteMark', from, from + m[0].length));
      line.moveBase(line.pos + m[0].length + (/[ \t]/.test(line.text[line.pos + m[0].length] || '') ? 1 : 0));
      return null;
    },
    endLeaf: (cx, line) => !!startsNote(line)
  }],
  parseInline: [{
    name: 'FootnoteRef',
    before: 'Link',
    parse(cx, next, pos) {
      if (next !== 91 || cx.char(pos + 1) !== 94) return -1;
      const m = REF.exec(cx.slice(pos, cx.end));
      // "[^1](address)" is a link.
      if (!m || cx.char(pos + m[0].length) === 40) return -1;
      return cx.addElement(cx.elt('FootnoteRef', pos, pos + m[0].length));
    }
  }]
};

/** The label in "[^label]" or "[^label]:". */
export const footnoteLabel = (text) => REF.exec(text)?.[1] || '';

/** For markdown-it: numbers without brackets, as most tools show them. */
export function plainNumbers(md) {
  md.renderer.rules.footnote_caption = (tokens, i) => String(tokens[i].meta.id + 1);
}
