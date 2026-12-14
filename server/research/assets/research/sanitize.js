// Allow-list sanitizer for HTML produced by notebook code (pandas tables and the
// like). Scripts, styles, event handlers, links and embedded content are removed.
const TAGS = new Set(['TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TH', 'TD', 'CAPTION', 'COLGROUP', 'COL', 'DIV', 'SPAN', 'P', 'BR', 'HR',
  'B', 'I', 'STRONG', 'EM', 'CODE', 'PRE', 'SMALL', 'SUB', 'SUP', 'UL', 'OL', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'DL', 'DT', 'DD']);
const ATTRS = new Set(['colspan', 'rowspan', 'align', 'class', 'title']);

export function sanitize(html) {
  const doc = new DOMParser().parseFromString('<div>' + html + '</div>', 'text/html');
  const out = document.createElement('div');
  out.className = 'rs-html-output';
  const copy = (from, to) => {
    for (const node of from.childNodes) {
      if (node.nodeType === 3) to.append(node.textContent);
      else if (node.nodeType === 1) {
        if (!TAGS.has(node.tagName)) {
          if (!['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE', 'SVG', 'MATH'].includes(node.tagName)) copy(node, to);
          continue;
        }
        const el = document.createElement(node.tagName.toLowerCase());
        for (const attr of node.attributes) {
          if (ATTRS.has(attr.name) && !/[<>"]|javascript:/i.test(attr.value)) el.setAttribute(attr.name, attr.value.slice(0, 200));
        }
        copy(node, el);
        to.append(el);
      }
    }
  };
  copy(doc.body.firstElementChild || doc.body, out);
  return out;
}
