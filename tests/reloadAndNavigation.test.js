import test from 'node:test';
import assert from 'node:assert/strict';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(String(key)) ? map.get(String(key)) : null),
    setItem: (key, val) => map.set(String(key), String(val)),
    removeItem: (key) => map.delete(String(key)),
    clear: () => map.clear(),
    _map: map
  };
}

if (!globalThis.localStorage) {
  globalThis.localStorage = createMemoryStorage();
}
if (!globalThis.sessionStorage) {
  globalThis.sessionStorage = createMemoryStorage();
}

const viteConfigModule = await import('../vite.config.js');
const {
  createFocusMonitor,
  completeDemoSessionBackend,
  fetchDemoFocusEvents,
  clearPendingFocusQueue,
  loadPendingFocusQueue
} = await import('../src/modules/focusMonitor.js');
const {
  saveActiveReportRef,
  loadActiveReportRef,
  clearActiveReportRef,
  createViewCleanupController,
  reconcileStartupAuthState
} = await import('../src/modules/appLifecycle.js');
const { renderDemoInterview } = await import('../src/modules/demoInterview.js');
const { renderActiveInterview } = await import('../src/modules/activeInterview.js');
const { renderAppLayout } = await import('../src/modules/appLayout.js');

function createClassListStub() {
  const classes = new Set();
  return {
    add: (...items) => items.forEach((c) => classes.add(c)),
    remove: (...items) => items.forEach((c) => classes.delete(c)),
    contains: (c) => classes.has(c),
    toggle: (c, force) => {
      if (typeof force === 'boolean') {
        if (force) classes.add(c);
        else classes.delete(c);
        return force;
      }
      if (classes.has(c)) {
        classes.delete(c);
        return false;
      }
      classes.add(c);
      return true;
    }
  };
}

