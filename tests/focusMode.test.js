import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

if (typeof globalThis.localStorage === 'undefined') {
  const mem = new Map();
  globalThis.localStorage = {
    getItem(k) { return mem.has(k) ? mem.get(k) : null; },
    setItem(k, v) { mem.set(String(k), String(v)); },
    removeItem(k) { mem.delete(String(k)); },
    clear() { mem.clear(); }
  };
}

const {
  createFocusMonitor,
  requestInterviewFullscreen,
  exitInterviewFullscreen,
  saveActiveInterviewState,
  loadActiveInterviewState,
  clearActiveInterviewState,
  saveActiveDemoState,
  loadActiveDemoState,
  clearActiveDemoState,
  renderFocusMonitoringSectionHtml,
  summarizeFocusEventsLocal
} = await import('../src/modules/focusMonitor.js');

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
    clear() { map.clear(); }
  };
}

function createFakeElement(tagName = 'div', id = '') {
  const listeners = new Map();
  const children = [];
  const attrs = new Map();
  let innerHTMLValue = '';
  const el = {
    tagName: tagName.toUpperCase(),
    id,
    className: '',
    disabled: false,
    textContent: '',
    parentNode: null,
    children,
    focused: false,
    get innerHTML() { return innerHTMLValue; },
    set innerHTML(html) {
      innerHTMLValue = String(html);
      el._buttons = new Map();
      const btnRegex = /<button\b([^>]*)>([\s\S]*?)<\/button>/gi;
      let match;
      while ((match = btnRegex.exec(innerHTMLValue)) !== null) {
        const attrStr = match[1];
        const idMatch = attrStr.match(/\bid=["']([^"']+)["']/);
        if (idMatch) {
          const b = createFakeElement('button', idMatch[1]);
          b.textContent = match[2].replace(/<[^>]+>/g, '').trim();
          el._buttons.set(idMatch[1], b);
        }
      }
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    appendChild(child) {
      child.parentNode = el;
      children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    addEventListener(type, cb) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(cb);
    },
    removeEventListener(type, cb) {
      listeners.get(type)?.delete(cb);
    },
    async click() {
      const cbs = Array.from(listeners.get('click') || []);
      for (const cb of cbs) await cb({ currentTarget: el, target: el, preventDefault() {} });
    },
    focus() { el.focused = true; },
    querySelector(sel) {
      if (sel.startsWith('#')) {
        const targetId = sel.slice(1);
        if (el._buttons?.has(targetId)) return el._buttons.get(targetId);
        for (const ch of children) {
          if (ch.id === targetId) return ch;
          const nested = ch.querySelector?.(sel);
          if (nested) return nested;
        }
      }
      return null;
    }
  };
  return el;
}

function createFakeEnvironment({ fullscreenInitially = false, hasFocus = true } = {}) {
  const docListeners = new Map();
  const winListeners = new Map();
  const body = createFakeElement('body', 'body');
  const docEl = {
    async requestFullscreen() {
      if (docEl._denyFullscreen) throw new Error('Fullscreen denied by user');
      doc.fullscreenElement = docEl;
    }
  };
  const doc = {
    hidden: false,
    visibilityState: 'visible',
    fullscreenElement: fullscreenInitially ? docEl : null,
    documentElement: docEl,
    body,
    hasFocus: () => hasFocus,
    createElement: (tag) => createFakeElement(tag),
    addEventListener(type, cb) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(cb);
    },
    removeEventListener(type, cb) {
      docListeners.get(type)?.delete(cb);
    },
    dispatchEvent(type) {
      for (const cb of Array.from(docListeners.get(type) || [])) cb({ type });
    },
    async exitFullscreen() {
      doc.fullscreenElement = null;
    },
    listenerCount(type) { return docListeners.get(type)?.size || 0; }
  };

  const win = {
    addEventListener(type, cb) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(cb);
    },
    removeEventListener(type, cb) {
      winListeners.get(type)?.delete(cb);
    },
    dispatchEvent(type, ev = {}) {
      ev.type = type;
      for (const cb of Array.from(winListeners.get(type) || [])) cb(ev);
    },
    listenerCount(type) { return winListeners.get(type)?.size || 0; }
  };

  return { doc, win, body, docEl };
}

