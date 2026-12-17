import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  INTERVIEWERS,
  getInterviewerForRole
} from '../src/data/questionBank.js';

if (!globalThis.localStorage) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(String(key), String(value)),
    removeItem: (key) => store.delete(String(key)),
    clear: () => store.clear()
  };
}

const {
  selectRandomDemoInterviewer,
  createDemoSessionState,
  renderDemoInterview
} = await import('../src/modules/demoInterview.js');

function createClassListStub() {
  const classes = new Set();
  return {
    add: (...items) => items.forEach((c) => classes.add(c)),
    remove: (...items) => items.forEach((c) => classes.delete(c)),
    contains: (c) => classes.has(c)
  };
}

function createFakeDomEnvironment() {
  const elementsById = new Map();
  const appendedHead = [];

  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  const originalUtterance = globalThis.SpeechSynthesisUtterance;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCaf = globalThis.cancelAnimationFrame;

  const documentStub = {
    getElementById: (id) => elementsById.get(id) || null,
    createElement: (tag) => {
      const node = {
        tagName: String(tag).toUpperCase(),
        id: '',
        textContent: '',
        className: '',
        style: {},
        classList: createClassListStub(),
        listeners: {},
        addEventListener(type, fn) {
          this.listeners[type] = fn;
        }
      };
      return node;
    },
    head: {
      appendChild: (node) => {
        if (node?.id) elementsById.set(node.id, node);
        appendedHead.push(node);
      }
    },
    body: { classList: createClassListStub() },
    documentElement: { classList: createClassListStub() }
  };

  function createFakeContainer() {
    let html = '';
    const listeners = new Map();
    const getOrCreateEl = (selector) => {
      if (!listeners.has(selector)) {
        listeners.set(selector, {
          selector,
          value: '',
          textContent: '',
          className: '',
          style: {},
          classList: createClassListStub(),
          handlers: {},
          addEventListener(type, fn) {
            this.handlers[type] = fn;
          },
          click() {
            if (this.handlers.click) this.handlers.click();
          },
          play: () => Promise.resolve()
        });
      }
      return listeners.get(selector);
    };

    return {
      get innerHTML() {
        return html;
      },
      set innerHTML(val) {
        html = String(val);
        listeners.clear();
      },
      querySelector(selector) {
        if (
          selector === '#demo-start-btn'
          || selector === '#demo-back-btn'
          || selector === '#demo-replay-btn'
          || selector === '#demo-end-btn'
          || selector === '#btn-mode-auto'
          || selector === '#btn-mode-manual'
          || selector === '#demo-signup-btn'
          || selector === '#demo-home-btn'
          || selector === '.avatar-live-status-badge'
          || selector === '.avatar-glow-ring'
          || selector === '.avatar-frame-wrapper'
        ) {
          return getOrCreateEl(selector);
        }
        return null;
      },
      querySelectorAll() {
        return [];
      }
    };
  }

  const spokenUtterances = [];
  globalThis.document = documentStub;
  globalThis.SpeechSynthesisUtterance = function SpeechSynthesisUtterance(text) {
    this.text = text;
    this.voice = null;
    this.pitch = 1;
    this.rate = 1;
  };
  globalThis.window = {
    speechSynthesis: {
      getVoices: () => [
        { name: 'Google US English', lang: 'en-US' },
        { name: 'Daniel', lang: 'en-GB' },
        { name: 'Samantha', lang: 'en-US' }
      ],
      cancel: () => {},
      speak: (utterance) => {
        spokenUtterances.push(utterance);
        if (typeof utterance.onstart === 'function') utterance.onstart();
        if (typeof utterance.onend === 'function') utterance.onend();
      }
    }
  };

  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};

  return {
    createFakeContainer,
    spokenUtterances,
    restore() {
      globalThis.document = originalDocument;
      globalThis.window = originalWindow;
      globalThis.SpeechSynthesisUtterance = originalUtterance;
      globalThis.requestAnimationFrame = originalRaf;
      globalThis.cancelAnimationFrame = originalCaf;
    }
  };
}