function createFakeInterviewDom({ autoEndSpeech = false, deferSpeechEnd = false } = {}) {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const origUtt = globalThis.SpeechSynthesisUtterance;
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;

  const headNodes = new Map();
  const bodyChildren = [];
  const docListeners = new Map();
  const speechCalls = [];
  const timeline = [];
  const recognitionInstances = [];
  const trackStops = [];
  const cleanups = [];
  let pendingUtterances = [];

  function makeElement(tag = 'DIV', id = '') {
    const children = [];
    const handlers = {};
    const node = {
      tagName: String(tag).toUpperCase(),
      id,
      innerHTML: '',
      _textContent: '',
      get textContent() {
        return this._textContent;
      },
      set textContent(v) {
        this._textContent = String(v ?? '');
      },
      value: '',
      className: '',
      style: {},
      classList: createClassListStub(),
      muted: false,
      autoplay: false,
      playsInline: false,
      srcObject: null,
      videoWidth: 0,
      videoHeight: 0,
      paused: true,
      readyState: 0,
      children,
      appendChild(child) {
        children.push(child);
        if (child) child.parentNode = node;
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) children.splice(idx, 1);
      },
      setAttribute() {},
      contains: () => false,
      addEventListener(type, fn) {
        if (!handlers[type]) handlers[type] = [];
        handlers[type].push(fn);
      },
      removeEventListener(type, fn) {
        if (!handlers[type]) return;
        handlers[type] = handlers[type].filter((f) => f !== fn);
      },
      dispatch(type, ev = {}) {
        (handlers[type] || []).forEach((fn) => fn(ev));
      },
      click() {
        this.dispatch('click', { target: this, stopPropagation() {} });
      },
      focus() {},
      getContext: () => ({
        drawImage() {},
        getImageData: () => ({ data: new Uint8ClampedArray(64 * 48 * 4) })
      }),
      play: () => {
        node.paused = false;
        return Promise.resolve();
      },
      querySelector(sel) {
        if (sel.startsWith('#')) {
          const target = sel.slice(1);
          if (node.id === target) return node;
          for (const ch of children) {
            const f = ch.querySelector?.(sel);
            if (f) return f;
          }
        }
        return null;
      },
      querySelectorAll() {
        return [];
      }
    };
    return node;
  }

  const bodyEl = makeElement('BODY', 'body');

  globalThis.document = {
    hidden: false,
    visibilityState: 'visible',
    getElementById: (id) => headNodes.get(id) || bodyEl.querySelector(`#${id}`) || null,
    createElement: (tag) => makeElement(tag),
    head: {
      appendChild: (node) => {
        if (node?.id) headNodes.set(node.id, node);
      }
    },
    body: bodyEl,
    documentElement: { classList: createClassListStub(), setAttribute() {} },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    querySelectorAll: () => [],
    exitFullscreen: () => Promise.resolve()
  };

  class FakeSpeechRecognition {
    constructor() {
      this.lang = 'en-US';
      this.continuous = false;
      this.interimResults = false;
      this.started = false;
      this.stopped = false;
      this.aborted = false;
      this.startCalls = 0;
      this.stopCalls = 0;
      recognitionInstances.push(this);
    }
    start() {
      this.started = true;
      this.startCalls++;
      timeline.push('rec:start');
      if (this.onstart) this.onstart();
    }
    stop() {
      this.stopped = true;
      this.stopCalls++;
      timeline.push('rec:stop');
      if (this.onend) this.onend();
    }
    abort() {
      this.aborted = true;
      this.stopCalls++;
      timeline.push('rec:abort');
      if (this.onend) this.onend();
    }
    emitTranscript(text, isFinal = true) {
      if (!this.onresult) return;
      const resultItem = [{ transcript: text, confidence: 0.94 }];
      resultItem.isFinal = isFinal;
      this.onresult({
        resultIndex: 0,
        results: [resultItem]
      });
    }
  }

  globalThis.SpeechSynthesisUtterance = function SpeechSynthesisUtterance(text) {
    this.text = text;
    this.voice = null;
  };

  globalThis.window = {
    SpeechRecognition: FakeSpeechRecognition,
    speechSynthesis: {
      getVoices: () => [{ name: 'Google UK English Female', lang: 'en-GB' }],
      cancel: () => {},
      speak: (utt) => {
        speechCalls.push(utt.text);
        timeline.push(`tts:speak:${utt.text.slice(0, 18)}`);
        if (typeof utt.onstart === 'function') utt.onstart();
        if (autoEndSpeech && typeof utt.onend === 'function') {
          setTimeout(() => utt.onend(), 2);
        } else if (deferSpeechEnd) {
          pendingUtterances.push(utt);
        }
      }
    },
    addEventListener() {},
    removeEventListener() {}
  };

  const fakeStream = {
    active: true,
    getTracks() {
      return [
        {
          kind: 'video',
          readyState: 'live',
          stop() {
            this.readyState = 'ended';
            trackStops.push('video');
          }
        },
        {
          kind: 'audio',
          readyState: 'live',
          stop() {
            this.readyState = 'ended';
            trackStops.push('audio');
          }
        }
      ];
    },
    getVideoTracks() {
      return [this.getTracks()[0]];
    },
    getAudioTracks() {
      return [this.getTracks()[1]];
    }
  };

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: async () => fakeStream
      }
    }
  });
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};

  function createContainer() {
    const els = new Map();
    const ensure = (sel) => {
      if (!els.has(sel)) {
        const el = makeElement('DIV', sel.replace(/^#/, ''));
        els.set(sel, el);
      }
      return els.get(sel);
    };
    const root = makeElement('DIV', 'app');
    root.querySelector = (sel) => ensure(sel);
    root.querySelectorAll = (sel) => [ensure(sel)];
    return root;
  }

  return {
    createContainer,
    docListeners,
    speechCalls,
    timeline,
    recognitionInstances,
    trackStops,
    registerCleanup: (fn) => {
      if (typeof fn === 'function') cleanups.push(fn);
    },
    finishNextSpeech: () => {
      const utt = pendingUtterances.shift();
      if (utt && typeof utt.onend === 'function') utt.onend();
    },
    restore() {
      while (cleanups.length > 0) {
        const fn = cleanups.pop();
        try { fn(); } catch { /* ignore */ }
      }
      globalThis.document = origDoc;
      globalThis.window = origWin;
      if (origNavDesc) Object.defineProperty(globalThis, 'navigator', origNavDesc);
      else delete globalThis.navigator;
      globalThis.SpeechSynthesisUtterance = origUtt;
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
    }
  };
}

test('Stage 1: vite.config.js ignores non-frontend workspace directories while preserving dev server settings', () => {
  const cfg = viteConfigModule.default;
  assert.equal(cfg.server.host, '0.0.0.0');
  assert.equal(cfg.server.port, 5173);
  assert.equal(cfg.server.proxy['/api'].target, 'http://127.0.0.1:8000');
  assert.equal(cfg.server.proxy['/api'].changeOrigin, true);

  const ignored = cfg.server.watch?.ignored || [];
  for (const requiredGlob of ['**/.git/**', '**/backend/**', '**/docs/**', '**/dist/**', '**/tests/**', '**/*.db', '**/*.sqlite*']) {
    assert.ok(ignored.includes(requiredGlob), `Expected vite server.watch.ignored to contain ${requiredGlob}`);
  }
  assert.ok(!ignored.some((p) => String(p).includes('/src/')), 'Frontend src directory must remain watched');
});

test('Stage 2: focusMonitor drops permanent 403/404/410 failures and invokes onSessionInvalid while keeping transient 503 retries', async (t) => {
  const env = createFakeInterviewDom();
  t.after(() => env.restore());
  const storage = createMemoryStorage();
  const invalidCalls = [];

  const monitor404 = createFocusMonitor({
    interviewId: 'demo-dead-123',
    userId: 'demo_guest',
    sessionMode: 'demo',
    demoToken: 'tok-dead',
    storage,
    nowFn: () => 10000,
    onSessionInvalid: (info) => invalidCalls.push(info),
    fetchFn: async () => ({ ok: false, status: 404, json: async () => ({ detail: 'Demo session not found' }) })
  });
  env.registerCleanup(() => monitor404.stop());
  monitor404.start();

  storage.setItem(
    'ai_interview_focus_queue_v1_demo_demo-dead-123',
    JSON.stringify([{ kind: 'create', payload: { eventType: 'PAGE_HIDDEN', clientEventKey: 'k404' } }])
  );
  await monitor404.flushPendingOperations();
  monitor404.stop();
  assert.equal(loadPendingFocusQueue({ userId: 'demo_guest', sessionMode: 'demo', interviewId: 'demo-dead-123' }, storage).length, 0, 'Terminal 404 must not leave operation in pending retry queue');
  assert.equal(invalidCalls.length, 1);

  const monitor503 = createFocusMonitor({
    interviewId: 'demo-dead-123',
    userId: 'demo_guest',
    sessionMode: 'demo',
    demoToken: 'tok-dead',
    storage,
    nowFn: () => 20000,
    onSessionInvalid: (info) => invalidCalls.push(info),
    fetchFn: async () => ({ ok: false, status: 503, json: async () => ({ detail: 'Temporarily unavailable' }) })
  });
  env.registerCleanup(() => monitor503.stop());
  monitor503.start();
  storage.setItem(
    'ai_interview_focus_queue_v1_demo_demo-dead-123',
    JSON.stringify([{ kind: 'create', payload: { eventType: 'PAGE_HIDDEN', clientEventKey: 'k503' } }])
  );
  await monitor503.flushPendingOperations();
  monitor503.stop();
  assert.equal(loadPendingFocusQueue({ userId: 'demo_guest', sessionMode: 'demo', interviewId: 'demo-dead-123' }, storage).length, 1, 'Transient 503 must preserve operation in pending retry queue');

  const fetchDemo410 = await fetchDemoFocusEvents('demo-dead-123', 'tok-dead', {
    fetchFn: async () => ({ ok: false, status: 410, json: async () => ({}) })
  });
  assert.equal(fetchDemo410.success, false);
  assert.equal(fetchDemo410.terminal, true);
  assert.equal(fetchDemo410.status, 410);

  const completeDemo403 = await completeDemoSessionBackend('demo-dead-123', 'tok-dead', {
    fetchFn: async () => ({ ok: false, status: 403, json: async () => ({}) })
  });
  assert.equal(completeDemo403.success, false);
  assert.equal(completeDemo403.terminal, true);
  assert.equal(completeDemo403.status, 403);

  clearPendingFocusQueue({ userId: 'demo_guest', sessionMode: 'demo', interviewId: 'other-session' }, storage);
  assert.equal(loadPendingFocusQueue({ userId: 'demo_guest', sessionMode: 'demo', interviewId: 'demo-dead-123' }, storage).length, 1, 'Unrelated session op queue remains intact when clearing dead session');
  clearPendingFocusQueue({ userId: 'demo_guest', sessionMode: 'demo', interviewId: 'demo-dead-123' }, storage);
  assert.equal(loadPendingFocusQueue({ userId: 'demo_guest', sessionMode: 'demo', interviewId: 'demo-dead-123' }, storage).length, 0);
});

test('Stage 2: recovered demo and active interviews avoid blocked autoplay on refresh and provide explicit user-gesture audio resume', async (t) => {
  const env = createFakeInterviewDom({ autoEndSpeech: false });
  t.after(() => env.restore());
  globalThis.localStorage.clear();

  const demoContainer = env.createContainer();
  const demoSession = renderDemoInterview(demoContainer, () => {}, () => {}, {
    _recoveryState: {
      demoSessionId: 'demo-expired-1',
      demoToken: 'tok-expired-1',
      interviewer: {
        id: 'vikram',
        name: 'Vikram Malhotra',
        avatarImage: '/interviewers/vikram_malhotra.jpg'
      },
      phase: 'interview',
      currentQIndex: 1,
      roundAnswers: [],
      remainingSeconds: 200
    },
    fetchFn: async () => ({ ok: false, status: 404, json: async () => ({ detail: 'Not found' }) })
  });
  env.registerCleanup(() => demoSession.cleanup());

  await new Promise((r) => setTimeout(r, 15));

  assert.equal(env.speechCalls.length, 0, 'Recovered demo should not auto-play TTS before user gesture');
  const demoActionHtml = demoContainer.querySelector('#demo-actions-container').innerHTML;
  assert.ok(demoActionHtml.includes('id="demo-resume-audio-btn"'), 'Recovered demo should offer an explicit Hear Question resume button');
  assert.equal(demoSession.demoSessionId, null, 'Expired 404 recovered demo session ID should be cleared cleanly');

  const activeContainer = env.createContainer();
  const activeHandle = renderActiveInterview(
    activeContainer,
    {
      role: { id: 'fullstack', label: 'Full Stack Developer' },
      category: 'Technical',
      difficulty: 'Mid',
      timerMinutes: 15,
      questions: [{ id: 'q1', question: 'Explain event loop scheduling.', category: 'Technical' }],
      _recoveryState: {
        interviewId: 'int-1',
        currentQIndex: 0,
        roundAnswers: [],
        remainingSeconds: 600,
        liveTranscript: 'Initial thought'
      }
    },
    { id: 'u1', name: 'Manas' },
    () => {}
  );
  env.registerCleanup(() => activeHandle.cleanup());

  assert.equal(env.speechCalls.length, 0, 'Recovered active interview should not auto-play TTS before user gesture');
  const activeActionHtml = activeContainer.querySelector('#active-actions-container').innerHTML;
  assert.ok(activeActionHtml.includes('id="active-resume-audio-btn"'));

  // Clicking the explicit user-gesture resume button speaks the question safely.
  activeContainer.querySelector('#active-resume-audio-btn').click();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(env.speechCalls.length, 1);
});

test('Stage 3: auth.js does not auto-sync on import, deduplicates concurrent syncs, and reconciles 401 expiry cleanly', async () => {
  const storage = createMemoryStorage();
  globalThis.localStorage.clear();
  globalThis.sessionStorage.clear();

  let fetchCalls = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    fetchCalls++;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        user: { id: 'u-1', name: 'Manas', email: 'manas@example.com', role: 'Candidate' },
        interviews: []
      })
    };
  };

  try {
    const authMod = await import('../src/modules/auth.js');
    assert.equal(fetchCalls, 0, 'Importing auth.js must not trigger background /api/auth/me calls before startup control');

    globalThis.localStorage.setItem(authMod.STORAGE_AUTH_TOKEN, 'jwt-valid-123');
    const [r1, r2] = await Promise.all([
      authMod.syncWithPythonBackend(),
      authMod.syncWithPythonBackend()
    ]);
    assert.equal(r1.authenticated, true);
    assert.equal(r2.authenticated, true);
    assert.equal(fetchCalls, 2, 'Concurrent syncWithPythonBackend calls must share one /auth/me + /interviews roundtrip');

    // Now test 401 session invalidation + stale view/report clearing
    globalThis.fetch = async () => ({ ok: false, status: 401, json: async () => ({ detail: 'Expired' }) });
    saveActiveReportRef('rep-123', 'u-1', storage);
    const appState = {
      currentUser: { id: 'u-1', name: 'Manas' },
      currentView: 'feedback_report',
      activeNavTab: 'my_progress',
      activeReport: { id: 'rep-123' },
      activeSetupConfig: { role: 'backend' }
    };
    let expiredHookFired = false;
    const rec = await reconcileStartupAuthState({
      state: appState,
      syncFn: authMod.syncWithPythonBackend,
      authState: authMod.authState,
      hadAuthSession: true,
      storage,
      onExpired: () => {
        expiredHookFired = true;
      }
    });

    assert.equal(rec.status, 'expired');
    assert.equal(expiredHookFired, true);
    assert.equal(appState.currentUser, null);
    assert.equal(appState.activeReport, null);
    assert.equal(appState.activeSetupConfig, null);
    assert.equal(appState.currentView, 'landing');
    assert.equal(loadActiveReportRef('u-1', storage), null);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Stage 4: view cleanup controller is idempotent and renderAppLayout avoids duplicate document click listeners', async (t) => {
  const env = createFakeInterviewDom();
  t.after(() => env.restore());
  globalThis.localStorage.clear();

  let cleanupCount = 0;
  const controller = createViewCleanupController();
  controller.set(() => {
    cleanupCount++;
  });
  controller.run();
  controller.run();
  assert.equal(cleanupCount, 1, 'View cleanup must be idempotent across repeated calls');

  const container = env.createContainer();
  const noopUser = { id: 'u-layout', name: 'Manas', email: 'm@example.com', role: 'Candidate' };
  const handle1 = renderAppLayout(container, { currentUser: noopUser, activeTab: 'dashboard', currentTheme: 'dark' });
  const countAfterFirst = env.docListeners.get('click')?.size || 0;
  const handle2 = renderAppLayout(container, { currentUser: noopUser, activeTab: 'dashboard', currentTheme: 'light' });
  const countAfterSecond = env.docListeners.get('click')?.size || 0;
  assert.equal(countAfterFirst, 1);
  assert.equal(countAfterSecond, 1, 'Re-rendering appLayout must replace instead of accumulating document click listeners');

  handle2.cleanup();
  assert.equal(env.docListeners.get('click')?.size || 0, 0, 'appLayout cleanup must remove its document click listener');
  handle1.cleanup();
});

