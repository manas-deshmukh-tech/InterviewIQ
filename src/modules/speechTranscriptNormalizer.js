/**
 * InterviewIQ Speech Recognition Locale, Context Disambiguation & Transcript Normalization
 *
 * Priorities:
 * 1. Improve Indian English (en-IN) & general English accent support via browser SpeechRecognition config.
 * 2. Join clearly spoken letter-by-letter abbreviations (e.g. "I M C C" -> "IMCC", "M C A" -> "MCA", "S Q L" -> "SQL").
 * 3. Use acoustic N-best alternatives ONLY when backed by recognizer output and surrounding domain context.
 * 4. Preserve original meaning: NEVER blindly guess/insert missing letters (e.g. standalone "ICC" stays "ICC")
 *    and NEVER overcorrect ordinary English words that resemble acronyms.
 */

export const STORAGE_SPEECH_LANG = 'ai_interview_speech_lang_v1';

export const SUPPORTED_SPEECH_LANGS = [
  { code: 'en-IN', label: 'English (India)' },
  { code: 'en-US', label: 'English (US)' },
  { code: 'en-GB', label: 'English (UK)' }
];

const VALID_LANG_CODES = new Set(SUPPORTED_SPEECH_LANGS.map((l) => l.code));

export function readSpeechLangPref(storage = globalThis?.localStorage) {
  try {
    if (!storage || typeof storage.getItem !== 'function') return null;
    const saved = String(storage.getItem(STORAGE_SPEECH_LANG) || '').trim();
    return VALID_LANG_CODES.has(saved) ? saved : null;
  } catch {
    return null;
  }
}

