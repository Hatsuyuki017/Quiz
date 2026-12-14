// BibTeX import and export, identifier normalization and duplicate detection.
// Pure functions without DOM access, shared by the browser and the Node tests.

const LATEX = {
  '\\"a': 'ä', '\\"o': 'ö', '\\"u': 'ü', '\\"A': 'Ä', '\\"O': 'Ö', '\\"U': 'Ü', "\\'e": 'é', "\\'a": 'á',
  "\\'o": 'ó', "\\'i": 'í', "\\'u": 'ú', "\\'E": 'É', '\\`e': 'è', '\\`a': 'à', '\\^o': 'ô', '\\^e': 'ê',
  '\\~n': 'ñ', '\\c{c}': 'ç', '\\c c': 'ç', '\\ss': 'ß', '\\o': 'ø', '\\aa': 'å', '\\&': '&', '\\%': '%',
  '\\_': '_', '\\$': '$', '\\#': '#', '--': '–'
};

export function delatex(value) {
  let s = String(value ?? '');
  s = s.replace(/\\[`'^"~c]\{(\w)\}/g, (_, c) => _.replace('{' + c + '}', c));
  for (const [k, v] of Object.entries(LATEX)) s = s.split(k).join(v);
  s = s.replace(/\{\\(\w)\}/g, '$1');
  // Braces protect capitalization in BibTeX; math stays as written.
  return s.replace(/(?<!\\)[{}]/g, '').replace(/\s+/g, ' ').trim();
}

function readValue(src, i) {
  while (/\s/.test(src[i])) i++;
  if (src[i] === '{') {
    let depth = 0, start = i + 1;
    for (; i < src.length; i++) {
      if (src[i] === '\\') { i++; continue; }
      if (src[i] === '{') depth++;
      else if (src[i] === '}' && --depth === 0) return [src.slice(start, i), i + 1, true];
    }
    throw new Error('Unclosed brace');
  }
  if (src[i] === '"') {
    let depth = 0, start = i + 1;
    for (i++; i < src.length; i++) {
      if (src[i] === '\\') { i++; continue; }
      if (src[i] === '{') depth++;
      else if (src[i] === '}') depth--;
      else if (src[i] === '"' && depth === 0) return [src.slice(start, i), i + 1, true];
    }
    throw new Error('Unclosed quote');
  }
  const m = /^[\w.:/-]+/.exec(src.slice(i));
  return [m ? m[0] : '', i + (m ? m[0].length : 0), false];
}

// Returns {entries:[{type,key,fields}], errors:[string]}. Fields keep their raw values.
export function parseBibtex(src) {
  src = String(src).replace(/\r\n?/g, '\n');
  const entries = [], errors = [], strings = { jan: 'January', feb: 'February', mar: 'March', apr: 'April',
    may: 'May', jun: 'June', jul: 'July', aug: 'August', sep: 'September', oct: 'October', nov: 'November', dec: 'December' };
  let i = 0;
  while ((i = src.indexOf('@', i)) !== -1) {
    const head = /^@(\w+)\s*([{(])/.exec(src.slice(i));
    if (!head) { i++; continue; }
    const type = head[1].toLowerCase();
    const close = head[2] === '{' ? '}' : ')';
    let j = i + head[0].length;
    try {
      if (type === 'comment' || type === 'preamble') {
        const [, end] = readValue(src, j - 1);
        i = end;
        continue;
      }
      const fields = {};
      let key = '';
      if (type !== 'string') {
        const m = /^\s*([^,\s]*)\s*,/.exec(src.slice(j));
        if (!m) throw new Error('Missing citation key');
        key = m[1];
        j += m[0].length;
      }
      for (;;) {
        while (/[\s,]/.test(src[j])) j++;
        if (src[j] === close || j >= src.length) { j++; break; }
        const name = /^([\w-]+)\s*=\s*/.exec(src.slice(j));
        if (!name) throw new Error('Bad field near ' + src.slice(j, j + 20));
        j += name[0].length;
        let parts = [];
        for (;;) {
          let value, quoted;
          [value, j, quoted] = readValue(src, j);
          const bare = !quoted && /^[a-z]\w*$/i.test(value);
          parts.push(bare && strings[value.toLowerCase()] !== undefined ? strings[value.toLowerCase()] : value);
          while (/\s/.test(src[j])) j++;
          if (src[j] !== '#') break;
          j++;
        }
        fields[name[1].toLowerCase()] = parts.join('');
      }
      if (type === 'string') Object.assign(strings, Object.fromEntries(Object.entries(fields).map(([k, v]) => [k.toLowerCase(), v])));
      else entries.push({ type, key, fields });
      i = j;
    } catch (error) {
      errors.push((error.message || 'Parse error') + ' (@' + type + ')');
      i = j;
    }
  }
  return { entries, errors };
}

export function splitAuthors(value) {
  return delatex(value).split(/\s+and\s+/i).map(a => a.trim()).filter(Boolean).map(a => {
    const [last, first] = a.split(/\s*,\s*/);
    return first !== undefined ? (first + ' ' + last).trim() : a;
  });
}

const TYPES = { article: 'article', inproceedings: 'inproceedings', conference: 'inproceedings', book: 'book',
  incollection: 'incollection', phdthesis: 'thesis', mastersthesis: 'thesis', techreport: 'report',
  misc: 'misc', online: 'misc', unpublished: 'preprint' };

// Convert one parsed entry to the body of a paper item.
export function entryToPaper(entry) {
  const f = entry.fields;
  const year = parseInt(f.year || (f.date || '').slice(0, 4), 10);
  const arxiv = normalizeArxiv(f.eprint && /arxiv/i.test(f.archiveprefix || f.eprinttype || 'arxiv') ? f.eprint : '') ||
    normalizeArxiv(f.url || '');
  return {
    title: delatex(f.title || ''),
    body: {
      type: TYPES[entry.type] || 'misc',
      citekey: entry.key,
      authors: f.author ? splitAuthors(f.author) : [],
      editors: f.editor ? splitAuthors(f.editor) : undefined,
      year: Number.isFinite(year) ? year : null,
      venue: delatex(f.journal || f.booktitle || f.journaltitle || f.publisher || f.school || f.institution || ''),
      volume: f.volume || '', issue: f.number || f.issue || '', pages: delatex(f.pages || ''),
      publisher: delatex(f.publisher || ''),
      doi: normalizeDoi(f.doi || '') || '',
      arxiv: arxiv || '',
      url: f.url || '',
      abstract: delatex(f.abstract || ''),
      tags: f.keywords ? f.keywords.split(/[;,]/).map(s => delatex(s)).filter(Boolean) : [],
      bibtex: { type: entry.type, fields: f },
      status: 'unread'
    }
  };
}

export function normalizeDoi(value) {
  const m = /10\.\d{4,9}\/[^\s"<>]+/i.exec(decodeURIComponentSafe(String(value || '')));
  return m ? m[0].replace(/[.,;]$/, '').toLowerCase() : '';
}

export function normalizeArxiv(value) {
  const s = String(value || '').trim().replace(/^https?:\/\/(www\.)?arxiv\.org\/(abs|pdf)\//i, '').replace(/\.pdf$/i, '').replace(/^arxiv:/i, '');
  const m = /^(\d{4}\.\d{4,5}|[a-z.-]+\/\d{7})(v\d+)?$/i.exec(s);
  return m ? m[1] : '';
}

function decodeURIComponentSafe(s) { try { return decodeURIComponent(s); } catch { return s; } }

export function normalTitle(title) {
  return String(title || '').normalize('NFKD').toLowerCase().replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const grams = s => { const g = new Set(); for (let i = 0; i < s.length - 2; i++) g.add(s.slice(i, i + 3)); return g; };
  const x = grams(a), y = grams(b);
  let common = 0;
  for (const g of x) if (y.has(g)) common++;
  return (2 * common) / (x.size + y.size || 1);
}

// Find existing papers that look like the same work. DOI and arXiv IDs are decisive;
// otherwise a near-identical title with a compatible year counts as a likely duplicate.
export function findDuplicates(candidate, papers) {
  const doi = normalizeDoi(candidate.doi), arxiv = normalizeArxiv(candidate.arxiv);
  const title = normalTitle(candidate.title);
  const hits = [];
  for (const p of papers) {
    const b = p.body || {};
    let reason = '';
    if (doi && normalizeDoi(b.doi) === doi) reason = 'doi';
    else if (arxiv && normalizeArxiv(b.arxiv) === arxiv) reason = 'arxiv';
    else if (title.length > 12) {
      const score = similarity(title, normalTitle(p.title));
      const years = !candidate.year || !b.year || Math.abs(candidate.year - b.year) <= 1;
      if (score > 0.92 && years) reason = 'title';
    }
    if (reason) hits.push({ id: p.id, reason });
  }
  return hits;
}

function lastName(author) {
  const parts = String(author).trim().split(/\s+/);
  return parts[parts.length - 1] || 'anon';
}

export function citekey(paper, taken = new Set()) {
  const b = paper.body || {};
  const base = (lastName(b.authors?.[0] || 'anon').normalize('NFKD').replace(/[^\w]/g, '').toLowerCase() || 'ref') +
    (b.year || '') + (normalTitle(paper.title).split(' ').find(w => w.length > 3) || '');
  let key = base, n = 0;
  while (taken.has(key)) key = base + String.fromCharCode(97 + n++);
  taken.add(key);
  return key;
}

// Escape TeX specials but keep inline math such as $\alpha$ as written.
const escapeField = s => String(s).split(/(\$[^$]+\$)/).map((part, i) => i % 2 ? part : part.replace(/([&%$#_])/g, '\\$1')).join('');

export function toBibtex(papers) {
  const taken = new Set();
  return papers.map(p => {
    const b = p.body || {};
    const key = b.citekey && !taken.has(b.citekey) ? (taken.add(b.citekey), b.citekey) : citekey(p, taken);
    const type = b.bibtex?.type || { article: 'article', inproceedings: 'inproceedings', book: 'book', thesis: 'phdthesis',
      report: 'techreport', incollection: 'incollection', preprint: 'misc' }[b.type] || 'misc';
    const venueField = type === 'article' ? 'journal' : ['inproceedings', 'incollection'].includes(type) ? 'booktitle' : 'howpublished';
    const fields = [
      ['title', '{' + escapeField(p.title) + '}'],
      ['author', (b.authors || []).map(escapeField).join(' and ')],
      ['year', b.year || ''],
      [venueField, b.venue ? escapeField(b.venue) : ''],
      ['volume', b.volume], ['number', b.issue], ['pages', b.pages],
      ['publisher', b.publisher && venueField !== 'howpublished' ? escapeField(b.publisher) : ''],
      ['doi', b.doi], ['eprint', b.arxiv], ['archiveprefix', b.arxiv ? 'arXiv' : ''], ['url', b.url],
      ['abstract', b.abstract ? escapeField(b.abstract) : ''],
      ['keywords', (b.tags || []).join(', ')]
    ].filter(([, v]) => v !== undefined && v !== null && String(v) !== '');
    return '@' + type + '{' + key + ',\n' + fields.map(([k, v]) => '  ' + k + ' = {' + v + '}').join(',\n') + '\n}';
  }).join('\n\n') + '\n';
}

// Short citation text for notes: "Vaswani et al., 2017".
export function shortCite(paper) {
  const b = paper.body || {};
  const authors = b.authors || [];
  const name = authors.length ? lastName(authors[0]) + (authors.length > 2 ? ' et al.' : authors.length === 2 ? ' & ' + lastName(authors[1]) : '') : (paper.title || '').slice(0, 30);
  return name + (b.year ? ', ' + b.year : '');
}