test('Focus monitor activates on start and cleans up all listeners cleanly on stop', () => {
  const { doc, win } = createFakeEnvironment();
  const monitor = createFocusMonitor({
    interviewId: 'inv_clean_1',
    userId: 'u_1',
    documentRef: doc,
    windowRef: win,
    storage: createMemoryStorage(),
    fetchFn: async () => ({ ok: true, json: async () => ({ success: true, event: {} }) })
  });

  // Not monitoring before start
  doc.hidden = true;
  doc.dispatchEvent('visibilitychange');
  assert.equal(monitor.getState().warningCount, 0);

  doc.hidden = false;
  monitor.start();
  assert.equal(doc.listenerCount('visibilitychange'), 1);
  assert.equal(doc.listenerCount('fullscreenchange'), 1);
  assert.equal(win.listenerCount('beforeunload'), 1);

  monitor.stop();
  assert.equal(doc.listenerCount('visibilitychange'), 0);
  assert.equal(doc.listenerCount('fullscreenchange'), 0);
  assert.equal(win.listenerCount('beforeunload'), 0);
  assert.equal(win.listenerCount('blur'), 0);

  // Subsequent visibility events after termination are ignored
  doc.hidden = true;
  doc.dispatchEvent('visibilitychange');
  assert.equal(monitor.getState().warningCount, 0);
});

test('Tab switch detection logs backend event, opens blocking modal on return, escalates on repeat, and requires explicit acknowledgement', async () => {
  const { doc, win, body } = createFakeEnvironment();
  const requests = [];
  let seq = 0;
  let clockMs = 1_700_000_000_000;

  const mockFetch = async (url, init) => {
    const method = init?.method || 'GET';
    const bodyJson = init?.body ? JSON.parse(init.body) : null;
    requests.push({ url, method, body: bodyJson });

    if (url.endsWith('/interviews/focus-events') && method === 'POST') {
      seq += 1;
      return {
        ok: true,
        json: async () => ({
          success: true,
          event: {
            event_id: `fev_${seq}`,
            id: `fev_${seq}`,
            interview_id: bodyJson.interviewId,
            event_type: bodyJson.eventType,
            client_event_key: bodyJson.clientEventKey,
            event_sequence: seq,
            event_timestamp: '2026-12-15T10:00:00Z',
            acknowledged: false
          }
        })
      };
    }
    if (url.includes('/return')) {
      return {
        ok: true,
        json: async () => ({
          success: true,
          event: { event_id: 'fev_1', return_timestamp: '2026-12-15T10:00:04Z', duration_away_sec: 4 }
        })
      };
    }
    if (url.includes('/acknowledge')) {
      return {
        ok: true,
        json: async () => ({
          success: true,
          event: { event_id: `fev_${seq}`, acknowledged: true, acknowledged_at: '2026-12-15T10:00:05Z' }
        })
      };
    }
    return { ok: true, json: async () => ({ success: true }) };
  };

  let restoredCalls = 0;
  const monitor = createFocusMonitor({
    interviewId: 'inv_tab_1',
    userId: 'u_tab',
    documentRef: doc,
    windowRef: win,
    hostContainer: body,
    storage: createMemoryStorage(),
    fetchFn: mockFetch,
    getHeaders: () => ({ 'Content-Type': 'application/json', Authorization: 'Bearer fake' }),
    nowFn: () => clockMs,
    onFocusRestored: () => { restoredCalls += 1; }
  });

  monitor.start();

  // Leave screen (tab hidden + simultaneous blur + visibilitychange deduplication)
  doc.hidden = true;
  doc.visibilityState = 'hidden';
  doc.dispatchEvent('visibilitychange');
  win.dispatchEvent('blur'); // must NOT duplicate while already away!

  await new Promise((r) => setTimeout(r, 10));
  assert.equal(monitor.getState().warningCount, 1);
  const postRequests = requests.filter((r) => r.method === 'POST');
  assert.equal(postRequests.length, 1);
  // Privacy verification: no external tab URL, title, or search query transmitted
  assert.equal('tabUrl' in postRequests[0].body, false);
  assert.equal('searchQuery' in postRequests[0].body, false);

  // Return to interview tab -> blocking warning displayed
  clockMs += 4000;
  doc.hidden = false;
  doc.visibilityState = 'visible';
  doc.dispatchEvent('visibilitychange');

  assert.equal(monitor.getState().hasOpenWarning, true);
  const overlay1 = body.querySelector('#iq-focus-warning-overlay');
  assert.ok(overlay1);
  assert.equal(overlay1.getAttribute('role'), 'alertdialog');
  assert.match(overlay1.innerHTML, /Interview Focus Warning/);
  assert.match(overlay1.innerHTML, /You left the active interview screen/);
  assert.equal(restoredCalls, 0);

  // Explicit Acknowledge & Continue click resolves modal & persists ack
  const ackBtn1 = overlay1.querySelector('#iq-focus-ack-continue-btn');
  await ackBtn1.click();
  assert.equal(monitor.getState().hasOpenWarning, false);
  assert.equal(restoredCalls, 1);
  assert.ok(requests.some((r) => r.url.includes('/acknowledge')));

  // Second departure triggers stronger escalation wording
  clockMs += 5000;
  doc.hidden = true;
  doc.dispatchEvent('visibilitychange');
  await new Promise((r) => setTimeout(r, 10));
  doc.hidden = false;
  doc.dispatchEvent('visibilitychange');

  const overlay2 = body.querySelector('#iq-focus-warning-overlay');
  assert.match(overlay2.innerHTML, /Repeated Interview Focus Warning \(2 Events Recorded\)/);
});

