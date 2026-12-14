// Shared harness for the research browser tests: a temporary in-process host, accounts
// whose browser requests never leave the machine, and helpers for the research API.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { createApp } from '../../server/app.mjs';
import { readConfig } from '../../server/config.mjs';
import { token, digest } from '../../server/secrets.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
export const omni = resolve(process.env.OMNI || '../Omni');
export const origin = 'https://research-e2e.invalid';
export const password = 'Q7' + token().slice(0, 16);

export function makePdf(dir, pages = 10, title = 'Synthetic Krill Acoustics Study', name = 'paper.pdf') {
  const file = join(dir, name);
  execFileSync('python3', [join(omni, 'tests/make_pdf.py'), file, String(pages), title]);
  return file;
}

export async function cloud(t) {
  const dir = mkdtempSync(join(tmpdir(), 'research-e2e-'));
  const config = readConfig({ DATA_KEY: token(), OWNER_SETUP_HASH: digest(token()), APP_ORIGIN: origin });
  config.researchDir = join(dir, 'research');
  const app = createApp(join(dir, 'ledger.sqlite'), config);
  const browser = await chromium.launch({ channel: 'chrome' });
  // The temporary directory stays in the system temp folder (no recursive deletes here).
  t.after(async () => { await browser.close(); app.close(); });
  const call = async (path, cookie, data) => {
    const res = await app.fetch(new Request(origin + '/api/' + path, { method: data === undefined ? 'GET' : 'POST',
      headers: { origin, cookie: cookie || '', 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) }));
    return { value: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] || cookie };
  };
  async function account(username) {
    const { cookie, value } = await call('register', '', { username, password, school: '北京大学', department: '法学院', major: '法学', grade: '2026级' });
    assert.ok(cookie, JSON.stringify(value));
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true });
    await context.route('**/*', async route => {
      const req = route.request();
      if (!req.url().startsWith(origin + '/')) return route.abort();
      const res = await app.fetch(new Request(req.url(), { method: req.method(), headers: req.headers(),
        body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postDataBuffer() }));
      await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
    });
    const [name, value2] = cookie.split('=');
    await context.addCookies([{ name, value: value2, url: origin, secure: true, httpOnly: true }]);
    // Every file the page tries to save: browser downloads and anchor clicks with a download name.
    await context.addInitScript(() => {
      window.__saves = [];
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute('download')) window.__saves.push(this.download); return click.call(this); };
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [], downloads = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    page.on('download', d => downloads.push(d.suggestedFilename()));
    return { page, context, errors, downloads, dir };
  }
  return { account, dir };
}

export const research = (page, path, init) => page.evaluate(async ([p, i]) => {
  const r = await fetch('/api/research/' + p, { ...i, headers: { 'Content-Type': 'application/json', 'X-Omni-User': window.omniUser?.id || '' } });
  return r.status === 204 ? null : r.json();
}, [path, init || {}]);
export const put = (page, id, entry) => research(page, 'items/' + id, { method: 'PUT', body: JSON.stringify({ version: 0, ...entry }) });

export async function open(page, hash) {
  await page.evaluate(h => { location.hash = h; }, hash);
}
export async function settle(page) { await page.waitForTimeout(1500); }

// Practice state that research must never touch.
export const practice = page => page.evaluate(() => JSON.stringify({
  round: window.QL.quiz.round ? { index: window.QL.quiz.round.index, items: window.QL.quiz.round.items, answers: window.QL.quiz.round.answers || null } : null,
  saved: window.QL.store.round(),
  history: window.QL.store.history ? window.QL.store.history().length : null
}));


// A valid one-page PDF padded to `mib` MiB with an unreferenced random stream.
export function makeLargePdf(dir, title, mib) {
  const file = join(dir, 'large-' + mib + '.pdf');
  execFileSync('python3', ['-c', String.raw`
import os, sys
out, title, mib = sys.argv[1], sys.argv[2], int(sys.argv[3])
esc = lambda t: t.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
text = ("BT /F1 24 Tf 72 720 Td (%s) Tj ET\nBT /F1 12 Tf 72 680 Td (Padded for chunked upload tests.) Tj ET\n" % esc(title)).encode()
pad = os.urandom(mib * 1024 * 1024)
objs = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Length %d >>\nstream\n" % len(text) + text + b"endstream",
        b"<< /Length %d >>\nstream\n" % len(pad) + pad + b"\nendstream",
        ("<< /Title (%s) >>" % esc(title)).encode()]
data, offsets = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n"), []
for i, body in enumerate(objs, 1):
    offsets.append(len(data)); data += b"%d 0 obj\n" % i + body + b"\nendobj\n"
xref = len(data)
data += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1) + b"".join(b"%010d 00000 n \n" % o for o in offsets)
data += b"trailer\n<< /Size %d /Root 1 0 R /Info 7 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)
open(out, "wb").write(data)
`, file, title, String(mib)]);
  return file;
}