test('Stage 5: replaying question voice pauses speech recognition before TTS and resumes cleanly afterward with transcript preserved', async (t) => {
  const env = createFakeInterviewDom({ deferSpeechEnd: true });
  t.after(() => env.restore());
  globalThis.localStorage.clear();

  const activeContainer = env.createContainer();
  const handle = renderActiveInterview(
    activeContainer,
    {
      role: { id: 'backend', label: 'Backend Engineer' },
      category: 'Technical',
      difficulty: 'Mid',
      timerMinutes: 10,
      answerMode: 'auto',
      questions: [{ id: 'q1', question: 'Describe connection pooling in PostgreSQL.', category: 'Technical' }]
    },
    { id: 'u-rec', name: 'Manas' },
    () => {}
  );
  env.registerCleanup(() => handle.cleanup());

  // Wait for initial question TTS to start and finish it so candidate auto-recording begins
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(env.speechCalls.length, 1);
  env.finishNextSpeech();
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(env.recognitionInstances.length, 1);
  const rec = env.recognitionInstances[0];
  assert.equal(rec.startCalls, 1, 'Recording should start once interviewer finishes initial question');
  assert.equal(rec.stopCalls, 0);

  rec.emitTranscript('PostgreSQL pooling reuses database sockets', true);

  // Candidate clicks Replay Question Voice while recording is active
  activeContainer.querySelector('#active-replay-btn').click();
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(rec.stopCalls, 1, 'Active speech recognition must pause/stop before replay TTS speaks');
  assert.equal(env.speechCalls.length, 2, 'Replay TTS should speak after pausing speech recognition');
  const firstStopIdx = env.timeline.indexOf('rec:stop');
  const secondSpeakIdx = env.timeline.lastIndexOf(env.timeline.find((item) => item.startsWith('tts:speak:'), 2));
  assert.ok(firstStopIdx !== -1 && secondSpeakIdx > firstStopIdx, `Expected rec:stop before replay TTS (${env.timeline.join(' -> ')})`);

  // Interviewer TTS finishes -> auto-listening resumes cleanly with prior transcript preserved
  env.finishNextSpeech();
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(rec.startCalls, 2, 'Auto-listening should resume after replay TTS ends');
  assert.ok(
    activeContainer.querySelector('#active-transcript-box').textContent.includes('PostgreSQL pooling reuses database sockets'),
    'Previously spoken candidate transcript must remain preserved across question replay'
  );

  handle.cleanup();
  handle.cleanup(); // safe second cleanup
  assert.ok(env.trackStops.includes('video'), 'Cleanup must stop live media tracks');
});

test('Feedback report session ref saves, scopes to userId, handles corruption safely, and clears', () => {
  const storage = createMemoryStorage();
  assert.equal(saveActiveReportRef('rep-99', 'user-1', storage), true);
  assert.deepEqual(loadActiveReportRef('user-1', storage), { interviewId: 'rep-99', userId: 'user-1' });
  assert.equal(loadActiveReportRef('user-2', storage), null, 'Report ref must not leak across different user accounts');

  storage.setItem('ai_interview_active_report_v1', '{broken-json');
  assert.equal(loadActiveReportRef('user-1', storage), null, 'Corrupt report ref must fall back safely');

  saveActiveReportRef('rep-100', 'user-1', storage);
  clearActiveReportRef(storage);
  assert.equal(loadActiveReportRef('user-1', storage), null);
});
