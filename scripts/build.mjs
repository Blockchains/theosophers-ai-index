#!/usr/bin/env node
// Builds deterministic static JSON artifacts in public/ from data/corpus.json.
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { SITE } from '../src/site.mjs';
import { tokenize, fold, INDEX_SCHEMA, CONCEPTS, splitSentences } from '../src/text.mjs';

const BASE_URL = 'https://blockchains.github.io/' + SITE.repo + '/';
const corpus = JSON.parse(await fs.readFile('data/corpus.json', 'utf8'));
const pages = corpus.pages;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const urnOf = (p) => 'urn:' + SITE.urnPrefix + ':' + (p === '/' ? 'home' : p.slice(1).replace(/\//g, ':'));
const MAX = 1100;

// ---------- chunks: page summary + each section, split at block then sentence boundaries ----------
const chunks = [];
for (const pg of pages) {
  const meta = { urn: urnOf(pg.path), path: pg.path, url: pg.url, title: pg.title };
  if (pg.description) chunks.push({ key: meta.urn + '#summary', lineId: 'summary', ...meta, heading: 'Summary', text: pg.description });
  for (const s of pg.sections) {
    const pieces = []; let buf = '';
    const units = s.parts.flatMap((p) => (p.length > MAX ? splitSentences(p) : [p]));
    for (const u of units) { if (buf && buf.length + u.length + 1 > MAX) { pieces.push(buf); buf = ''; } buf = buf ? buf + ' ' + u : u; }
    if (buf) pieces.push(buf);
    pieces.forEach((text, n) => { const lineId = s.id + (pieces.length > 1 ? '.' + (n + 1) : ''); chunks.push({ key: meta.urn + '#' + lineId, lineId, ...meta, heading: s.heading, text }); });
  }
}
if (new Set(chunks.map((c) => c.key)).size !== chunks.length) throw new Error('duplicate chunk keys');
const version = sha(JSON.stringify(chunks)).slice(0, 12);

// ---------- BM25 + TF-IDF index ----------
const FIELD_WEIGHTS = { title: 3, heading: 2, text: 1 };
const docTf = chunks.map((c) => { const tf = new Map(); for (const [fd, w] of Object.entries(FIELD_WEIGHTS)) for (const tok of tokenize(c[fd])) tf.set(tok, (tf.get(tok) || 0) + w); return tf; });
const df = new Map(); for (const tf of docTf) for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1);
const vocab = [...df.keys()].sort(); const tid = new Map(vocab.map((t, i) => [t, i])); const N = chunks.length;
const idf = vocab.map((t) => +Math.log(1 + (N - df.get(t) + 0.5) / (df.get(t) + 0.5)).toFixed(5));
const postings = vocab.map(() => []);
const docLen = docTf.map((tf) => [...tf.values()].reduce((a, b) => a + b, 0));
docTf.forEach((tf, d) => { for (const [t, n] of [...tf.entries()].sort((a, b) => tid.get(a[0]) - tid.get(b[0]))) postings[tid.get(t)].push(d, n); });
const norms = docTf.map((tf) => +Math.sqrt([...tf.entries()].reduce((a, [t, n]) => { const w = (1 + Math.log(n)) * idf[tid.get(t)]; return a + w * w; }, 0)).toFixed(5));
const avgDocLen = +(docLen.reduce((a, b) => a + b, 0) / N).toFixed(4);
const params = { k1: 1.2, b: 0.75, rrfK: 60, minCoverage: 0.5, minBm25: 1.5, expansionWeight: 0.35, ...(SITE.retrieval || {}) };
const index = { schema: INDEX_SCHEMA, version, params, fieldWeights: FIELD_WEIGHTS, docCount: N, avgDocLen, docLen, norms, keys: chunks.map((c) => c.key), vocab, idf, postings, concepts: CONCEPTS };

// ---------- cross-references (TF-IDF cosine; page level via centroid vectors, passage level top 5) ----------
const vec = (tf) => { const v = new Map(); let n = 0; for (const [t, c] of tf) { const w = (1 + Math.log(c)) * idf[tid.get(t)]; v.set(t, w); n += w * w; } n = Math.sqrt(n) || 1; for (const [t, w] of v) v.set(t, w / n); return v; };
const cos = (a, b) => { let s = 0; const [x, y] = a.size < b.size ? [a, b] : [b, a]; for (const [t, w] of x) { const u = y.get(t); if (u) s += w * u; } return s; };
const chunkVec = docTf.map(vec);
const urns = [...new Set(chunks.map((c) => c.urn))];
const byUrn = new Map(urns.map((u) => [u, []])); chunks.forEach((c, d) => byUrn.get(c.urn).push(d));
const pageVec = urns.map((u) => { const tf = new Map(); for (const d of byUrn.get(u)) for (const [k, n] of docTf[d]) tf.set(k, (tf.get(k) || 0) + n); return vec(tf); });
const crossrefs = {}; let crossrefCount = 0;
urns.forEach((u, i) => {
  const c0 = chunks[byUrn.get(u)[0]];
  const related = urns.map((_, j) => ({ j, s: i === j ? -1 : cos(pageVec[i], pageVec[j]) })).filter((x) => x.j !== i && x.s > 0).sort((a, b) => b.s - a.s || a.j - b.j).slice(0, 5).map(({ j, s }) => {
    let best = { s: -1, a: byUrn.get(u)[0], b: byUrn.get(urns[j])[0] };
    for (const a of byUrn.get(u)) for (const b of byUrn.get(urns[j])) { const v = cos(chunkVec[a], chunkVec[b]); if (v > best.s) best = { s: v, a, b }; }
    const t = chunks[byUrn.get(urns[j])[0]];
    return { urn: urns[j], path: t.path, title: t.title, score: +s.toFixed(4), via: { fromLineId: chunks[best.a].lineId, toLineId: chunks[best.b].lineId, score: +Math.max(0, best.s).toFixed(4) } };
  });
  crossrefCount += related.length;
  crossrefs[u] = { path: c0.path, title: c0.title, related };
});
const passageXrefs = {};
const postingsByDoc = docTf.map((tf) => [...tf.keys()].map((t) => tid.get(t)));
chunks.forEach((c, a) => {
  const cand = new Set(); for (const t of postingsByDoc[a]) { if (idf[t] < 1) continue; const p = postings[t]; for (let j = 0; j < p.length; j += 2) cand.add(p[j]); }
  const top = []; for (const b of cand) { if (chunks[b].urn === c.urn) continue; const s = cos(chunkVec[a], chunkVec[b]); if (s > 0.05) top.push([b, s]); }
  top.sort((x, y) => y[1] - x[1] || x[0] - y[0]);
  passageXrefs[c.key] = top.slice(0, 5).map(([b, s]) => [chunks[b].key, +s.toFixed(4)]);
});

// ---------- glossary: configured domain terms + recurring proper names (mid-sentence capitalised phrases on 2+ pages) ----------
const CAPSTOP = new Set('The This That These Those He She It His Her They Their There Then When Where What Which Who Why How A An And But Or If In On At By For From To Of As Not No Nor Nothing Some One Two Three Four Five Six Seven Eight Nine Ten Each Every Both Later Before After Without With Through Here Most More Less Such Only Even Also Its Our We You Your I Do Does Did Is Are Was Were Be Been Being Any All Many Much Read Use See Summary Every Page Note January February March April May June July August September October November December Monday Tuesday Wednesday Thursday Friday Saturday Sunday'.split(' '));
const capRe = /(?<![\p{L}’'-])(\p{Lu}[\p{L}’'-]+(?:\s+(?:of|de|the|af|von|van|and|la|le)\s+\p{Lu}[\p{L}’'-]+|\s+\p{Lu}[\p{L}’'-]+){0,3})/gu;
const candPages = new Map(); const mid = new Map();
chunks.forEach((c) => { const txt = c.text;
  for (const m of txt.matchAll(capRe)) {
    const before = txt.slice(Math.max(0, m.index - 3), m.index);
    const initial = m.index === 0 || /([.!?:;"“”]\s*)$/.test(before);
    const words = m[1].replace(/[’']s$/, '').replace(/[’'-]+$/, '').split(/\s+/);
    while (words.length && CAPSTOP.has(words[0])) words.shift();
    const p = words.join(' ');
    if (!p || p.length < 4 || CAPSTOP.has(p) || /^[IVXLC]+$/.test(p)) continue;
    if (!initial || words.length > 1) mid.set(p, (mid.get(p) || 0) + 1);
    if (!candPages.has(p)) candPages.set(p, new Set()); candPages.get(p).add(c.urn);
  } });
const terms = new Map();
for (const t of SITE.glossaryTerms || []) terms.set(t, 'concept');
for (const [p, set] of candPages) if (set.size >= 2 && (mid.get(p) || 0) >= 2 && !terms.has(p)) terms.set(p, 'name');
const lower = chunks.map((c) => fold([c.title, c.heading, c.text].join(' \n ')));
const raw = chunks.map((c) => [c.title, c.heading, c.text].join(' \n '));
const glossary = [];
for (const [term, type] of terms) {
  const proper = type === 'name';
  const needle = proper ? term : fold(term);
  const re = new RegExp('(?<![\\p{L}\\p{N}])' + needle.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&') + '(?![\\p{L}\\p{N}])', 'u');
  const occ = []; chunks.forEach((c, d) => { if (re.test(proper ? raw[d] : lower[d])) occ.push(c); });
  if (!occ.length) continue;
  glossary.push({ term, type, chunkCount: occ.length, urnCount: new Set(occ.map((c) => c.urn)).size, occurrences: occ.slice(0, 40).map((c) => ({ urn: c.urn, lineId: c.lineId })) });
}
glossary.sort((a, b) => b.urnCount - a.urnCount || b.chunkCount - a.chunkCount || a.term.localeCompare(b.term));
glossary.splice(SITE.glossaryMax || 400);

// ---------- write ----------
await fs.mkdir('public/src', { recursive: true });
const files = {
  'chunks.json': { schema: INDEX_SCHEMA, version, count: chunks.length, chunks },
  'index.json': index,
  'crossrefs.json': { schema: INDEX_SCHEMA, version, method: 'tf-idf cosine; pages: centroid vectors, top 5 excluding self; via: best passage pair; passages: top 5 from other pages', pages: crossrefs, passages: passageXrefs },
  'glossary.json': { schema: INDEX_SCHEMA, version, count: glossary.length, terms: glossary },
};
const sizes = {};
for (const [fn, obj] of Object.entries(files)) { const s = JSON.stringify(obj); await fs.writeFile('public/' + fn, s); sizes[fn] = Buffer.byteLength(s); }
const manifest = {
  schema: INDEX_SCHEMA, name: SITE.repo, version, builtAt: new Date().toISOString(),
  source: { origin: corpus.origin, site: SITE.name, method: 'live sitemap.xml crawl of server-rendered pages', fetchedAt: corpus.fetchedAt, sitemapUrls: corpus.sitemapUrls, pathsInScope: corpus.pathsInScope, failedFetches: corpus.failed.length, corpusSha256: corpus.sha256, scope: SITE.scopeNote },
  pageCount: pages.length, sectionCount: pages.reduce((a, p) => a + p.sections.length, 0), chunkCount: chunks.length, vocabSize: vocab.length, textChars: corpus.textChars,
  crossrefCount, passageCrossrefCount: Object.values(passageXrefs).reduce((a, x) => a + x.length, 0), glossaryTerms: glossary.length,
  guardrails: ['distress', 'fortune', ...Object.keys(SITE.guards || {})],
  evalSummary: null,
  files: Object.fromEntries(Object.keys(files).map((fn) => [fn.replace('.json', ''), { url: BASE_URL + fn, bytes: sizes[fn] }])),
};
await fs.writeFile('public/manifest.json', JSON.stringify(manifest, null, 2));
for (const fn of ['site.mjs', 'text.mjs', 'retriever.mjs', 'verifier.mjs']) await fs.copyFile('src/' + fn, 'public/src/' + fn);
console.log(JSON.stringify({ version, pages: pages.length, chunks: chunks.length, vocab: vocab.length, crossrefCount, glossary: glossary.length, sizes }));
