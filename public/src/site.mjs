// Site configuration for theosophers-ai-index: crawl scope, stopwords, concept groups, glossary seeds and guardrails.
export const SITE = {
  name: 'theosophers.com', repo: 'theosophers-ai-index', origin: 'https://theosophers.com', urnPrefix: 'theosophers',
  include: ['.*'], exclude: [], minPages: 80, titleSuffix: '\\s*\\|\\s*(The Journal of the Theosophers|The Theosophers Society|Theosophers)$', extraStop: ['theosopher', 'theosophers'], scopeNote: 'All sitemap pages: manifesto, monograph, curriculum, handbook, fellowship and every journal essay and issue.',
  concepts: { alchemy: ['alchemy', 'alchemical', 'alchemist', 'transmutation'], prayer: ['prayer', 'pray', 'praying', 'devotion'], society: ['society', 'lodge', 'salon', 'fellowship', 'fellows'], mystic: ['mystic', 'mystical', 'mysticism', 'vision', 'visions'] },
  glossaryTerms: ['theosophy', 'theosopher', 'alchemy', 'transmutation', 'Signature of Things', 'Splendor Solis', 'Philadelphians', 'Theosophical Society', 'Jacob Böhme', 'Böhme', 'Swedenborg', 'William Law', 'Valentin Weigel', 'Jane Lead', 'Paracelsus', 'Kabbalah', 'Hermetic', 'esotericism', 'gnosis', 'Sophia', 'commentary', 'genealogy', 'succession'],
  guards: { occult: /\b(cast a spell|spells? (for|to)|summon (a |an )?(spirit|demon|angel)|channel (a |the )?spirit|astral projection|initiate me|make me an? (adept|initiate))\b/i }, guardMessages: { occult: 'This index will not teach a practice, a spell or an initiation. Ask what the society or its journal says instead.' },
};
