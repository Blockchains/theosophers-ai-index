// Deterministic verbatim quote + URN verifier.
// verifyClaims(claims, chunksByKey) -> { ok, total, valid, results: [{ ok, index, urn, lineId, error?, detail? }] }
import { normQuote } from './text.mjs';

export const QUOTE_FIELDS = ['text', 'heading', 'title'];

export function chunkText(chunk) {
  return QUOTE_FIELDS.map((f) => chunk[f] || '').join(' \n ');
}

export function indexChunks(chunks) {
  const m = new Map();
  for (const c of chunks) m.set(c.urn + '#' + c.lineId, c);
  return m;
}

function longestPrefix(q, hay) {
  const words = q.split(' '); let lo = 0, hi = words.length;
  while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (hay.includes(words.slice(0, mid).join(' '))) lo = mid; else hi = mid - 1; }
  return { matchedWords: lo, totalWords: words.length, firstMismatch: words[lo] ?? null };
}

export function verifyClaims(claims, chunksByKey, { minQuoteWords = 3 } = {}) {
  const lookup = chunksByKey instanceof Map ? chunksByKey : new Map(Object.entries(chunksByKey || {}));
  const urns = new Set([...lookup.keys()].map((k) => k.split('#')[0]));
  const results = [];
  if (!Array.isArray(claims)) return { ok: false, total: 0, valid: 0, results: [{ ok: false, index: -1, error: 'claims-not-array' }] };
  claims.forEach((c, index) => {
    const base = { index, urn: c?.urn ?? null, lineId: c?.lineId ?? null };
    if (!c || typeof c.quote !== 'string' || typeof c.urn !== 'string' || typeof c.lineId !== 'string') return results.push({ ...base, ok: false, error: 'malformed-claim', detail: 'claim needs string quote, urn, lineId' });
    if (!urns.has(c.urn)) return results.push({ ...base, ok: false, error: 'unknown-urn' });
    const chunk = lookup.get(c.urn + '#' + c.lineId);
    if (!chunk) return results.push({ ...base, ok: false, error: 'unknown-lineId' });
    const q = normQuote(c.quote);
    if (q.split(' ').filter(Boolean).length < minQuoteWords) return results.push({ ...base, ok: false, error: 'quote-too-short', detail: 'quote must be at least ' + minQuoteWords + ' words' });
    const hay = normQuote(chunkText(chunk));
    if (!hay.includes(q)) {
      let foundIn = null;
      for (const [k, other] of lookup) if (normQuote(chunkText(other)).includes(q)) { foundIn = k; break; }
      return results.push({ ...base, ok: false, error: foundIn ? 'quote-in-other-passage' : 'quote-not-verbatim', detail: foundIn ? 'quote found at ' + foundIn : longestPrefix(q, hay) });
    }
    results.push({ ...base, ok: true });
  });
  const valid = results.filter((r) => r.ok).length;
  return { ok: valid === claims.length && claims.length > 0, total: claims.length, valid, results };
}
