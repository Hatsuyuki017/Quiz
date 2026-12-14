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

// Identifiers of a record. An arXiv DOI (10.48550/arXiv.NNNN) names the preprint,
// so it counts as its arXiv ID, not as the DOI of a published version.
export function identifiers(record = {}) {
  let doi = normalizeDoi(record.doi), arxiv = normalizeArxiv(record.arxiv);
  const preprint = /^10\.48550\/arxiv\.(.+)$/.exec(doi);
  if (preprint) { arxiv = arxiv || normalizeArxiv(preprint[1]); doi = ''; }
  return { doi, arxiv };
}

const surnames = authors => new Set((authors || []).map(a => normalTitle(lastName(a))).filter(Boolean));

// Fields that both records fill in but with different values; shown to the user.
export function differences(a, b) {
  const out = [];
  const both = (x, y) => x !== undefined && x !== null && x !== '' && y !== undefined && y !== null && y !== '';
  if (both(a.title, b.title) && normalTitle(a.title) !== normalTitle(b.title)) out.push('title');
  const x = surnames(a.authors), y = surnames(b.authors);
  if (x.size && y.size && ![...x].some(n => y.has(n))) out.push('authors');
  if (both(a.year, b.year) && +a.year !== +b.year) out.push('year');
  if (both(a.venue, b.venue) && normalTitle(a.venue) !== normalTitle(b.venue)) out.push('venue');
  const ia = identifiers(a), ib = identifiers(b);
  if (ia.doi && ib.doi && ia.doi !== ib.doi) out.push('doi');
  if (ia.arxiv && ib.arxiv && ia.arxiv !== ib.arxiv) out.push('arxiv');
  return out;
}

// Compare two records ({title, authors, year, doi, arxiv, venue}). Returns null when they are
// different works, otherwise {level, reason}: 'certain' for a shared DOI or arXiv ID, 'possible'
// when only the title, authors and year agree (or a preprint meets its published version).
// Conflicting identifiers always mean different works, so they are never merged automatically.
export function compareRecords(a, b) {
  const ia = identifiers(a), ib = identifiers(b);
  if (ia.doi && ib.doi) {
    if (ia.doi === ib.doi) return { level: 'certain', reason: 'doi' };
    return null;
  }
  if (ia.arxiv && ib.arxiv) {
    if (ia.arxiv === ib.arxiv) return { level: 'certain', reason: 'arxiv' };
    return null;
  }
  const title = normalTitle(a.title);
  if (title.length <= 12) return null;
  const score = similarity(title, normalTitle(b.title));
  const preprint = (ia.arxiv && !ia.doi && ib.doi) || (ib.arxiv && !ib.doi && ia.doi);
  const gap = preprint ? 2 : 1;
  const years = !a.year || !b.year || Math.abs(a.year - b.year) <= gap;
  if (score > 0.92 && years) return { level: 'possible', reason: preprint ? 'preprint' : 'title', score };
  return null;
}

export const isSameWork = (a, b) => compareRecords(a, b)?.level === 'certain';

// Why `incoming` must not be merged into `existing` as it is now: both carry a DOI (or an
// arXiv ID) and they differ. Checked again right before every merge, because an earlier merge
// of the same import may have given the target an identifier it did not have when planned.
export function identifierConflict(existing, incoming) {
  const a = identifiers(existing), b = identifiers(incoming);
  if (a.doi && b.doi && a.doi !== b.doi) return 'doi';
  if (a.arxiv && b.arxiv && a.arxiv !== b.arxiv) return 'arxiv';
  return null;
}

const recordOf = p => ({ ...(p.body || {}), title: p.title });

// Every paper that may be the same work as the candidate, certain matches first.
export function matchDuplicates(candidate, papers) {
  const hits = [];
  for (const p of papers) {
    const found = compareRecords(candidate, recordOf(p));
    if (found) hits.push({ id: p.id, level: found.level, reason: found.reason,
      differences: differences(candidate, recordOf(p)), score: found.score ?? 1 });
  }
  return hits.sort((x, y) => (x.level === 'certain' ? 0 : 1) - (y.level === 'certain' ? 0 : 1) || y.score - x.score)
    .map(({ score, ...hit }) => hit);
}

// Kept for callers that only need the IDs and the reason.
export function findDuplicates(candidate, papers) {
  return matchDuplicates(candidate, papers).map(({ id, reason }) => ({ id, reason }));
}

// Classify every entry of a BibTeX file against the library and against earlier entries of
// the same file (targets 'new:<index>'). Nothing is merged here; the caller asks the user.
export function planImport(entries, papers) {
  const plan = [], pending = [];
  entries.forEach((entry, index) => {
    const { title, body } = entryToPaper(entry);
    if (!title) { plan.push({ index, title, body, matches: [], empty: true }); return; }
    const candidate = { ...body, title };
    const matches = [...matchDuplicates(candidate, papers), ...matchDuplicates(candidate, pending)];
    matches.sort((x, y) => (x.level === 'certain' ? 0 : 1) - (y.level === 'certain' ? 0 : 1));
    plan.push({ index, title, body, matches });
    // An entry that is certainly a copy of something else is not offered as a target itself.
    if (!matches.some(m => m.level === 'certain')) pending.push({ id: 'new:' + index, title, body });
  });
  return plan;
}

const blank = v => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);

// Fill the existing paper's empty fields from an incoming record. Values the user already
// has are never replaced, and tags, projects and links are combined.
export function mergeMetadata(existing, incoming) {
  const merged = { ...existing };
  for (const [key, value] of Object.entries(incoming || {})) {
    if (value === undefined) continue;
    if (['tags', 'projects', 'links'].includes(key) && Array.isArray(value)) {
      merged[key] = [...new Set([...(existing[key] || []), ...value])];
    } else if (blank(merged[key]) && !blank(value)) merged[key] = value;
  }
  return merged;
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
