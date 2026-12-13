// Hybrid retriever: BM25 + TF-IDF cosine (with concept expansion and character-trigram fuzzy matching),
// fused by Reciprocal Rank Fusion, with guardrails, an explicit miss threshold and sentence-boundary quotes.
import { tokenize, expand, trigrams, dice, guard, extractQuote } from './text.mjs';

export const DEFAULTS = { k: 10, rrfK: 60, minCoverage: 0.5, minBm25: 1.5, expansionWeight: 0.35, fuzzyMin: 0.72 };

export function createRetriever(index, chunks, opts = {}) {
  const o = { ...DEFAULTS, ...(index.params || {}), ...opts };
  const termId = new Map(index.vocab.map((t, i) => [t, i]));
  const N = index.docCount;
  const maxIdf = Math.log(1 + (N - 0.5) / 0.5);
  let gramCache = null;

  function fuzzy(term) {
    if (term.length < 5 || /^\d+$/.test(term)) return null;
    if (term.length >= 6) {
      let pre = null;
      for (let i = 0; i < index.vocab.length; i++) { const v = index.vocab[i]; if (v.length > term.length && v.length <= term.length + 5 && v.startsWith(term) && (pre == null || index.idf[i] < index.idf[pre])) pre = i; }
      if (pre != null) return { id: pre, sim: 0.9 };
    }
    gramCache ||= index.vocab.map((t) => (t.length >= 4 ? trigrams(t) : null));
    const g = trigrams(term); let best = null, bestS = o.fuzzyMin;
    for (let i = 0; i < index.vocab.length; i++) {
      const vg = gramCache[i]; if (!vg || Math.abs(index.vocab[i].length - term.length) > 2) continue;
      const s = dice(g, vg); if (s > bestS) { bestS = s; best = i; }
    }
    return best == null ? null : { id: best, sim: bestS };
  }

  function analyse(query) {
    const uniq = [...new Set(tokenize(query))];
    const terms = new Map(); const originals = [];
    const add = (id, w, origin) => { const cur = terms.get(id); if (!cur || cur.w < w) terms.set(id, { id, w, origin }); };
    for (const t of uniq) {
      let id = termId.get(t), w = 1;
      if (id == null) { const f = fuzzy(t); if (f) { id = f.id; w = f.sim; } }
      originals.push({ term: t, id: id ?? null, idf: id == null ? maxIdf : index.idf[id] });
      if (id != null) add(id, w, t);
      for (const e of expand(t)) { const eid = termId.get(e); if (eid != null) add(eid, o.expansionWeight, t); }
    }
    return { toks: uniq, terms: [...terms.values()], originals };
  }

  function bm25(terms) {
    const s = new Float64Array(N); const { k1, b } = index.params;
    for (const { id, w } of terms) {
      const p = index.postings[id]; const idf = index.idf[id];
      for (let j = 0; j < p.length; j += 2) {
        const d = p[j], tf = p[j + 1];
        s[d] += w * idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * index.docLen[d] / index.avgDocLen));
      }
    }
    return s;
  }

  function cosine(terms) {
    const s = new Float64Array(N); let qn = 0;
    for (const { id, w } of terms) {
      const qw = w * index.idf[id]; qn += qw * qw;
      const p = index.postings[id];
      for (let j = 0; j < p.length; j += 2) s[p[j]] += qw * (1 + Math.log(p[j + 1])) * index.idf[id];
    }
    qn = Math.sqrt(qn) || 1;
    for (let d = 0; d < N; d++) if (s[d]) s[d] /= qn * index.norms[d];
    return s;
  }

  const rank = (arr) => [...arr.keys()].filter((i) => arr[i] > 0).sort((a, b) => arr[b] - arr[a]);

  function coverage(originals, docs) {
    let tot = 0; const per = new Map([...docs].map((d) => [d, 0]));
    for (const t of originals) {
      tot += t.idf;
      if (t.id == null) continue;
      const p = index.postings[t.id];
      for (let j = 0; j < p.length; j += 2) if (per.has(p[j])) per.set(p[j], per.get(p[j]) + t.idf);
    }
    return tot ? Math.max(0, ...per.values()) / tot : 0;
  }

  function search(query, k = o.k) {
    const g = guard(query);
    if (g) return { miss: true, guard: g.kind, reason: g.message, hits: [] };
    const a = analyse(query);
    if (!a.terms.length) return { miss: true, guard: null, reason: 'Not found in corpus.', hits: [], terms: a.toks };
    const sb = bm25(a.terms), sc = cosine(a.terms);
    const rb = rank(sb), rc = rank(sc);
    const fused = new Map();
    rb.forEach((d, r) => fused.set(d, (fused.get(d) || 0) + 1 / (o.rrfK + r + 1)));
    rc.forEach((d, r) => fused.set(d, (fused.get(d) || 0) + 1 / (o.rrfK + r + 1)));
    const order = [...fused.entries()].sort((x, y) => y[1] - x[1]).slice(0, k);
    const top3 = new Set(order.slice(0, 3).map(([d]) => d));
    const cov = coverage(a.originals, top3);
    const topBm25 = rb.length ? sb[rb[0]] : 0;
    const hits = order.map(([d, rrf]) => {
      const c = chunks[d];
      return { key: c.key, urn: c.urn, lineId: c.lineId, url: c.url, title: c.title, heading: c.heading, quote: extractQuote(c.text, a.toks), rrf: +rrf.toFixed(5), bm25: +sb[d].toFixed(3), cosine: +sc[d].toFixed(4), doc: d };
    });
    const miss = cov < o.minCoverage || topBm25 < o.minBm25;
    return { miss, guard: null, reason: miss ? 'Not found in corpus.' : null, coverage: +cov.toFixed(3), topBm25: +topBm25.toFixed(3), terms: a.toks, hits: miss ? [] : hits, candidates: miss ? hits : undefined };
  }

  return { search, analyse };
}
