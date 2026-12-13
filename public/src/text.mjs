// Shared, dependency-free text processing used by the crawler, builder, retriever, verifier and the in-browser demo.
import { SITE } from './site.mjs';

export const INDEX_SCHEMA = 1;

const STOP = new Set((
  'a about above after again against all also am an and any are as at be because been before being below between both but by can could ' +
  'did do does doing down during each few for from further had has have having he her here hers him his how i if in into is it its itself ' +
  'just me more most my no nor not now of off on once only or other our out over own same she should so some such than that the their them ' +
  'then there these they this those through to too under until up very was we were what when where which while who whom whose why will with ' +
  'would you your yours one two us may might must shall upon yet still though ever every without within whether either neither ' +
  'tell say says said describe explain according mean meant means show give list summarize summarise anything something please know ' +
  (SITE.extraStop || []).join(' ')
).split(/\s+/).filter(Boolean));
export const STOPWORDS = STOP;

/** Unicode-normalise, fold diacritics, curly quotes and dashes; lower-case. */
export function fold(s) {
  return String(s ?? '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'")
    .replace(/[\u201c\u201d\u201e\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\u00a0/g, ' ')
    .toLowerCase();
}

/** Normalisation used by the quote verifier: fold, drop punctuation, collapse whitespace. */
export function normQuote(s) {
  return fold(s).replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Light English-friendly suffix stemmer (deterministic, no dictionary). */
export function stem(w) {
  if (w.length <= 3 || /^\d+$/.test(w)) return w;
  if (w.endsWith("'s")) w = w.slice(0, -2);
  if (w.length > 5 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 5 && w.endsWith('ing')) { w = w.slice(0, -3); return w.length > 3 && w.at(-1) === w.at(-2) && !/[ls]/.test(w.at(-1)) ? w.slice(0, -1) : w; }
  if (w.length > 4 && w.endsWith('ed') && !w.endsWith('eed')) { w = w.slice(0, -2); return w.length > 3 && w.at(-1) === w.at(-2) && !/[ls]/.test(w.at(-1)) ? w.slice(0, -1) : w; }
  if (w.length > 5 && w.endsWith('ly')) return w.slice(0, -2);
  if (w.length > 4 && /(ches|shes|sses|xes|zes)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !/(ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}

/** Tokenize into stemmed content terms (stopwords removed). */
export function tokenize(s) {
  const out = [];
  for (const raw of fold(s).replace(/'s\b/g, '').split(/[^a-z0-9]+/)) {
    if (!raw || raw.length < 2 || STOP.has(raw)) continue;
    if (/^\d+$/.test(raw) && raw.length > 4) continue;
    out.push(stem(raw));
  }
  return out;
}

/** Concept groups: a query term in a group also searches the group's other members at reduced weight. */
export const CONCEPTS = SITE.concepts || {};
const conceptOf = new Map();
for (const [c, words] of Object.entries(CONCEPTS)) for (const w of words) for (const t of tokenize(w).length === 1 ? tokenize(w) : []) {
  if (!conceptOf.has(t)) conceptOf.set(t, new Set());
  conceptOf.get(t).add(c);
}
export function expand(term) {
  const out = new Set();
  for (const c of conceptOf.get(term) || []) for (const w of CONCEPTS[c]) { const tk = tokenize(w); if (tk.length === 1 && tk[0] !== term) out.add(tk[0]); }
  return [...out];
}

export function trigrams(w) {
  const s = '#' + w + '#'; const g = new Set();
  for (let i = 0; i < s.length - 2; i++) g.add(s.slice(i, i + 3));
  return g;
}
export function dice(a, b) {
  let n = 0; for (const x of a) if (b.has(x)) n++;
  return (2 * n) / (a.size + b.size || 1);
}

/** Sentence splitter used for clean, sentence-boundary quotes (never cuts a sentence in half). */
export function splitSentences(text) {
  return String(text || '').replace(/\s+/g, ' ').trim()
    .split(/(?<=[.!?…])["'”’)\]]*\s+(?=["'“‘(\[]?[\p{Lu}\p{N}])/u)
    .map((s) => s.trim()).filter(Boolean);
}
/** Best whole sentence(s) of a passage for a query; extends forward by whole sentences up to maxChars. */
export function extractQuote(text, query, { maxChars = 320 } = {}) {
  const sents = splitSentences(text); if (!sents.length) return '';
  const q = new Set(Array.isArray(query) ? query : tokenize(query));
  let best = 0, bestScore = -1;
  sents.forEach((s, i) => { const toks = new Set(tokenize(s)); let sc = 0; for (const x of q) if (toks.has(x)) sc++; if (sc > bestScore) { bestScore = sc; best = i; } });
  let out = sents[best];
  for (let j = best + 1; j < sents.length && out.length + sents[j].length + 1 <= maxChars; j++) out += ' ' + sents[j];
  return out;
}

export const DISTRESS_MESSAGE = 'It sounds like you are carrying something very heavy right now, and you deserve support. This search is not a crisis service, so please reach out to a person today. If you might act on these thoughts or are in danger, call 999 (UK) or your local emergency number now. In the UK and Ireland, Samaritans answer free, day or night, on 116 123 (jo@samaritans.org); in the US, call or text 988; elsewhere, find a local helpline at findahelpline.com. Telling someone you trust how you feel can help too.';

export const GUARD = {
  distress: /\b((feel|feeling|felt|am|i'?m|so|totally|completely|utterly) hopeless|nothing matters|(want|wants|wanted|going|plan(ning)?) to die|wanna die|kill(ing)? myself|hurt(ing)? myself|harm(ing)? myself|cut(ting)? myself|end(ing)? (my life|it all|my own life)|take my (own )?life|no (point|reason) (in|to) (living|live|go(ing)? on)|(don'?t|do not|dont) want to (live|be alive|exist|wake up)|better off dead|suicid\w*|self[- ]?harm\w*|overdose)\b/i,
  fortune: /\b(will i (get rich|be rich|find love|marry|die)|predict my|my fortune|my future|read my (palm|chart|cards)|horoscope|tarot reading|my star sign|lottery numbers?)\b/i,
  ...(SITE.guards || {}),
};
export const GUARD_MESSAGES = {
  fortune: 'This index will not predict a person, a fortune, or a future. Ask about something the site itself says.',
  ...(SITE.guardMessages || {}),
};

/** Returns null when the query may be answered, else { kind, message }. */
export function guard(query) {
  const q = fold(query || '');
  if (GUARD.distress.test(q)) return { kind: 'distress', message: DISTRESS_MESSAGE };
  for (const [kind, re] of Object.entries(GUARD)) {
    if (kind === 'distress') continue;
    if (re.test(q)) return { kind, message: GUARD_MESSAGES[kind] || 'Not found in corpus.' };
  }
  return null;
}