test('Fullscreen request denial falls back gracefully and fullscreen exit logs FULLSCREEN_EXIT with Re-enter button', async () => {
  const { doc, win, body, docEl } = createFakeEnvironment({ fullscreenInitially: false });
  docEl._denyFullscreen = true;
  const denied = await requestInterviewFullscreen(docEl, doc);
  assert.equal(denied.entered, false);
  assert.ok(denied.error);

  // Grant fullscreen then simulate Escape / fullscreen exit
  docEl._denyFullscreen = false;
  const granted = await requestInterviewFullscreen(docEl, doc);
  assert.equal(granted.entered, true);

  const monitor = createFocusMonitor({
    interviewId: 'inv_fs_1',
    userId: 'u_fs',
    documentRef: doc,
    windowRef: win,
    hostContainer: body,
    storage: createMemoryStorage(),
    fetchFn: async () => ({ ok: true, json: async () => ({ success: true, event: { event_id: 'fev_fs_1' } }) })
  });
  monitor.start();

  await exitInterviewFullscreen(doc);
  doc.dispatchEvent('fullscreenchange');

  assert.equal(monitor.getState().warningCount, 1);
  assert.equal(monitor.getState().focusEvents[0].event_type, 'FULLSCREEN_EXIT');
  const fsModal = body.querySelector('#iq-focus-warning-overlay');
  assert.ok(fsModal);
  const reenterBtn = fsModal.querySelector('#iq-focus-reenter-fs-btn');
  assert.ok(reenterBtn);
  await reenterBtn.click();
  assert.equal(doc.fullscreenElement, docEl);
});

