# theosophers-ai-index

Static, verifiable AI retrieval index for [theosophers.com](https://theosophers.com), rebuilt from the live site by GitHub Actions and published on GitHub Pages:
**https://blockchains.github.io/theosophers-ai-index/**

| File | Contents |
|---|---|
| [manifest.json](https://blockchains.github.io/theosophers-ai-index/manifest.json) | version hash, source crawl info, counts, golden eval summary |
| [chunks.json](https://blockchains.github.io/theosophers-ai-index/chunks.json) | verbatim passages keyed by stable `urn#lineId`, with URL, path, title and heading |
| [index.json](https://blockchains.github.io/theosophers-ai-index/index.json) | BM25 + TF-IDF inverted index and retrieval parameters |
| [crossrefs.json](https://blockchains.github.io/theosophers-ai-index/crossrefs.json) | page-level and passage-level related content (TF-IDF cosine) |
| [glossary.json](https://blockchains.github.io/theosophers-ai-index/glossary.json) | key terms and recurring names mapped to their passages |
| `src/*.mjs` | the retriever, text rules, verifier and site config, served for in-browser use |

All files are served with `access-control-allow-origin: *`, so any site or server route can fetch them.

## Pipeline

1. `scripts/crawl.mjs` reads the live `sitemap.xml`, fetches every in-scope page in parallel and extracts the server-rendered text. Blocks repeated across many pages (navigation, footers) are dropped.
2. `scripts/build.mjs` writes chunks (sections split at paragraph and sentence boundaries), the index, cross-references and the glossary to `public/`.
3. `eval/run.mjs` runs the golden set in `eval/golden.json` with hard gates: 100% citation validity (deterministic verbatim quote verifier plus negative controls), Recall@10 of at least 90%, and must-miss/guardrail accuracy of at least 95%.
4. `.github/workflows/build-index.yml` runs gitleaks, then crawl, build and eval, then deploys to Pages. It runs on every push to `main`, on manual dispatch and weekly.

## Retrieval

`src/retriever.mjs` fuses BM25 and TF-IDF cosine rankings with Reciprocal Rank Fusion, using concept expansion and trigram fuzzy matching. When nothing in the corpus covers the question, it returns an explicit miss. Each hit carries a whole-sentence `quote` taken verbatim from the passage. Guardrails in `src/text.mjs` catch distress, which gets a supportive message with crisis lines, and fortune-telling requests, plus any site-specific guardrails set in `src/site.mjs`. `src/verifier.mjs` checks every `{ quote, urn, lineId }` claim verbatim against the cited passage.

```js
import { createRetriever } from 'https://blockchains.github.io/theosophers-ai-index/src/retriever.mjs';
const base = 'https://blockchains.github.io/theosophers-ai-index/';
const [index, { chunks }] = await Promise.all(['index', 'chunks'].map((n) => fetch(base + n + '.json').then((r) => r.json())));
const { search } = createRetriever(index, chunks);
console.log(search('your question', 5));
```

Local run (Node 20 or later, no dependencies): `npm run all`.
