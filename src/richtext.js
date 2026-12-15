// Meeting notes are stored as a small, safe subset of HTML: bold, italic, underline,
// strikethrough, highlight (<mark>), bullet / numbered lists and line breaks.
// Everything else the browser's editor (or a paste from Word/Outlook) produces is
// reduced to that subset; attributes are never kept, so nothing can run script.

const ALLOWED = { b: 'b', strong: 'b', i: 'i', em: 'i', u: 'u', s: 's', strike: 's', del: 's', mark: 'mark',
  ul: 'ul', ol: 'ol', li: 'li', p: 'p', div: 'div', h1: 'b', h2: 'b', h3: 'b', h4: 'b' };
// The Notebook's boxes (rich: true) keep more, as a small word processor: headings, indents, simple tables, alignment,
// and a font, a size and a colour each from a short list. Those are kept as class names from fixed lists, never as
// styles or other attributes, so nothing can run script or change the page around it.
const RICH = { ...ALLOWED, p: 'div', h1: 'h1', h2: 'h2', h3: 'h3', h4: 'h3', h5: 'h3', h6: 'h3', blockquote: 'blockquote',
  table: 'table', thead: 'tbody', tbody: 'tbody', tfoot: 'tbody', tr: 'tr', th: 'td', td: 'td' };
