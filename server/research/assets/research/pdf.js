// PDF.js (Apache-2.0, vendored under vendor/pdfjs) with Omni's paths and helpers.
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
import { normalizeDoi, normalizeArxiv } from './bibtex.js';

const base = new URL('../vendor/pdfjs/', import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.mjs';
export { pdfjs };

export function open(source) {
  const params = { cMapUrl: base + 'cmaps/', cMapPacked: true, standardFontDataUrl: base + 'standard_fonts/',
    wasmUrl: base + 'wasm/', isEvalSupported: false, enableXfa: false };
  if (typeof source === 'string') {
    Object.assign(params, { url: source, withCredentials: true,
      httpHeaders: { 'X-Omni-User': window.omniUser?.id || '' }, rangeChunkSize: 262144 });
  } else params.data = source;
  return pdfjs.getDocument(params);
}

export async function pageText(page) {
  const content = await page.getTextContent();
  return content.items.map(i => i.str + (i.hasEOL ? '\n' : '')).join('');
}

// Best-effort facts from a freshly imported PDF: its title, DOI, arXiv ID and some text.
export async function inspect(data) {
  const task = open(data);
  try {
    const doc = await task.promise;
    const meta = await doc.getMetadata().catch(() => ({}));
    let text = '';
    for (let n = 1; n <= Math.min(2, doc.numPages); n++) text += await pageText(await doc.getPage(n)) + '\n';
    const infoTitle = (meta.info?.Title || '').trim();
    const usable = infoTitle && !/^(untitled|microsoft word|document|\S+\.(docx?|tex|pdf))/i.test(infoTitle) && infoTitle.length > 6;
    const doi = normalizeDoi(text.match(/10\.\d{4,9}\/[^\s"<>]+/)?.[0] || meta.info?.doi || '');
    const arxiv = normalizeArxiv(text.match(/arXiv:\s*(\d{4}\.\d{4,5}(v\d+)?)/i)?.[1] || '');
    const lines = text.split('\n').map(s => s.trim()).filter(s => s.length > 8 && !/arxiv|doi|journal|vol\.|©|http/i.test(s));
    return { title: usable ? infoTitle : lines[0]?.slice(0, 300) || '', author: meta.info?.Author || '', doi, arxiv,
      pages: doc.numPages, text: text.slice(0, 4000) };
  } finally {
    task.destroy();
  }
}