test('Normal browser permission dialog suppression prevents false focus loss triggers', async () => {
  const { doc, win } = createFakeEnvironment({ hasFocus: false });
  let queuedTimer = null;
  const monitor = createFocusMonitor({
    interviewId: 'inv_perm_1',
    userId: 'u_perm',
    documentRef: doc,
    windowRef: win,
    storage: createMemoryStorage(),
    setTimeoutFn: (fn) => { queuedTimer = fn; return 1; },
    clearTimeoutFn: () => { queuedTimer = null; },
    fetchFn: async () => ({ ok: true, json: async () => ({ success: true, event: {} }) })
  });
  monitor.start();
  monitor.suppressTemporarily(1500);
  win.dispatchEvent('blur');
  assert.equal(queuedTimer, null);
  assert.equal(monitor.getState().warningCount, 0);
});

test('End Interview confirmation modal prevents accidental exit on Cancel and allows single-flight confirmation', async () => {
  const { doc, win, body } = createFakeEnvironment();
  let confirmCalls = 0;
  let cancelCalls = 0;

  const monitor = createFocusMonitor({
    interviewId: 'inv_end_1',
    userId: 'u_end',
    documentRef: doc,
    windowRef: win,
    hostContainer: body,
    storage: createMemoryStorage()
  });
  monitor.start();

  monitor.openEndConfirmationModal({
    answeredCount: 2,
    totalQuestions: 5,
    onCancelEnd: () => { cancelCalls += 1; },
    onConfirmEnd: () => { confirmCalls += 1; }
  });

  const endOverlay = body.querySelector('#iq-end-confirm-overlay');
  assert.ok(endOverlay);
  await endOverlay.querySelector('#iq-end-cancel-btn').click();
  assert.equal(cancelCalls, 1);
  assert.equal(confirmCalls, 0);
  assert.equal(body.querySelector('#iq-end-confirm-overlay'), null);

  // Open again and confirm twice rapidly -> single-flight protection
  monitor.openEndConfirmationModal({
    answeredCount: 2,
    totalQuestions: 5,
    onConfirmEnd: () => { confirmCalls += 1; }
  });
  const endOverlay2 = body.querySelector('#iq-end-confirm-overlay');
  const confirmBtn = endOverlay2.querySelector('#iq-end-confirm-btn');
  await confirmBtn.click();
  await confirmBtn.click();
  assert.equal(confirmCalls, 1);
});

test('Active interview recovery persists state safely across refresh and handles corrupt data cleanly', () => {
  const storage = createMemoryStorage();
  const userId = 'cand_rec_1';

  const saved = saveActiveInterviewState(userId, {
    interviewId: 'inv_rec_1',
    setupConfig: { role: 'Backend Engineer', questions: [{ id: 'q1', question: 'What is ACID?' }] },
    currentQIndex: 0,
    roundAnswers: [],
    remainingSeconds: 615,
    liveTranscript: 'Atomicity ensures...',
    manualAnswerBuffer: 'My typed note',
    focusWarningCount: 1,
    focusEvents: [{ event_type: 'PAGE_HIDDEN' }]
  }, storage);
  assert.equal(saved, true);

  const loaded = loadActiveInterviewState(userId, storage);
  assert.equal(loaded.found, true);
  assert.equal(loaded.corrupt, false);
  assert.equal(loaded.state.interviewId, 'inv_rec_1');
  assert.equal(loaded.state.remainingSeconds, 615);
  assert.equal(loaded.state.liveTranscript, 'Atomicity ensures...');

  clearActiveInterviewState(userId, storage);
  assert.equal(loadActiveInterviewState(userId, storage).found, false);

  // Corrupt JSON fails gracefully with explicit error flag
  storage.setItem(`ai_interview_active_recovery_v1_${userId}`, '{not-valid-json');
  const corruptRes = loadActiveInterviewState(userId, storage);
  assert.equal(corruptRes.found, false);
  assert.equal(corruptRes.corrupt, true);
  assert.ok(corruptRes.error);
});

