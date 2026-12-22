// A deliberately small Markdown subset for the administrator's server notes:
// # ## ### headings, **bold**, __underline__, *italic* / _italic_, bulleted and
// numbered lists. Everything is HTML-escaped first and the only tags in the
// output are the ones written here (no attributes from the text, no links, no
// raw HTML), so the result is safe to assign to innerHTML.
import { esc } from './ui.js';

// An emphasis marker only counts outside words, so snake_case, __init__.py
// paths inside words and "2*3*4" stay as written.
const WORD = '[\\p{L}\\p{N}]';
const span = (mark, width) => new RegExp(
  `(?<!${WORD}|${mark})${mark}{${width}}(?![\\s${mark}])(.+?)(?<![\\s${mark}])${mark}{${width}}(?!${WORD}|${mark})`, 'gu');

const RULES = [
  [span('\\*', 3), '<strong><em>$1</em></strong>'],
  [span('\\*', 2), '<strong>$1</strong>'],
  [span('_', 2), '<u>$1</u>'],
  [span('\\*', 1), '<em>$1</em>'],
  [span('_', 1), '<em>$1</em>'],
];

/** One line of text: escapes HTML, then applies the emphasis markers. */
function inline(text) {
  const literals = [];
  // "\*" and friends: keep the character itself out of reach of the rules.
  const held = text.replace(/\\([\\*_#.-])/g, (_, c) => `\u0000${literals.push(c) - 1}\u0000`);
  return RULES.reduce((html, [re, to]) => html.replace(re, to), esc(held))
    .replace(/\u0000(\d+)\u0000/g, (_, i) => literals[i]);
}

export function renderMarkdown(source) {
  const out = [];
  const lists = []; // open lists, outermost first: { tag, indent }
  let paragraph = [];

  const endParagraph = () => {
    if (paragraph.length) out.push(`<p>${paragraph.join('<br>')}</p>`);
    paragraph = [];
  };
  const endList = () => out.push(`</li></${lists.pop().tag}>`);
  const endBlocks = () => {
    endParagraph();
    while (lists.length) endList();
  };

  for (const line of String(source ?? '').replaceAll('\u0000', '').split(/\r?\n/)) {
    const heading = /^ {0,3}(#{1,3})\s+(.*)$/.exec(line);
    const item = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line);

    if (heading) {
      endBlocks();
      // Real levels start at h3: the page's own title is the h1.
      const level = heading[1].length;
      out.push(`<h${level + 2} class="md-h${level}">${inline(heading[2].trim())}</h${level + 2}>`);
    } else if (item) {
      endParagraph();
      const indent = item[1].length;
      const tag = /^\d/.test(item[2]) ? 'ol' : 'ul';
      while (lists.length && indent < lists.at(-1).indent) endList();
      let top = lists.at(-1);
      if (top && indent === top.indent && tag !== top.tag) { endList(); top = lists.at(-1); }
      if (top && indent <= top.indent) {
        out.push('</li>');
      } else {
        const start = tag === 'ol' ? parseInt(item[2], 10) : 1;
        out.push(start === 1 ? `<${tag}>` : `<${tag} start="${start}">`);
        lists.push({ tag, indent });
      }
      out.push(`<li>${inline(item[3])}`);
    } else if (!line.trim()) {
      endBlocks();
    } else if (lists.length && /^\s/.test(line)) {
      out.push(`<br>${inline(line.trim())}`); // continuation of the list item
    } else {
      while (lists.length) endList();
      paragraph.push(inline(line.trim()));
    }
  }
  endBlocks();
  return out.join('');
}
