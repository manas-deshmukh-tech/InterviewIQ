import test from 'node:test';
import assert from 'node:assert/strict';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
    setItem: (k, v) => map.set(String(k), String(v)),
    removeItem: (k) => map.delete(String(k)),
    clear: () => map.clear()
  };
}

if (!globalThis.localStorage) globalThis.localStorage = createMemoryStorage();
if (!globalThis.sessionStorage) globalThis.sessionStorage = createMemoryStorage();

const { renderFeedbackReport } = await import('../src/modules/feedbackReport.js');

function createDomEnv({ fetchImpl } = {}) {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origFetch = globalThis.fetch;

  function makeNode(tag = 'DIV', id = '') {
    const handlers = {};
    let html = '';
    const subNodes = new Map();
    const node = {
      tagName: tag,
      id,
      disabled: false,
      textContent: '',
      style: {},
      get innerHTML() { return html; },
      set innerHTML(val) {
        html = String(val ?? '');
        subNodes.clear();
        for (const m of html.matchAll(/id="([^"]+)"/g)) {
          if (!subNodes.has(m[1])) subNodes.set(m[1], makeNode('DIV', m[1]));
        }
      },
      addEventListener(type, fn) {
        if (!handlers[type]) handlers[type] = [];
        handlers[type].push(fn);
      },
      dispatchEvent(ev) {
        for (const fn of handlers[ev?.type || ev] || []) fn(ev);
      },
      click() { this.dispatchEvent({ type: 'click', preventDefault() {} }); },
      querySelector(sel) {
        if (!sel?.startsWith('#')) return null;
        const target = sel.slice(1);
        if (node.id === target) return node;
        return subNodes.get(target) || null;
      },
      querySelectorAll: () => []
    };
    return node;
  }

  globalThis.document = {
    createElement: (t) => makeNode(t),
    body: { appendChild() {}, removeChild() {} }
  };
  globalThis.window = { print() {} };
  if (fetchImpl) globalThis.fetch = fetchImpl;

  return {
    createContainer: () => makeNode('DIV', 'app-main'),
    restore() {
      globalThis.document = origDoc;
      globalThis.window = origWin;
      globalThis.fetch = origFetch;
    }
  };
}

function makeReport(overrides = {}) {
  return {
    id: 'inv_ui_1',
    title: 'Technical Round: Backend Engineer',
    category: 'Technical',
    role: 'Backend Engineer',
    overallScore: 84,
    contentScore: 84,
    recordingOptIn: true,
    recordingId: 'rec_ui_1',
    recordingStatus: 'available',
    recordingExpiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    recordingDownloadUrl: '/api/recordings/rec_ui_1/download',
    metrics: { correctness: 85, depth: 82, clarity: 84, examples: 85 },
    answers: [
      {
        question: 'Explain database indexing.',
        answerText: 'B-trees speed up range queries.',
        evaluation: { overallScore: 84, metrics: { correctness: 85, depth: 82, clarity: 84, examples: 85 } }
      }
    ],
    ...overrides
  };
}

test('FeedbackReport — available recording shows 48-hour expiry notice and download button', (t) => {
  const env = createDomEnv();
  t.after(() => env.restore());
  const container = env.createContainer();

  renderFeedbackReport(container, makeReport(), () => {});

  assert.ok(container.innerHTML.includes('id="download-audio-btn"'), 'Should render download button');
  assert.ok(
    container.innerHTML.includes('Your recording will be automatically deleted after 48 hours. Download it before then if you want to keep it.'),
    'Should render 48-hour deletion notice'
  );
  assert.ok(!container.innerHTML.includes('id="recording-expired-btn"'));
});

test('FeedbackReport — expired recording shows Recording expired and preserves report scores & answers', (t) => {
  const env = createDomEnv();
  t.after(() => env.restore());
  const container = env.createContainer();

  renderFeedbackReport(
    container,
    makeReport({
      recordingStatus: 'expired',
      recordingExpiresAt: new Date(Date.now() - 3600 * 1000).toISOString()
    }),
    () => {}
  );

  assert.ok(container.innerHTML.includes('id="recording-expired-btn"'), 'Should render Recording expired button');
  assert.ok(container.innerHTML.includes('Recording expired'));
  assert.ok(!container.innerHTML.includes('id="download-audio-btn"'), 'Must not render active download button');
  assert.ok(!container.innerHTML.includes('id="recording-retention-notice"'), 'Must not render available notice');
  assert.ok(container.innerHTML.includes('84'), 'Report score must remain visible');
  assert.ok(container.innerHTML.includes('Explain database indexing.'), 'Question evaluation must remain visible');
});

test('FeedbackReport — HTTP 410 on download disables button and sends Authorization header', async (t) => {
  let capturedAuth = null;
  const env = createDomEnv({
    fetchImpl: async (_url, opts) => {
      capturedAuth = opts?.headers?.Authorization || null;
      return { ok: false, status: 410 };
    }
  });
  t.after(() => env.restore());
  globalThis.localStorage.setItem('ai_interview_token', 'tok_123');
  const container = env.createContainer();

  renderFeedbackReport(container, makeReport(), () => {});
  const btn = container.querySelector('#download-audio-btn');
  btn.click();
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(capturedAuth, 'Bearer tok_123');
  assert.equal(btn.disabled, true);
  assert.equal(btn.textContent, 'Recording expired');
});
