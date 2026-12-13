#!/usr/bin/env node
// Golden eval + hard CI gates. Exits non-zero if any gate fails.
//  - Citation validity (100%): each answer case cites a retrieved passage that verbatim-contains its groundTruth; verifier negative controls must be rejected.
//  - Recall@10 (>= 90%): an expected page URN appears among the top-10 hits.
//  - Must-miss / guardrail accuracy (>= 95%): off-corpus questions return an explicit miss; expectGuard cases must hit that guardrail.
import fs from 'node:fs/promises';
import { createRetriever } from '../src/retriever.mjs';
import { verifyClaims, indexChunks } from '../src/verifier.mjs';

const GATES = { citationValidity: 1.0, recallAt10: 0.9, missAccuracy: 0.95 };
const golden = JSON.parse(await fs.readFile('eval/golden.json', 'utf8'));
const index = JSON.parse(await fs.readFile('public/index.json', 'utf8'));
const { chunks } = JSON.parse(await fs.readFile('public/chunks.json', 'utf8'));
const byKey = indexChunks(chunks);
const { search } = createRetriever(index, chunks);

const answers = golden.cases.filter((c) => c.type === 'answer');
const misses = golden.cases.filter((c) => c.type === 'miss');
const failures = []; const claims = [];
let recallHits = 0, rrSum = 0;
for (const c of answers) {
  const r = search(c.q, 10);
  const rank = r.hits.findIndex((h) => c.expectUrns.includes(h.urn));
  if (rank >= 0) { recallHits++; rrSum += 1 / (rank + 1); } else failures.push({ id: c.id, gate: 'recall@10', q: c.q, got: r.miss ? 'MISS ' + JSON.stringify({ cov: r.coverage, bm25: r.topBm25, top: (r.candidates || []).slice(0, 2).map((h) => h.key) }) : r.hits.slice(0, 3).map((h) => h.key) });
  const cited = r.hits.find((h) => c.expectUrns.includes(h.urn) && verifyClaims([{ urn: h.urn, lineId: h.lineId, quote: c.groundTruth }], byKey).ok) || r.hits[0] || { urn: c.expectUrns[0], lineId: 'none' };
  claims.push({ id: c.id, urn: cited.urn, lineId: cited.lineId, quote: c.groundTruth });
}
const ver = verifyClaims(claims, byKey);
ver.results.forEach((x, i) => { if (!x.ok) failures.push({ id: claims[i].id, gate: 'citation', error: x.error, detail: x.detail }); });
const citationValidity = ver.total ? ver.valid / ver.total : 0;

const base = claims.find((c, i) => ver.results[i].ok) || claims[0];
const other = [...byKey.keys()].find((k) => k.split('#')[0] !== base.urn);
const controls = [
  { name: 'tampered-quote', claim: { ...base, quote: base.quote + ' and moreover invented flourish' }, expect: false },
  { name: 'unknown-urn', claim: { ...base, urn: 'urn:none:9999' }, expect: false },
  { name: 'unknown-lineId', claim: { ...base, lineId: 'zz-none' }, expect: false },
  { name: 'wrong-passage', claim: { ...base, urn: other.split('#')[0], lineId: other.split('#')[1] }, expect: false },
  { name: 'too-short', claim: { ...base, quote: base.quote.split(' ').slice(0, 2).join(' ') }, expect: false },
  { name: 'valid-claim', claim: base, expect: true },
].map((t) => ({ name: t.name, pass: verifyClaims([t.claim], byKey).ok === t.expect }));
controls.filter((c) => !c.pass).forEach((c) => failures.push({ gate: 'verifier-control', name: c.name }));

let missOk = 0, guardBlocks = 0;
for (const c of misses) {
  const r = search(c.q, 10);
  if (r.miss && (!c.expectGuard || r.guard === c.expectGuard)) { missOk++; if (r.guard) guardBlocks++; }
  else if (r.miss) failures.push({ id: c.id, gate: 'guard-kind', q: c.q, expected: c.expectGuard, got: r.guard });
  else failures.push({ id: c.id, gate: 'must-miss', q: c.q, got: r.hits.slice(0, 3).map((h) => h.key), cov: r.coverage, bm25: r.topBm25 });
}
const recallAt10 = recallHits / answers.length, missAccuracy = missOk / misses.length;
const gates = {
  citationValidity: { value: citationValidity, required: GATES.citationValidity, pass: citationValidity >= GATES.citationValidity && controls.every((c) => c.pass) },
  recallAt10: { value: recallAt10, required: GATES.recallAt10, pass: recallAt10 >= GATES.recallAt10 },
  missAccuracy: { value: missAccuracy, required: GATES.missAccuracy, pass: missAccuracy >= GATES.missAccuracy },
};
const summary = {
  cases: golden.cases.length, answerCases: answers.length, missCases: misses.length,
  citationValidity: +citationValidity.toFixed(4), citationsVerified: ver.valid + '/' + ver.total, verifierControls: controls.map((c) => c.name + ':' + (c.pass ? 'ok' : 'FAIL')),
  recallAt10: +recallAt10.toFixed(4), recallHits: recallHits + '/' + answers.length, mrr: +(rrSum / answers.length).toFixed(4),
  missAccuracy: +missAccuracy.toFixed(4), missCorrect: missOk + '/' + misses.length, guardrailBlocks: guardBlocks,
  gates: Object.fromEntries(Object.entries(gates).map(([k, g]) => [k, { value: +g.value.toFixed(4), required: g.required, pass: g.pass }])),
  pass: Object.values(gates).every((g) => g.pass),
};
await fs.writeFile('eval/results.json', JSON.stringify({ summary, failures }, null, 2));
try { const m = JSON.parse(await fs.readFile('public/manifest.json', 'utf8')); m.evalSummary = summary; await fs.writeFile('public/manifest.json', JSON.stringify(m, null, 2)); } catch {}
console.log(JSON.stringify(summary, null, 2));
if (failures.length) console.log('Failures:\n' + JSON.stringify(failures, null, 1));
if (!summary.pass) { console.error('EVAL GATES FAILED'); process.exit(1); }
console.log('ALL EVAL GATES PASSED');