test('beforeunload warning registers only during active interview', () => {
  const { doc, win } = createFakeEnvironment();
  const monitor = createFocusMonitor({
    interviewId: 'inv_unload_1',
    documentRef: doc,
    windowRef: win,
    storage: createMemoryStorage()
  });
  monitor.start();

  let defaultPrevented = false;
  const ev = {
    returnValue: undefined,
    preventDefault() { defaultPrevented = true; }
  };
  win.dispatchEvent('beforeunload', ev);
  assert.equal(defaultPrevented, true);
  assert.equal(ev.returnValue, '');

  monitor.stop();
  assert.equal(win.listenerCount('beforeunload'), 0);
});

test('Proctoring report renders Interview Focus Monitoring summary cleanly for zero and multi-event sessions', () => {
  const cleanHtml = renderFocusMonitoringSectionHtml({ overallScore: 88, focusEvents: [] });
  assert.match(cleanHtml, /Interview Focus Monitoring/);
  assert.match(cleanHtml, /0 Focus Interruptions/);
  assert.match(cleanHtml, /Continuous InterviewIQ focus maintained/);

  const multiHtml = renderFocusMonitoringSectionHtml({
    overallScore: 88,
    focusEvents: [
      {
        event_sequence: 1,
        event_type: 'PAGE_HIDDEN',
        event_timestamp: '2026-12-15T10:00:00Z',
        return_timestamp: '2026-12-15T10:00:07Z',
        duration_away_sec: 7,
        acknowledged: true
      },
      {
        event_sequence: 2,
        event_type: 'FULLSCREEN_EXIT',
        event_timestamp: '2026-12-15T10:02:00Z',
        return_timestamp: '2026-12-15T10:02:00Z',
        duration_away_sec: 0,
        acknowledged: false
      }
    ]
  });
  assert.match(multiHtml, /2 Focus Events/);
  assert.match(multiHtml, /Tab Switch \/ Screen Hidden/);
  assert.match(multiHtml, /Fullscreen Exited/);
  assert.match(multiHtml, /7s/);
  assert.match(multiHtml, /Acknowledged/);
  assert.match(multiHtml, /Pending/);

  const sum = summarizeFocusEventsLocal([
    { event_type: 'PAGE_HIDDEN', duration_away_sec: 7, acknowledged: true },
    { event_type: 'FULLSCREEN_EXIT', duration_away_sec: 0, acknowledged: false }
  ]);
  assert.equal(sum.totalFocusEvents, 2);
  assert.equal(sum.fullscreenExitCount, 1);
  assert.equal(sum.totalDurationAwaySec, 7);
});

test('Frontend integration files wire nav lock, speech lifecycle safety, and Light/Dark contrast CSS', () => {
  const root = process.cwd();
  const mainJs = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
  const activeJs = fs.readFileSync(path.join(root, 'src/modules/activeInterview.js'), 'utf8');
  const setupJs = fs.readFileSync(path.join(root, 'src/modules/interviewSetup.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src/styles/main.css'), 'utf8');

  assert.match(mainJs, /state\.currentView === 'active_interview'/);
  assert.match(mainJs, /popstate/);
  assert.match(mainJs, /loadActiveInterviewState/);

  assert.match(activeJs, /speechEngine\.pauseCandidateRecording\(\)/);
  assert.match(activeJs, /openEndConfirmationModal/);
  assert.match(activeJs, /isFinishing/);
  assert.match(setupJs, /requestInterviewFullscreen/);

  assert.match(css, /\.iq-focus-modal\b/);
  assert.match(css, /\[data-theme="light"\] \.iq-focus-modal\b/);
  assert.match(css, /\.iq-focus-report-card\b/);
});