export function writeSpeechLangPref(lang, storage = globalThis?.localStorage) {
  try {
    if (!storage || typeof storage.setItem !== 'function') return false;
    if (!VALID_LANG_CODES.has(lang)) return false;
    storage.setItem(STORAGE_SPEECH_LANG, lang);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve best Web Speech recognition locale (en-IN, en-GB, or en-US).
 */
export function resolveRecognitionLang({
  preferredLang = null,
  navigatorObj = globalThis?.navigator,
  timeZone = null,
  storage = globalThis?.localStorage
} = {}) {
  if (preferredLang && VALID_LANG_CODES.has(preferredLang)) {
    return preferredLang;
  }

  const stored = readSpeechLangPref(storage);
  if (stored) {
    return stored;
  }

  const languages = Array.isArray(navigatorObj?.languages)
    ? navigatorObj.languages.map((l) => String(l || '').toLowerCase())
    : [];
  const primaryNav = String(navigatorObj?.language || '').toLowerCase();

  if (primaryNav === 'en-in' || languages.some((l) => l === 'en-in' || l.startsWith('en-in-'))) {
    return 'en-IN';
  }

  let resolvedTz = timeZone;
  if (!resolvedTz) {
    try {
      resolvedTz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch {
      resolvedTz = '';
    }
  }
  const tzLower = String(resolvedTz).toLowerCase();
  const isEnglishOrUnset = !primaryNav || primaryNav.startsWith('en');
  if (isEnglishOrUnset && (tzLower === 'asia/kolkata' || tzLower === 'asia/calcutta')) {
    return 'en-IN';
  }

  if (primaryNav === 'en-gb' || primaryNav.startsWith('en-gb-')) {
    return 'en-GB';
  }

  return 'en-US';
}

// Known initialisms when transcribed letter-by-letter (every letter is present in input).
export const SPACED_INITIALISMS = {
  imcc: 'IMCC',
  icc: 'ICC',
  mes: 'MES',
  mesimcc: 'MES IMCC',
  mca: 'MCA',
  bca: 'BCA',
  mcaai: 'MCA',
  mba: 'MBA',
  btech: 'B.Tech',
  mtech: 'M.Tech',
  bsc: 'B.Sc',
  msc: 'M.Sc',
  ai: 'AI',
  ml: 'ML',
  dl: 'DL',
  nlp: 'NLP',
  llm: 'LLM',
  llms: 'LLMs',
  sql: 'SQL',
  nosql: 'NoSQL',
  mysql: 'MySQL',
  api: 'API',
  apis: 'APIs',
  html: 'HTML',
  css: 'CSS',
  http: 'HTTP',
  https: 'HTTPS',
  ui: 'UI',
  ux: 'UX',
  db: 'DB',
  dbms: 'DBMS',
  rdbms: 'RDBMS',
  oop: 'OOP',
  oops: 'OOPS',
  crud: 'CRUD',
  json: 'JSON',
  jwt: 'JWT',
  sdlc: 'SDLC',
  cicd: 'CI/CD',
  ide: 'IDE',
  sdk: 'SDK',
  dom: 'DOM',
  rest: 'REST',
  grpc: 'gRPC',
  aws: 'AWS',
  gcp: 'GCP',
  cv: 'CV',
  os: 'OS',
  js: 'JS',
  ts: 'TS',
  vs: 'VS',
  dsa: 'DSA'
};

// Strictly unambiguous standalone acronyms (no collisions with everyday English words)
const UNAMBIGUOUS_STANDALONE_CASE = {
  imcc: 'IMCC',
  mca: 'MCA',
  bca: 'BCA',
  mba: 'MBA',
  btech: 'B.Tech',
  mtech: 'M.Tech',
  sql: 'SQL',
  nosql: 'NoSQL',
  mysql: 'MySQL',
  postgresql: 'PostgreSQL',
  mongodb: 'MongoDB',
  html: 'HTML',
  css: 'CSS',
  http: 'HTTP',
  https: 'HTTPS',
  api: 'API',
  apis: 'APIs',
  json: 'JSON',
  jwt: 'JWT',
  rdbms: 'RDBMS',
  dbms: 'DBMS',
  crud: 'CRUD',
  sdlc: 'SDLC',
  nlp: 'NLP',
  llm: 'LLM',
  llms: 'LLMs',
  aws: 'AWS',
  gcp: 'GCP',
  fastapi: 'FastAPI',
  graphql: 'GraphQL',
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  github: 'GitHub',
  gitlab: 'GitLab',
  python: 'Python'
};

const EDUCATION_CONTEXT_WORDS = [
  'imcc', 'mes', 'mca', 'bca', 'mba', 'btech', 'mtech', 'college', 'institute',
  'university', 'pune', 'degree', 'graduation', 'postgraduate', 'masters', 'bachelor',
  'student', 'campus', 'autonomous', 'education', 'academics', 'introduce yourself',
  'tell me about yourself', 'background'
];

const TECH_CONTEXT_WORDS = [
  'software', 'developer', 'engineer', 'programming', 'code', 'coding', 'backend',
  'frontend', 'fullstack', 'database', 'query', 'schema', 'table', 'api', 'endpoint',
  'server', 'http', 'html', 'css', 'javascript', 'typescript', 'python', 'java',
  'react', 'node', 'sql', 'mysql', 'postgresql', 'mongodb', 'machine learning', 'ai',
  'ml', 'nlp', 'data', 'model', 'framework', 'project', 'architecture', 'system'
];

export const INTERVIEW_VOCAB_TERMS = [
  'IMCC', 'MES IMCC', 'MCA', 'BCA', 'AI', 'ML', 'SQL', 'MySQL', 'PostgreSQL',
  'NoSQL', 'MongoDB', 'API', 'HTML', 'CSS', 'HTTP', 'HTTPS', 'JSON', 'JWT',
  'JavaScript', 'TypeScript', 'Python', 'React', 'Node.js', 'FastAPI', 'RDBMS',
  'DBMS', 'OOP', 'CRUD', 'REST API', 'GraphQL', 'CI/CD', 'GitHub'
];

function buildContextString(priorTranscript = '', sessionContext = {}) {
  return [
    priorTranscript,
    sessionContext?.questionText,
    sessionContext?.role,
    sessionContext?.category
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

function hasAnyTerm(haystack, terms) {
  return terms.some((term) => haystack.includes(term));
}

/**
 * Join spaced or dotted single-letter sequences like:
 * - "I M C C" -> "IMCC"
 * - "I. M. C. C." -> "IMCC"
 * - "A I" -> "AI"
 * - "M C A" -> "MCA"
 * - "S Q L" -> "SQL"
 * Leaves "I am", "I see", "a laptop", "5 ml", and "I, C" untouched.
 */
function mergeSpacedInitialisms(text) {
  // Dotted initialisms like "I.M.C.C.", "I. M. C. C.", "A.I.", "U.I."
  let out = text.replace(/\b([A-Za-z])\.(?:\s*([A-Za-z])\.){1,6}/g, (match) => {
    const collapsed = match.replace(/[\s.]+/g, '').toLowerCase();
    if (SPACED_INITIALISMS[collapsed]) {
      return SPACED_INITIALISMS[collapsed];
    }
    return match;
  });

  // Space-separated single letters like "I M C C", "m c a", "s q l", "a i"
  out = out.replace(
    /(^|[\s([{"'])([A-Za-z](?:\s+[A-Za-z]){1,6})(?=$|[\s.,!?;:)\]}"'])/g,
    (fullMatch, prefix, letterRun, offset, fullStr) => {
      const tokens = letterRun.trim().split(/\s+/);
      const compact = tokens.join('').toLowerCase();
      const target = SPACED_INITIALISMS[compact];
      if (!target) return fullMatch;

      // Guard "m l" after a number (e.g. "5 ml" -> milliliters, keep lowercase)
      if (compact === 'ml') {
        const beforeText = fullStr.slice(Math.max(0, offset - 12), offset + prefix.length);
        if (/\d+(?:\.\d+)?\s*$/.test(beforeText)) {
          return fullMatch;
        }
      }

      // Guard lowercase "a i" unless clearly accented/isolated tech phrasing or uppercase
      if (compact === 'ai') {
        const bothLower = letterRun === 'a i';
        if (bothLower) {
          const surrounding = fullStr.toLowerCase();
          if (!hasAnyTerm(surrounding, TECH_CONTEXT_WORDS) && !/\b(?:an|using|with|in|into|for|about|by|on)\s+a i\b/i.test(fullStr)) {
            return fullMatch;
          }
        }
      }

      // Guard "os" ("o s") unless uppercase or tech context
      if (compact === 'os' && letterRun === 'o s') {
        if (!hasAnyTerm(fullStr.toLowerCase(), TECH_CONTEXT_WORDS)) {
          return fullMatch;
        }
      }

      return `${prefix}${target}`;
    }
  );

  return out;
}

/**
 * Normalize unambiguous split technical compounds and safe standalone acronyms
 * without overcorrecting ordinary words (such as "react" as a verb or "rest" as a noun).
 */
export function normalizeSpeechTranscript(rawText, { priorTranscript = '', sessionContext = {} } = {}) {
  const input = String(rawText ?? '').replace(/\s+/g, ' ').trim();
  if (!input) return '';

  let normalized = mergeSpacedInitialisms(input);
  const fullContext = `${buildContextString(priorTranscript, sessionContext)} ${normalized.toLowerCase()}`;
  const isTechContext = hasAnyTerm(fullContext, TECH_CONTEXT_WORDS);

  // Split multi-word technical terms (unambiguous compounds)
  const compoundRules = [
    [/\bmy\s+s\s*q\s*l\b/gi, 'MySQL'],
    [/\bmy\s+sequel\b/gi, 'MySQL'],
    [/\bno\s+s\s*q\s*l\b/gi, 'NoSQL'],
    [/\bno\s+sequel\b/gi, 'NoSQL'],
    [/\bpost\s*gre\s*s\s*q\s*l\b/gi, 'PostgreSQL'],
    [/\bpost\s*gray\s+sql\b/gi, 'PostgreSQL'],
    [/\bpost\s*gres\b/gi, 'PostgreSQL'],
    [/\bmongo\s+d\s*b\b/gi, 'MongoDB'],
    [/\bjava\s+script\b/gi, 'JavaScript'],
    [/\btype\s+script\b/gi, 'TypeScript'],
    [/\bnode\s+dot\s+j\s*s\b/gi, 'Node.js'],
    [/\bnode\s+j\s*s\b/gi, 'Node.js'],
    [/\breact\s+dot\s+j\s*s\b/gi, 'React.js'],
    [/\breact\s+j\s*s\b/gi, 'React.js'],
    [/\bnext\s+dot\s+j\s*s\b/gi, 'Next.js'],
    [/\bnext\s+j\s*s\b/gi, 'Next.js'],
    [/\bfast\s+a\s*p\s*i\b/gi, 'FastAPI'],
    [/\bgraph\s*q\s*l\b/gi, 'GraphQL'],
    [/\bgit\s+hub\b/gi, 'GitHub'],
    [/\bgit\s+lab\b/gi, 'GitLab'],
    [/\bv\s*s\s+code\b/gi, 'VS Code'],
    [/\brest\s+apis?\b/gi, (m) => (m.toLowerCase().endsWith('apis') ? 'REST APIs' : 'REST API')],
    [/\bc\s*i\s*\/\s*c\s*d\b/gi, 'CI/CD']
  ];

  for (const [pattern, replacement] of compoundRules) {
    normalized = normalized.replace(pattern, replacement);
  }

  // Canonical casing for unambiguous technical/college acronyms and terms
  normalized = normalized.replace(/\b([A-Za-z]{2,15})\b/g, (word, _g, offset, str) => {
    const lower = word.toLowerCase();
    if (UNAMBIGUOUS_STANDALONE_CASE[lower]) {
      return UNAMBIGUOUS_STANDALONE_CASE[lower];
    }
    // Context-aware casing for terms that can also be ordinary English words
    if (lower === 'react' && isTechContext) {
      const after = str.slice(offset + word.length, offset + word.length + 18).toLowerCase();
      const before = str.slice(Math.max(0, offset - 18), offset).toLowerCase();
      // Only treat "react" as framework if not plainly verbal ("how users react", "to react", "will react", "reacts")
      if (!/\b(?:to|will|would|can|could|should|did|do|does|might|they|users|people)\s+$/.test(before) &&
          !/^\s+(?:to|when|if|well|fast|quickly|positively|negatively)\b/.test(after)) {
        return 'React';
      }
    }
    if (lower === 'ai' && !/^[A-Z]/.test(word)) {
      return 'AI';
    }
    if (lower === 'ui' || lower === 'ux') {
      return word.toUpperCase();
    }
    return word;
  });

  return normalized.replace(/\s+/g, ' ').trim();
}

/**
 * Inspect Web Speech N-best alternatives (result[0..k]) and select a better
 * acoustic alternative ONLY when:
 * 1. The recognizer itself heard that alternative (never invented),
 * 2. Its confidence is competitive with top-1 (or browser omits confidence), and
 * 3. Domain context favors the technical / institution term over a homophone or dropped letter.
 */
export function selectBestRecognitionAlternative(alternatives = [], { priorTranscript = '', sessionContext = {} } = {}) {
  if (!Array.isArray(alternatives) || alternatives.length === 0) {
    return { transcript: '', rawTranscript: '', confidence: 0, selectedIndex: 0 };
  }

  const normalizedAlts = alternatives
    .map((alt, idx) => ({
      index: idx,
      transcript: String(alt?.transcript ?? ''),
      confidence: typeof alt?.confidence === 'number' ? alt.confidence : 0
    }))
    .filter((a) => a.transcript.trim().length > 0);

  if (normalizedAlts.length === 0) {
    return { transcript: '', rawTranscript: '', confidence: 0, selectedIndex: 0 };
  }

  const primary = normalizedAlts[0];
  if (normalizedAlts.length === 1) {
    return {
      rawTranscript: primary.transcript,
      transcript: primary.transcript,
      confidence: primary.confidence,
      selectedIndex: 0
    };
  }

  const fullContext = `${buildContextString(priorTranscript, sessionContext)} ${primary.transcript.toLowerCase()}`;
  const isEduContext = hasAnyTerm(fullContext, EDUCATION_CONTEXT_WORDS);
  const isTechCtx = hasAnyTerm(fullContext, TECH_CONTEXT_WORDS);

  function scoreAlternative(alt) {
    const cleanNorm = normalizeSpeechTranscript(alt.transcript, { priorTranscript, sessionContext });
    let score = 0;

    if (isEduContext) {
      if (/\bIMCC\b/.test(cleanNorm)) score += 3;
      if (/\bMCA\b|\bBCA\b|\bMES\b/.test(cleanNorm)) score += 2;
    }
    if (isTechCtx) {
      const techHits = cleanNorm.match(/\b(?:SQL|MySQL|PostgreSQL|NoSQL|MongoDB|API|APIs|HTML|CSS|HTTP|HTTPS|JavaScript|TypeScript|Python|React|FastAPI|GraphQL|AI|ML|NLP|LLM|RDBMS|DBMS)\b/g);
      if (techHits) score += techHits.length * 1.5;
    }

    return score;
  }

  const primaryScore = scoreAlternative(primary);
  let best = primary;
  let bestScore = primaryScore;

  for (let i = 1; i < normalizedAlts.length; i++) {
    const candidate = normalizedAlts[i];
    // Respect acoustic confidence window when browser reports numeric confidences
    if (primary.confidence > 0 && candidate.confidence > 0) {
      if (candidate.confidence < 0.35 || (primary.confidence - candidate.confidence) > 0.25) {
        continue;
      }
    }
    const altScore = scoreAlternative(candidate);
    if (altScore > bestScore) {
      best = candidate;
      bestScore = altScore;
    }
  }

  return {
    rawTranscript: best.transcript,
    transcript: best.transcript,
    confidence: best.confidence,
    selectedIndex: best.index
  };
}

/**
 * Merge finalized transcript segments cleanly while preventing duplicate boundary
 * overlap (e.g. after recognition session restarts or rapid interim/final commits).
 */
export function mergeTranscriptChunks(existingText, incomingText) {
  const existing = String(existingText ?? '').trim();
  const incoming = String(incomingText ?? '').trim();

  if (!existing) return incoming;
  if (!incoming) return existing;

  const existingWords = existing.split(/\s+/);
  const incomingWords = incoming.split(/\s+/);

  // Full duplicate trailing fragment check (1..6 words)
  const maxOverlap = Math.min(6, existingWords.length, incomingWords.length);
  for (let overlap = maxOverlap; overlap >= 1; overlap--) {
    const tail = existingWords.slice(-overlap).map((w) => w.toLowerCase()).join(' ');
    const head = incomingWords.slice(0, overlap).map((w) => w.toLowerCase()).join(' ');
    if (tail === head) {
      const remaining = incomingWords.slice(overlap).join(' ');
      return remaining ? `${existing} ${remaining}` : existing;
    }
  }

  return `${existing} ${incoming}`;
}