test('▶ InterviewIQ — Try Free Demo Random Interviewer Selection Suite', async (t) => {
  await t.test('1 & 2. New demo sessions select from existing interviewer collection and produce different interviewers across sessions', () => {
    const pickedIds = new Set();
    const samples = [0.05, 0.25, 0.45, 0.65, 0.85];

    for (const r of samples) {
      const session = createDemoSessionState({ randomFn: () => r });
      assert.ok(session.interviewer, 'Session must include an interviewer');
      assert.ok(session.interviewer.name);
      assert.ok(session.interviewer.avatarImage.startsWith('/interviewers/'));
      assert.ok(Array.isArray(session.interviewer.greetings) && session.interviewer.greetings.length === 3);
      assert.ok(
        session.interviewer.greetings[0].includes(session.interviewer.name),
        'First greeting must introduce the selected interviewer by name'
      );

      // Verify asset file exists in public/
      const assetDiskPath = path.join(
        process.cwd(),
        'public',
        session.interviewer.avatarImage.replace(/^\//, '')
      );
      assert.ok(
        fs.existsSync(assetDiskPath),
        `Expected interviewer image asset to exist on disk: ${assetDiskPath}`
      );

      pickedIds.add(session.interviewer.id);
    }

    assert.equal(
      pickedIds.size,
      INTERVIEWERS.length,
      'Controlled random samples should reach all configured interviewers'
    );
  });

  await t.test('3 & 7. Same interviewer persists across intro, active interview UI, and report inside one session without re-randomizing', () => {
    const env = createFakeDomEnvironment();
    let session = null;
    try {
      const container = env.createFakeContainer();
      let randomCalls = 0;
      const randomFn = () => {
        randomCalls++;
        return 0.25; // Priya Sharma
      };

      session = renderDemoInterview(container, () => {}, () => {}, { randomFn });
      assert.equal(randomCalls, 1, 'Random selection must happen once when initializing session');
      assert.equal(session.interviewer.name, 'Priya Sharma (AI Bot)');
      assert.ok(container.innerHTML.includes('Priya Sharma (AI Bot)'));
      assert.ok(container.innerHTML.includes('/interviewers/priya_sharma.jpg'));
      assert.ok(container.innerHTML.includes('She will ask you 3 foundational interview questions'));
      assert.ok(container.innerHTML.includes('demo-start-btn'));
      assert.ok(container.innerHTML.includes('demo-back-btn'));

      // Start the demo interview (transitions intro -> interview UI)
      container.querySelector('#demo-start-btn').click();
      assert.equal(session.phase, 'interview');
      assert.equal(randomCalls, 1, 'Starting interview from intro must not re-randomize interviewer');
      assert.ok(container.innerHTML.includes('Priya Sharma (AI Bot)'));
      assert.ok(container.innerHTML.includes('/interviewers/priya_sharma.jpg'));
      assert.ok(container.innerHTML.includes('Question 1 of 3'));
      assert.ok(container.innerHTML.includes('demo-transcript-box'));
      assert.ok(container.innerHTML.includes('demo-manual-input'));

      // Replay triggers voice without changing interviewer
      container.querySelector('#demo-replay-btn').click();
      assert.equal(randomCalls, 1);
      assert.ok(env.spokenUtterances.length >= 1);
      assert.ok(env.spokenUtterances[0].text.includes('Priya Sharma (AI Bot)'));

      // Resuming on Q2 retains Priya Sharma cleanly
      const q2Session = renderDemoInterview(container, () => {}, () => {}, {
        existingSession: { ...session, phase: 'interview', currentQIndex: 1 },
        randomFn: () => 0.85 // Would pick Dr. Kavita Sen if re-randomized
      });
      assert.equal(q2Session.interviewer.name, 'Priya Sharma (AI Bot)');
      assert.ok(container.innerHTML.includes('Question 2 of 3'));
      assert.ok(container.innerHTML.includes('Priya Sharma (AI Bot)'));

      // Resuming into report phase renders Priya Sharma as evaluator
      renderDemoInterview(container, () => {}, () => {}, {
        existingSession: { ...session, phase: 'report', roundAnswers: [] },
        randomFn: () => 0.85
      });
      assert.ok(container.innerHTML.includes('Evaluated by <strong style="color: #38bdf8;">Priya Sharma (AI Bot)</strong>'));
      assert.equal(randomCalls, 1, 'Transitioning across phases must never re-run random selection');
    } finally {
      session?.cleanup?.();
      env.restore();
    }
  });

  await t.test('4. Starting a new demo or restarting with forceNew produces a fresh interviewer selection', () => {
    const first = createDemoSessionState({ randomFn: () => 0.25 }); // Priya Sharma
    const restarted = createDemoSessionState({
      existingSession: first,
      forceNew: true,
      randomFn: () => 0.45 // Rohan Mehta
    });

    assert.equal(first.interviewer.id, 'priya');
    assert.equal(restarted.interviewer.id, 'rohan');
    assert.equal(restarted.phase, 'intro');
    assert.equal(restarted.currentQIndex, 0);
  });

  await t.test('5. Resuming an existing demo retains the selected interviewer even when randomFn changes', () => {
    const started = createDemoSessionState({ randomFn: () => 0.65 }); // Ananya Iyer
    const resumed = createDemoSessionState({
      existingSession: {
        ...started,
        phase: 'interview',
        currentQIndex: 2
      },
      randomFn: () => 0.05 // Would pick Vikram if re-randomized
    });

    assert.equal(resumed.interviewer.id, 'ananya');
    assert.equal(resumed.interviewer.name, 'Ananya Iyer (AI Bot)');
    assert.equal(resumed.phase, 'interview');
    assert.equal(resumed.currentQIndex, 2);
  });

  await t.test('6. Empty, invalid, or single-item interviewer collections and edge random values are handled safely', () => {
    const emptyPicked = selectRandomDemoInterviewer([], () => 0.5);
    assert.equal(emptyPicked.name, 'Vikram Malhotra (AI Bot)');
    assert.equal(emptyPicked.avatarImage, '/interviewers/vikram_malhotra.jpg');

    const nullPicked = selectRandomDemoInterviewer(null, () => 0.5);
    assert.equal(nullPicked.name, 'Vikram Malhotra (AI Bot)');

    const invalidEntriesPicked = selectRandomDemoInterviewer(
      [null, {}, { name: 'Missing Image' }, { avatarImage: '/x.jpg' }],
      () => 0.5
    );
    assert.equal(invalidEntriesPicked.name, 'Vikram Malhotra (AI Bot)');

    const singleEntryPicked = selectRandomDemoInterviewer(
      [{ id: 'priya', name: 'Priya Sharma (AI Bot)', title: 'Lead AI Architect', avatarImage: '/interviewers/priya_sharma.jpg' }],
      () => 0.99
    );
    assert.equal(singleEntryPicked.name, 'Priya Sharma (AI Bot)');

    const boundaryNaN = selectRandomDemoInterviewer(INTERVIEWERS, () => Number.NaN);
    assert.equal(boundaryNaN.id, INTERVIEWERS[0].id);

    const boundaryOne = selectRandomDemoInterviewer(INTERVIEWERS, () => 1);
    assert.equal(boundaryOne.id, INTERVIEWERS[INTERVIEWERS.length - 1].id);
  });

  await t.test('8. Normal authenticated interview role-to-interviewer assignment remains unaffected', () => {
    assert.equal(getInterviewerForRole('software_developer').name, 'Vikram Malhotra (AI Bot)');
    assert.equal(getInterviewerForRole('hr_interview').name, 'Ananya Iyer (AI Bot)');
    assert.equal(getInterviewerForRole('aiml_engineer').name, 'Priya Sharma (AI Bot)');
  });
});