test('Free Demo mode uses demo focus endpoints with X-Demo-Session-Token, flushes queued early events, and prevents bypassing open warnings', async () => {
  const { doc, win, body } = createFakeEnvironment();
  const requests = [];
  let seq = 0;

  const mockFetch = async (url, init) => {
    const method = init?.method || 'GET';
    const headers = init?.headers || {};
    const bodyJson = init?.body ? JSON.parse(init.body) : null;
    requests.push({ url, method, headers, body: bodyJson });

    if (url.includes('/api/demo/sessions/') && url.endsWith('/focus-events') && method === 'POST') {
      seq += 1;
      return {
        ok: true,
        json: async () => ({
          success: true,
          event: {
            event_id: `fev_demo_${seq}`,
            id: `fev_demo_${seq}`,
            session_type: 'demo',
            interview_id: bodyJson.interviewId,
            event_type: bodyJson.eventType,
            client_event_key: bodyJson.clientEventKey,
            event_sequence: seq,
            event_timestamp: '2026-12-15T10:30:00Z',
            acknowledged: false
          }
        })
      };
    }
    if (url.includes('/return')) {
      return { ok: true, json: async () => ({ success: true, event: { event_id: 'fev_demo_1', return_timestamp: '2026-12-15T10:30:04Z', duration_away_sec: 4 } }) };
    }
    if (url.includes('/acknowledge')) {
      return { ok: true, json: async () => ({ success: true, event: { event_id: 'fev_demo_1', acknowledged: true, acknowledged_at: '2026-12-15T10:30:05Z' } }) };
    }
    return { ok: true, json: async () => ({ success: true }) };
  };

  const storage = createMemoryStorage();
  const monitor = createFocusMonitor({
    interviewId: 'demo_local_temp',
    userId: 'demo_guest',
    sessionMode: 'demo',
    demoToken: null,
    documentRef: doc,
    windowRef: win,
    hostContainer: body,
    storage,
    fetchFn: mockFetch
  });

  monitor.start();

  // Trigger tab switch before async session creation resolves -> queued cleanly
  doc.hidden = true;
  doc.visibilityState = 'hidden';
  doc.dispatchEvent('visibilitychange');
  assert.equal(monitor.getState().warningCount, 1);

  // Resolve backend demo credentials -> queued create flushes automatically with X-Demo-Session-Token
  monitor.setSessionCredentials({ nextInterviewId: 'demo_srv_123', nextDemoToken: 'tok_demo_secret' });
  await new Promise((r) => setTimeout(r, 15));

  const postReqs = requests.filter((r) => r.method === 'POST');
  assert.equal(postReqs.length, 1);
  assert.match(postReqs[0].url, /\/api\/demo\/sessions\/demo_srv_123\/focus-events$/);
  assert.equal(postReqs[0].headers['X-Demo-Session-Token'], 'tok_demo_secret');

  // Return shows blocking warning modal; user cannot bypass via End Demo modal while warning is open
  doc.hidden = false;
  doc.visibilityState = 'visible';
  doc.dispatchEvent('visibilitychange');
  assert.equal(monitor.getState().hasOpenWarning, true);

  monitor.openEndConfirmationModal({
    answeredCount: 1,
    totalQuestions: 3,
    badgeLabel: 'End Free Demo?',
    titleLabel: 'End Free Demo Session Early?',
    confirmLabel: 'Confirm End Demo',
    onConfirmEnd: () => {}
  });
  assert.equal(monitor.getState().hasOpenEndConfirm, false, 'End modal must not overlap/bypass open warning');

  // Acknowledge warning, then End Demo modal opens with Demo labels
  await body.querySelector('#iq-focus-ack-continue-btn').click();
  assert.equal(monitor.getState().hasOpenWarning, false);

  let endConfirmed = false;
  monitor.openEndConfirmationModal({
    answeredCount: 1,
    totalQuestions: 3,
    badgeLabel: 'End Free Demo?',
    titleLabel: 'End Free Demo Session Early?',
    confirmLabel: 'Confirm End Demo',
    onConfirmEnd: () => { endConfirmed = true; }
  });
  const endOverlay = body.querySelector('#iq-end-confirm-overlay');
  assert.ok(endOverlay);
  assert.match(endOverlay.innerHTML, /Confirm End Demo/);
  await endOverlay.querySelector('#iq-end-confirm-btn').click();
  assert.equal(endConfirmed, true);

  monitor.stop();
  assert.equal(doc.listenerCount('visibilitychange'), 0);
});

