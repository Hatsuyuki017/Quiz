// Research Markdown: Quiz Ledger's renderer (QL.md, KaTeX) plus images, code
// highlighting, PDF quote links, wiki links and citations. Everything that is not
// produced here is escaped by QL.md first, so pasted text cannot inject markup.
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const KEYWORDS = {
  python: 'False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield print self',
  js: 'async await break case catch class const continue default delete do else export extends false finally for from function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while yield',
  r: 'if else repeat while function for in next break TRUE FALSE NULL Inf NaN NA library',
  c: 'auto break case char const continue default do double else enum extern float for goto if int long register return short signed sizeof static struct switch typedef union unsigned void volatile while include define',
  sql: 'select from where group by order insert into values update set delete create table index join left right inner outer on as and or not null primary key limit',
  bash: 'if then else fi for in do done case esac while function return export local echo cd'
};
KEYWORDS.javascript = KEYWORDS.ts = KEYWORDS.typescript = KEYWORDS.js;
KEYWORDS.py = KEYWORDS.python;
KEYWORDS.cpp = KEYWORDS.c;
KEYWORDS.sh = KEYWORDS.shell = KEYWORDS.bash;

export function highlight(code, lang) {
  const words = new Set((KEYWORDS[(lang || '').toLowerCase()] || '').split(' ').filter(Boolean));
  const hash = ['python', 'py', 'r', 'bash', 'sh', 'shell'].includes((lang || '').toLowerCase());
  const re = new RegExp([
    hash ? '#[^\\n]*' : '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/', (lang || '').toLowerCase() === 'sql' ? '--[^\\n]*' : '(?!x)x',
    '"""[\\s\\S]*?"""|\'\'\'[\\s\\S]*?\'\'\'', '"(?:\\\\.|[^"\\\\\\n])*"|\'(?:\\\\.|[^\'\\\\\\n])*\'|`(?:\\\\.|[^`\\\\])*`',
    '\\b\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?\\b', '[A-Za-z_][\\w]*'
  ].join('|'), 'g');
  let out = '', last = 0;
  for (const m of code.matchAll(re)) {
    out += esc(code.slice(last, m.index));
    const s = m[0];
    let cls = '';
    if (/^(#|\/\/|\/\*|--)/.test(s)) cls = 'c';
    else if (/^["'`]/.test(s)) cls = 's';
    else if (/^\d/.test(s)) cls = 'n';
    else if (words.has(lang === 'sql' ? s.toLowerCase() : s)) cls = 'k';
    out += cls ? `<span class="hl-${cls}">${esc(s)}</span>` : esc(s);
    last = m.index + s.length;
  }
  return out + esc(code.slice(last));
}

// resolve(kind, value) → {href, label, title} or null. assets maps file names to hashes.
export function render(src, { resolve = () => null, assets = {}, fileUrl = sha => '/api/research/files/' + sha + '?account=' + window.omniUser.id } = {}) {
  src = String(src ?? '').replace(/\r\n?/g, '\n');
  const slots = [];
  const put = (html, block) => {
    slots.push(html);
    const token = 'OMNITOKEN' + (slots.length - 1) + 'X';
    return block ? '\n' + token + '\n' : token;
  };
  src = src.replace(/(^|\n)```([\w+#-]*)[^\n]*\n([\s\S]*?)(?:\n```[ \t]*(?=\n|$)|$)/g, (_, lead, lang, body) =>
    lead + put(`<pre class="code"><code data-lang="${esc(lang)}">${highlight(body, lang)}</code></pre>`, true));
  src = src.replace(/`([^`\n]+)`/g, (_, body) => put('<code>' + esc(body) + '</code>'));
  src = src.replace(/!\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, (all, alt, url, title) => {
    let target = '';
    const named = url.replace(/^\.\//, '');
    if (/^omni-file:[0-9a-f]{64}$/.test(url)) target = fileUrl(url.slice(10));
    else if (assets[named]) target = fileUrl(assets[named]);
    else if (/^https:\/\//i.test(url)) target = url;
    if (!target) return put(`<span class="md-missing">${esc(alt || url)}</span>`);
    return put(`<img src="${esc(target)}" alt="${esc(alt)}"${title ? ` title="${esc(title)}"` : ''} loading="lazy">`);
  });
  src = src.replace(/\[([^\]\n]+)\]\(omni:\/\/([A-Za-z0-9_-]{8,64})(?:#([\w=.-]+))?\)/g, (all, label, id, frag) => {
    const hit = resolve('id', id, frag);
    return put(`<a class="omni-ref${hit ? '' : ' is-missing'}" href="${esc(hit?.href || '#')}" data-ref="${esc(id)}"` +
      `${frag ? ` data-frag="${esc(frag)}"` : ''}${hit?.title ? ` title="${esc(hit.title)}"` : ''}>${esc(label)}</a>`);
  });
  src = src.replace(/\[\[([^\]|\n]{1,200})(?:\|([^\]\n]{1,200}))?\]\]/g, (all, target, label) => {
    const hit = resolve('wiki', target.trim());
    return put(`<a class="omni-ref wiki${hit ? '' : ' is-missing'}" href="${esc(hit?.href || '#')}"` +
      `${hit?.id ? ` data-ref="${esc(hit.id)}"` : ''}>${esc(label || target)}</a>`);
  });
  src = src.replace(/\[@([\w:.-]{1,80})((?:\s*;\s*@[\w:.-]{1,80})*)\]/g, (all, first, rest) => {
    const keys = [first, ...rest.split(';').map(s => s.trim().replace(/^@/, '')).filter(Boolean)];
    return put('<span class="cite">(' + keys.map(key => {
      const hit = resolve('cite', key);
      return hit ? `<a class="omni-ref" href="${esc(hit.href)}" data-ref="${esc(hit.id)}" title="${esc(hit.title || '')}">${esc(hit.label)}</a>`
        : `<span class="is-missing">@${esc(key)}</span>`;
    }).join('; ') + ')</span>');
  });
  let html = window.QL.md(src);
  html = html.replace(/<p>OMNITOKEN(\d+)X<\/p>/g, (_, n) => slots[+n]);
  // Tokens inside other tokens (a citation inside a table cell, for example).
  for (let pass = 0; pass < 3 && html.includes('OMNITOKEN'); pass++) html = html.replace(/OMNITOKEN(\d+)X/g, (_, n) => slots[+n]);
  return html;
}

// Give headings stable ids and return a table of contents.
export function outline(container) {
  const used = new Map();
  return [...container.querySelectorAll('h3,h4,h5,h6')].map(h => {
    const base = h.textContent.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'section';
    const n = used.get(base) || 0;
    used.set(base, n + 1);
    h.id = 'h-' + base + (n ? '-' + n : '');
    return { id: h.id, text: h.textContent.trim(), level: +h.tagName[1] - 2 };
  });
}

export function headings(text) {
  const out = [];
  let fence = false;
  String(text).split('\n').forEach((line, index) => {
    if (/^```/.test(line)) fence = !fence;
    const m = !fence && /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (m) out.push({ level: m[1].length, text: m[2], line: index });
  });
  return out;
}
