#!/usr/bin/env node
// Live crawler: reads the site's live sitemap.xml, fetches every in-scope page (parallel, retried),
// extracts the server-rendered text (title, meta description, h1-h4 / p / li / blockquote blocks),
// drops site-wide boilerplate (blocks repeated on many pages) and writes data/corpus.json verbatim.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { SITE } from '../src/site.mjs';

const ORIGIN = process.env.SITE_ORIGIN || SITE.origin;
const OUT = path.resolve(process.argv[2] || 'data/corpus.json');
const UA = SITE.repo + '-crawler (+https://github.com/Blockchains/' + SITE.repo + ')';
const CONCURRENCY = 8;

async function get(url) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { redirect: 'follow', headers: { 'user-agent': UA, accept: 'text/html,application/xml' }, signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
      return { url: res.url, status: res.status, text: await res.text() };
    } catch (err) {
      if (attempt === 3) throw err;
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', middot: '·', copy: '©', times: '×' };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENT[e.toLowerCase()] ?? m));
const clean = (s) => decode(s.replace(/<br\s*\/?>/gi, ' ').replace(/<\/(div|span|p|li|td|th|dt|dd|h[1-6])>/gi, ' $&').replace(/<[^>]+>/g, ''))
  .replace(/\s+/g, ' ').replace(/\s+([.,;:!?)\]’”])/g, '$1').replace(/([(\[“‘])\s+/g, '$1').trim();

export function extract(html) {
  const title = clean((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [, ''])[1]);
  const description = decode((html.match(/<meta\s+name="description"\s+content="([^"]*)"/i) || [, ''])[1]).trim();
  let body = html.replace(/<(script|style|svg|noscript|template|head|form|button|select)\b[\s\S]*?<\/\1>/gi, ' ');
  body = body.replace(/<(header|nav|footer|aside)\b[\s\S]*?<\/\1>/gi, ' ');
  const main = body.match(/<main\b[^>]*>([\s\S]*)<\/main>/i);
  if (main) body = main[1];
  const blocks = [];
  for (const m of body.matchAll(/<(h[1-4]|p|li|blockquote|dt|dd|figcaption|td|summary)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const tag = m[1].toLowerCase(); const text = clean(m[2]);
    if (!text) continue;
    blocks.push({ tag, text });
  }
  return { title, description, blocks };
}

async function sitemapUrls() {
  const sm = await get(ORIGIN + '/sitemap.xml');
  let locs = [...sm.text.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => decode(m[1]));
  if (/<sitemapindex/i.test(sm.text)) { const sub = []; for (const u of locs) sub.push(...[...(await get(u)).text.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => decode(m[1]))); locs = sub; }
  const origin = new URL(ORIGIN).origin;
  const inc = (SITE.include || ['.*']).map((r) => new RegExp(r)); const exc = (SITE.exclude || []).map((r) => new RegExp(r));
  const paths = new Set(['/']);
  for (const u of locs) { let p; try { const x = new URL(u); if (x.origin !== origin) continue; p = x.pathname.replace(/\/+$/, '') || '/'; } catch { continue; }
    if (inc.some((r) => r.test(p)) && !exc.some((r) => r.test(p))) paths.add(p); }
  return { total: locs.length, paths: [...paths].sort() };
}

async function main() {
  const { total, paths } = await sitemapUrls();
  console.log('sitemap', total, 'urls;', paths.length, 'in scope');
  const pages = []; const failed = []; let i = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (i < paths.length) { const p = paths[i++];
      try { const r = await get(ORIGIN + p); pages.push({ path: p, url: ORIGIN + p, ...extract(r.text) }); } catch (e) { failed.push(p + ': ' + e.message); } }
  }));
  pages.sort((a, b) => a.path.localeCompare(b.path));
  // Boilerplate: a block text repeated on many pages is site chrome, not content.
  const freq = new Map(); for (const pg of pages) for (const t of new Set(pg.blocks.map((b) => b.text))) freq.set(t, (freq.get(t) || 0) + 1);
  const limit = Math.max(3, Math.ceil(pages.length * 0.15));
  const titleSuffix = SITE.titleSuffix ? new RegExp(SITE.titleSuffix + '$') : null;
  const out = [];
  for (const pg of pages) {
    const h1 = pg.blocks.find((b) => b.tag === 'h1');
    const title = (h1?.text || (titleSuffix ? pg.title.replace(titleSuffix, '') : pg.title)).trim() || pg.path;
    const sections = []; let cur = { heading: '', parts: [] };
    const push = () => { if (cur.parts.length) sections.push(cur); };
    for (const b of pg.blocks) {
      if (freq.get(b.text) > limit) continue;
      if (b.tag === 'h1') continue;
      if (/^h[2-4]$/.test(b.tag)) { push(); cur = { heading: b.text, parts: [] }; continue; }
      if (b.text.split(' ').length < 4) continue;
      if (cur.parts.some((x) => x.includes(b.text))) continue; // nested li/p duplicates
      cur.parts.push(b.text);
    }
    push();
    if (!sections.length && !pg.description) continue;
    out.push({ path: pg.path, url: pg.url, title, description: pg.description, sections: sections.map((s, j) => ({ id: 's' + (j + 1), heading: s.heading, parts: s.parts })) });
  }
  const textChars = out.reduce((a, p) => a + p.sections.reduce((b, s) => b + s.parts.join(' ').length, 0), 0);
  const bad = [];
  if (out.length < SITE.minPages) bad.push('only ' + out.length + ' pages with content (need >= ' + SITE.minPages + ')');
  if (failed.length > Math.max(3, paths.length * 0.05)) bad.push(failed.length + ' page fetches failed: ' + failed.slice(0, 5).join('; '));
  if (bad.length) { console.error('CRAWL FAILED:\n- ' + bad.join('\n- ')); process.exit(1); }
  const doc = { origin: ORIGIN, fetchedAt: new Date().toISOString(), sitemapUrls: total, pathsInScope: paths.length, failed, pageCount: out.length, textChars, sha256: crypto.createHash('sha256').update(JSON.stringify(out)).digest('hex'), pages: out };
  await fs.mkdir(path.dirname(OUT), { recursive: true });
  await fs.writeFile(OUT, JSON.stringify(doc, null, 1));
  console.log('ok', out.length, 'pages,', textChars, 'chars,', failed.length, 'failed ->', OUT);
}
main().catch((e) => { console.error('CRAWL FAILED:', e.stack || e); process.exit(1); });