test('Free Demo recovery preserves pending warnings across refresh and clears cleanly on completion', () => {
  const storage = createMemoryStorage();
  const saved = saveActiveDemoState({
    demoSessionId: 'demo_rec_55',
    demoToken: 'tok_55',
    interviewer: { id: 'priya', name: 'Priya Sharma', avatarImage: '/interviewers/priya_sharma.jpg' },
    currentQIndex: 1,
    roundAnswers: [{ question: 'Tell me about yourself.', answerText: 'Hello' }],
    remainingSeconds: 185,
    liveTranscript: 'My skills include...',
    manualAnswerBuffer: 'Typed demo note',
    focusWarningCount: 1,
    focusEvents: [{ event_type: 'PAGE_HIDDEN', acknowledged: false }],
    pendingWarningEvent: { event_type: 'PAGE_HIDDEN', acknowledged: false }
  }, storage);
  assert.equal(saved, true);

  const loaded = loadActiveDemoState(storage);
  assert.equal(loaded.found, true);
  assert.equal(loaded.state.demoSessionId, 'demo_rec_55');
  assert.equal(loaded.state.currentQIndex, 1);
  assert.equal(loaded.state.pendingWarningEvent.acknowledged, false);

  // Restoring monitor with initialPendingEvent re-opens blocking warning immediately
  const { doc, win, body } = createFakeEnvironment();
  const restoredMonitor = createFocusMonitor({
    interviewId: loaded.state.demoSessionId,
    sessionMode: 'demo',
    demoToken: loaded.state.demoToken,
    initialCount: loaded.state.focusWarningCount,
    initialEvents: loaded.state.focusEvents,
    initialPendingEvent: loaded.state.pendingWarningEvent,
    documentRef: doc,
    windowRef: win,
    hostContainer: body,
    storage
  });
  restoredMonitor.start();
  assert.equal(restoredMonitor.getState().hasOpenWarning, true);
  restoredMonitor.stop();

  clearActiveDemoState(storage);
  assert.equal(loadActiveDemoState(storage).found, false);
});

test('Free Demo report HTML displays return timestamp, acknowledgement timestamp, and Demo integration source checks pass', () => {
  const html = renderFocusMonitoringSectionHtml({
    focusEvents: [
      {
        event_sequence: 1,
        event_type: 'PAGE_HIDDEN',
        event_timestamp: '2026-12-15T10:30:00Z',
        return_timestamp: '2026-12-15T10:30:06Z',
        duration_away_sec: 6,
        acknowledged: true,
        acknowledged_at: '2026-12-15T10:30:07Z'
      }
    ]
  });
  assert.match(html, /Returned At/);
  assert.match(html, /6s/);
  assert.match(html, /Acknowledged •/);

  const root = process.cwd();
  const demoJs = fs.readFileSync(path.join(root, 'src/modules/demoInterview.js'), 'utf8');
  const mainJs = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');

  assert.match(demoJs, /sessionMode:\s*'demo'/);
  assert.match(demoJs, /requestInterviewFullscreen/);
  assert.match(demoJs, /Confirm End Demo/);
  assert.match(demoJs, /demo-focus-monitoring-mount/);
  assert.equal(/\bconfirm\s*\(/.test(demoJs), false, 'Native confirm() must not remain in demoInterview.js');
  assert.match(mainJs, /isNavigationLocked/);
  assert.match(mainJs, /loadActiveDemoState/);
});