const BLOCKS = new Set(['p', 'div', 'h1', 'h2', 'h3', 'li', 'blockquote', 'td']); // may carry an alignment
// the fonts on the ribbon: kept by class name; read from the first font the browser names (a font or a family)
const RT_FONTS = {
  'ff-arial': { name: 'Arial', alias: ['arial', 'helvetica'], pdf: '' },
  'ff-calibri': { name: 'Calibri', alias: ['calibri', 'carlito'], pdf: '' },
  'ff-segoe': { name: 'Segoe UI', alias: ['segoe ui'], pdf: '' },
  'ff-verdana': { name: 'Verdana', alias: ['verdana'], pdf: '' },
  'ff-tahoma': { name: 'Tahoma', alias: ['tahoma'], pdf: '' },
  'ff-trebuchet': { name: 'Trebuchet MS', alias: ['trebuchet ms', 'trebuchet'], pdf: '' },
  'ff-serif': { name: 'Georgia', alias: ['georgia', 'serif'], pdf: 'serif' },
  'ff-times': { name: 'Times New Roman', alias: ['times new roman', 'times', 'tinos'], pdf: 'serif' },
  'ff-cambria': { name: 'Cambria', alias: ['cambria', 'caladea'], pdf: 'serif' },
  'ff-garamond': { name: 'Garamond', alias: ['garamond', 'eb garamond'], pdf: 'serif' },
  'ff-mono': { name: 'Consolas', alias: ['consolas', 'monospace'], pdf: 'mono' },
  'ff-courier': { name: 'Courier New', alias: ['courier new', 'courier', 'cousine'], pdf: 'mono' },
};
const RT_CLASSES = new Set([...Object.keys(RT_FONTS), 'fz-s', 'fz-l', 'fz-xl', 'tc-red', 'tc-orange', 'tc-green', 'tc-blue', 'tc-purple', 'tc-grey', 'al-c', 'al-r']);
// the colours offered (the ribbon's), by the value the browser writes for each
const RT_COLOURS = { '#c0392b': 'tc-red', '#d35400': 'tc-orange', '#1e8449': 'tc-green', '#2471a3': 'tc-blue', '#7d3c98': 'tc-purple', '#717d7e': 'tc-grey' };
const attrOf = (attrs, name) => { const m = attrs.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')); return m ? (m[2] ?? m[3] ?? m[4] ?? '') : ''; };
const styleOf = (attrs, prop) => { const m = attrOf(attrs, 'style').replace(/&quot;|&#34;/g, '"').replace(/&#39;|&#x27;/g, "'").match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i')); return m ? m[1].trim() : ''; };
const hexOf = (c) => { const v = String(c || '').trim().toLowerCase(); const rgb = v.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/);
  return rgb ? `#${rgb.slice(1).map((x) => Number(x).toString(16).padStart(2, '0')).join('')}` : v; };
// a span or font's look as the class names kept: its font, size and colour (rich), from its attributes or styles
function looksOf(name, attrs) {
  const out = new Set(attrOf(attrs, 'class').split(/\s+/).filter((c) => RT_CLASSES.has(c) && !c.startsWith('al-')));
  const face = (name === 'font' ? attrOf(attrs, 'face') : '') || styleOf(attrs, 'font-family');
  const first = face.replace(/&quot;|&#39;|&#x27;/g, '').split(',')[0].trim().replace(/^['"]|['"]$/g, '').toLowerCase();
  const ff = first && Object.keys(RT_FONTS).find((k) => RT_FONTS[k].alias.includes(first)); if (ff) { for (const c of [...out]) if (c.startsWith('ff-')) out.delete(c); out.add(ff); }
  const size = name === 'font' ? Number(attrOf(attrs, 'size')) : 0; const css = styleOf(attrs, 'font-size');
  const px = css ? (/px$/.test(css) ? parseFloat(css) : /pt$/.test(css) ? parseFloat(css) * 4 / 3 : /em$/.test(css) ? parseFloat(css) * 16 : { 'x-small': 10, small: 13, medium: 16, large: 18, 'x-large': 24, 'xx-large': 32, 'xxx-large': 48 }[css] || 0) : 0;
  if (size ? size <= 2 : px && px < 14) out.add('fz-s'); else if (size ? size === 4 : px >= 17 && px < 22) out.add('fz-l'); else if (size ? size >= 5 : px >= 22) out.add('fz-xl');
  const col = RT_COLOURS[hexOf((name === 'font' ? attrOf(attrs, 'color') : '') || styleOf(attrs, 'color'))]; if (col) out.add(col);
  return [...out];
}
const alignOf = (attrs) => { const a = (styleOf(attrs, 'text-align') || attrOf(attrs, 'align')).toLowerCase(); const c = attrOf(attrs, 'class');
  return a === 'center' || /\bal-c\b/.test(c) ? 'al-c' : a === 'right' || /\bal-r\b/.test(c) ? 'al-r' : ''; };
// Tags whose content is dropped along with them.
const DROP = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'noscript', 'head', 'title', 'xml', 'svg', 'math']);

const escapeText = (s) => s.replace(/&(?!(?:[a-z][a-z0-9]*|#\d+|#x[0-9a-f]+);)/gi, '&amp;')
  .replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// A span (or font) with inline styles becomes the matching simple tag, if any.
function styledTag(attrs) {
  const style = (attrs.match(/style\s*=\s*("([^"]*)"|'([^']*)')/i) || [])[2] || '';
  const bg = style.match(/background(?:-color)?\s*:\s*([^;]+)/i);
  if (bg && !/^(transparent|inherit|initial|unset|none|rgba\([^)]*,\s*0\))\s*$/i.test(bg[1].trim()) && !/^(#fff(fff)?|white|rgb\(255,\s*255,\s*255\))$/i.test(bg[1].trim())) return 'mark';
  if (/text-decoration[^;]*underline/i.test(style)) return 'u';
  if (/font-weight\s*:\s*(bold|[6-9]00)/i.test(style)) return 'b';
  if (/font-style\s*:\s*italic/i.test(style)) return 'i';
  return null;
}

function sanitizeHtml(html, { rich = false } = {}) {
  const ALLOW = rich ? RICH : ALLOWED;
  const out = [];
  const stack = []; // { src: original tag name, out: emitted tag or null }
  let skip = null; // name of a DROP tag whose content is being skipped
  const source = String(html ?? '').replace(/<!--[\s\S]*?-->/g, '');
  for (const part of source.split(/(<[^>]*>)/)) {
    if (!part) continue;
    if (part[0] !== '<') {
      if (!skip) out.push(escapeText(part));
      continue;
    }
    const m = part.match(/^<\s*(\/)?\s*([a-zA-Z][a-zA-Z0-9:-]*)([^>]*)>$/);
    if (!m) { if (!skip) out.push(escapeText(part)); continue; }
    const closing = !!m[1];
    const name = m[2].toLowerCase();
    if (skip) { if (closing && name === skip) skip = null; continue; }
    if (DROP.has(name)) { if (!closing && !/\/\s*$/.test(m[3])) skip = name; continue; }
    if (closing) {
      const idx = stack.map((e) => e.src).lastIndexOf(name);
      if (idx < 0) continue;
      while (stack.length > idx) { const e = stack.pop(); for (const t of [...e.out].reverse()) out.push(`</${t}>`); }
      continue;
    }
    if (name === 'br') { out.push('<br>'); continue; }
    if (/\/\s*$/.test(m[3])) continue; // other self-closing tags (img, hr, o:p/ …) carry nothing we keep
    const inline = name === 'span' || name === 'font';
    const tag = ALLOW[name] || (inline ? styledTag(m[3]) : null);
    // rich: a span for the font, size and colour (round a simple tag the span's style also asks for), an alignment on a block
    const looks = rich && inline ? looksOf(name, m[3]) : [];
    const al = rich && tag && BLOCKS.has(tag) ? alignOf(m[3]) : '';
    const opened = [];
    if (looks.length) { out.push(`<span class="${looks.join(' ')}">`); opened.push('span'); }
    if (tag) { out.push(al ? `<${tag} class="${al}">` : `<${tag}>`); opened.push(tag); }
    stack.push({ src: name, out: opened });
  }
  while (stack.length) { const e = stack.pop(); for (const t of [...e.out].reverse()) out.push(`</${t}>`); }
  const result = out.join('').trim();
  // An editor left empty often still holds "<br>" or an empty block.
  return /^(<(br|p|div)( class="[a-z- ]*")?>|<\/(p|div)>|\s|&nbsp;)*$/i.test(result) ? '' : result;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
  return ENTITIES[e.toLowerCase()] ?? all;
});

// Plain-text version (for search, Excel, the status report and copying as text).
function htmlToText(html) {
  const lists = [];
  const text = String(html ?? '').replace(/<\/(td)>\s*(?=<td)/gi, ' | ').replace(/<(\/?)(ul|ol|li|br|p|div|h[1-6]|blockquote|table|tbody|tr|td)(?:\s[^>]*)?>/gi, (all, close, tag) => {
    tag = tag.toLowerCase();
    if (tag === 'br') return '\n';
    if (tag === 'td' || tag === 'tbody') return '';
    if (tag === 'ul' || tag === 'ol') {
      if (close) lists.pop(); else lists.push({ ordered: tag === 'ol', n: 0 });
      return '\n';
    }
    if (tag === 'li') {
      if (close) return '\n';
      const list = lists[lists.length - 1] || { ordered: false, n: 0 };
      list.n += 1;
      return `${'  '.repeat(Math.max(0, lists.length - 1))}${list.ordered ? `${list.n}.` : '•'} `;
    }
    return close ? '\n' : '';
  }).replace(/<[^>]*>/g, '');
  return decode(text).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

module.exports = { sanitizeHtml, htmlToText, RT_FONTS };
