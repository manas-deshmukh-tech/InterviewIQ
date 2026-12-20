import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear()
};
globalThis.window = globalThis.window || { location: { hostname: 'localhost', protocol: 'http:', origin: 'http://localhost:5173' } };

const {
  EVALUATE_REQUEST_TIMEOUT_MS,
  evaluateAnswerAsync
} = await import('../src/modules/scoringEngine.js');

const baseQuestion = {
  question: 'Explain REST APIs.',
  idealAnswer: 'REST uses stateless HTTP methods and resource URIs.',
  idealKeywords: ['REST', 'stateless', 'HTTP'],
  role: 'Software Developer',
  category: 'Technical'
};

test('EVALUATE_REQUEST_TIMEOUT_MS covers Ollama 25s and OpenAI 15s backend timeouts', () => {
  assert.ok(EVALUATE_REQUEST_TIMEOUT_MS >= 26000, `Expected >= 26000ms, got ${EVALUATE_REQUEST_TIMEOUT_MS}`);
});

test('evaluateAnswerAsync returns python engine result on 200 success', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      success: true,
      data: {
        overallScore: 84,
        modelEngine: 'Python Test Engine',
        rubric: {
          correctness: { score: 85, matchedKeywords: ['REST'] },
          depth: { score: 80, vocabularyRichness: 60, wordCount: 25 },
          clarity: { score: 88, toneProfile: 'Clear', fillerRatioPct: 1 },
          examples: { score: 82, metricsCited: [], starPhasesDetected: [] }
        },
        evidenceDossier: { extractedQuotes: ['stateless'], starCompletenessPct: 50 },
        growthRecommendations: []
      }
    })
  });

  try {
    const res = await evaluateAnswerAsync({
      questionObj: baseQuestion,
      answerText: 'REST is a stateless HTTP architecture.',
      deliveryTelemetry: {}
    });
    assert.equal(res.isPythonEngine, true);
    assert.equal(res.overallScore, 84);
    assert.equal(res.engine, 'Python Test Engine');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('evaluateAnswerAsync falls back with http_500 reason on HTTP error', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 500 });

  try {
    const res = await evaluateAnswerAsync({
      questionObj: baseQuestion,
      answerText: 'REST is stateless.',
      deliveryTelemetry: {}
    });
    assert.equal(res.isPythonEngine, false);
    assert.equal(res.engine, 'Client Heuristic Engine');
    assert.equal(res.fallbackReason, 'http_500');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('evaluateAnswerAsync falls back with timeout reason on AbortError', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    const err = new Error('The operation was aborted.');
    err.name = 'AbortError';
    throw err;
  };

  try {
    const res = await evaluateAnswerAsync({
      questionObj: baseQuestion,
      answerText: 'REST is stateless.',
      deliveryTelemetry: {}
    });
    assert.equal(res.isPythonEngine, false);
    assert.equal(res.fallbackReason, 'timeout');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('evaluateAnswerAsync falls back with network_error on fetch rejection', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('ECONNREFUSED');
  };

  try {
    const res = await evaluateAnswerAsync({
      questionObj: baseQuestion,
      answerText: 'REST is stateless.',
      deliveryTelemetry: {}
    });
    assert.equal(res.isPythonEngine, false);
    assert.equal(res.fallbackReason, 'network_error');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
