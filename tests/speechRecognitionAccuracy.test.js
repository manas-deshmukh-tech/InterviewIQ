import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(String(key), String(value));
    },
    removeItem(key) {
      store.delete(String(key));
    },
    clear() {
      store.clear();
    }
  };
}

class MockSpeechRecognition {
  constructor() {
    this.continuous = false;
    this.interimResults = false;
    this.lang = 'en-US';
    this.maxAlternatives = 1;
    this.grammars = null;
    this.startCount = 0;
    this.stopCount = 0;
    MockSpeechRecognition.instances.push(this);
  }
  start() {
    this.startCount++;
    if (this.onstart) this.onstart();
  }
  stop() {
    this.stopCount++;
    if (this.onend) this.onend();
  }
}
MockSpeechRecognition.instances = [];

const origWindow = globalThis.window;
const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const origStorage = globalThis.localStorage;

globalThis.localStorage = createMemoryStorage();
globalThis.window = {
  SpeechRecognition: MockSpeechRecognition,
  speechSynthesis: null
};
Object.defineProperty(globalThis, 'navigator', {
  value: {
    language: 'en-IN',
    languages: ['en-IN', 'en-US'],
    mediaDevices: undefined
  },
  configurable: true
});

const {
  STORAGE_SPEECH_LANG,
  resolveRecognitionLang,
  normalizeSpeechTranscript,
  selectBestRecognitionAlternative,
  mergeTranscriptChunks
} = await import('../src/modules/speechTranscriptNormalizer.js');

const { SpeechEngine } = await import('../src/modules/speechEngine.js');
const {
  renderSpeechLangOptionsHTML,
  setSpeechWarningState
} = await import('../src/modules/liveInterviewUI.js');

function buildSpeechResultEvent(items, resultIndex = 0) {
  const results = items.map((item) => {
    const alts = item.alternatives.map((a) => ({
      transcript: a.transcript,
      confidence: a.confidence ?? 0.9
    }));
    const resultObj = {
      isFinal: Boolean(item.isFinal),
      length: alts.length
    };
    alts.forEach((a, idx) => {
      resultObj[idx] = a;
    });
    return resultObj;
  });
  return { resultIndex, results };
}

test('InterviewIQ — Speech Recognition Accuracy, Abbreviations, Accents & Pipeline Safety', async (t) => {
  t.after(() => {
    globalThis.window = origWindow;
    if (origNavDesc) {
      Object.defineProperty(globalThis, 'navigator', origNavDesc);
    }
    globalThis.localStorage = origStorage;
  });

  await t.test('1. IMCC vs ICC: never blindly guesses missing M in ICC, preserves IMCC when heard', () => {
    assert.equal(normalizeSpeechTranscript('I am studying at IMCC in Pune'), 'I am studying at IMCC in Pune');
    assert.equal(normalizeSpeechTranscript('imcc pune campus'), 'IMCC pune campus');

    // Critical guardrail: standalone "ICC" must NEVER be silently rewritten to "IMCC"
    assert.equal(normalizeSpeechTranscript('I watched the ICC tournament yesterday'), 'I watched the ICC tournament yesterday');
    assert.equal(normalizeSpeechTranscript('My institute is ICC'), 'My institute is ICC');
    assert.equal(normalizeSpeechTranscript('I C C'), 'ICC');
  });

  await t.test('2. Separate spoken letters normalize accurately into college & technical abbreviations', () => {
    assert.equal(normalizeSpeechTranscript('I study at I M C C'), 'I study at IMCC');
    assert.equal(normalizeSpeechTranscript('I. M. C. C. Pune'), 'IMCC Pune');
    assert.equal(normalizeSpeechTranscript('I am pursuing m c a'), 'I am pursuing MCA');
    assert.equal(normalizeSpeechTranscript('M E S I M C C college'), 'MES IMCC college');
    assert.equal(normalizeSpeechTranscript('I built an A I chatbot'), 'I built an AI chatbot');
    assert.equal(normalizeSpeechTranscript('Used S Q L and H T M L with C S S'), 'Used SQL and HTML with CSS');
    assert.equal(normalizeSpeechTranscript('Called an A P I over H T T P S'), 'Called an API over HTTPS');
    assert.equal(normalizeSpeechTranscript('Designed U I and U X using J S O N and J W T'), 'Designed UI and UX using JSON and JWT');
    assert.equal(normalizeSpeechTranscript('Worked on M L and N L P pipelines'), 'Worked on ML and NLP pipelines');
  });

  await t.test('3. Programming & database multi-word compounds normalize cleanly', () => {
    assert.equal(
      normalizeSpeechTranscript('Used java script, type script, python, and node js'),
      'Used JavaScript, TypeScript, Python, and Node.js'
    );
    assert.equal(
      normalizeSpeechTranscript('Migrated from my sequel to post gres q l and no sql mongo db'),
      'Migrated from MySQL to PostgreSQL and NoSQL MongoDB'
    );
    assert.equal(
      normalizeSpeechTranscript('Built a rest api with fast api, graph ql, and react js'),
      'Built a REST API with FastAPI, GraphQL, and React.js'
    );
  });

  await t.test('4. Context-aware N-best alternative selection resolves IMCC & tech terms from recognizer hypotheses', () => {
    // Recognizer heard both ICC [0] and IMCC [1] in an academic/MCA context
    const eduBest = selectBestRecognitionAlternative(
      [
        { transcript: 'I completed my MCA from ICC Pune', confidence: 0.87 },
        { transcript: 'I completed my MCA from IMCC Pune', confidence: 0.82 }
      ],
      { sessionContext: { questionText: 'Tell me about yourself and your college education' } }
    );
    assert.equal(eduBest.transcript, 'I completed my MCA from IMCC Pune');
    assert.equal(eduBest.selectedIndex, 1);

    // Without IMCC in recognizer alternatives, never fabricates IMCC from ICC
    const noImccAlt = selectBestRecognitionAlternative(
      [
        { transcript: 'I follow ICC matches closely', confidence: 0.91 },
        { transcript: 'I follow I see see matches closely', confidence: 0.60 }
      ],
      { sessionContext: { questionText: 'Tell me about your hobbies' } }
    );
    assert.equal(noImccAlt.transcript, 'I follow ICC matches closely');

    // Out-of-window low confidence alternative is rejected even if keyword exists
    const lowConf = selectBestRecognitionAlternative(
      [
        { transcript: 'I scored well at ICC', confidence: 0.92 },
        { transcript: 'I scored well at IMCC', confidence: 0.25 }
      ],
      { sessionContext: { questionText: 'college background' } }
    );
    assert.equal(lowConf.selectedIndex, 0);
  });

  await t.test('5. Prevents overcorrecting ordinary English words & measurement units', () => {
    assert.equal(normalizeSpeechTranscript('I am writing code today'), 'I am writing code today');
    assert.equal(normalizeSpeechTranscript('I need a good laptop for work'), 'I need a good laptop for work');
    assert.equal(normalizeSpeechTranscript('I react fast when users report bugs'), 'I react fast when users report bugs');
    assert.equal(normalizeSpeechTranscript('Add 5 ml solution to the beaker'), 'Add 5 ml solution to the beaker');
    assert.equal(normalizeSpeechTranscript('Take some rest before testing'), 'Take some rest before testing');
    assert.equal(normalizeSpeechTranscript('I, C and D are options'), 'I, C and D are options');
  });

  await t.test('6. Locale resolution defaults cleanly to en-IN when applicable and safely handles storage failures', () => {
    const store = createMemoryStorage();
    assert.equal(
      resolveRecognitionLang({ navigatorObj: { language: 'en-IN', languages: ['en-IN'] }, storage: store }),
      'en-IN'
    );
    // Indian timezone with en-US browser UI resolves to en-IN automatically
    assert.equal(
      resolveRecognitionLang({ navigatorObj: { language: 'en-US' }, timeZone: 'Asia/Kolkata', storage: store }),
      'en-IN'
    );
    // Explicit override persists in STORAGE_SPEECH_LANG
    const brokenStore = {
      getItem() { throw new Error('denied'); },
      setItem() { throw new Error('denied'); }
    };
    assert.equal(
      resolveRecognitionLang({ navigatorObj: { language: 'en-GB' }, timeZone: 'Europe/London', storage: brokenStore }),
      'en-GB'
    );

    const engine = new SpeechEngine();
    assert.equal(engine.recognition.maxAlternatives, 5);
    assert.equal(engine.setRecognitionLang('en-US'), 'en-US');
    assert.equal(globalThis.localStorage.getItem(STORAGE_SPEECH_LANG), 'en-US');
    assert.equal(engine.setRecognitionLang('en-IN'), 'en-IN');
  });

  await t.test('7. Interim + final merging, boundary deduplication, Pause/Resume & fast-submit flush', async () => {
    globalThis.localStorage.clear();
    const engine = new SpeechEngine();
    engine.setContext({ questionText: 'Introduce yourself and your MCA college', role: 'Software Developer' });

    const updates = [];
    await engine.startCandidateRecording({
      onTranscriptUpdate: (payload) => updates.push(payload)
    });

    const rec = engine.recognition;

    // Interim spoken letters arrive
    rec.onresult(
      buildSpeechResultEvent([
        { isFinal: false, alternatives: [{ transcript: 'I study at I M C C', confidence: 0.7 }] }
      ])
    );
    assert.equal(updates.at(-1).transcript, 'I study at IMCC');

    // Final arrives with alternative disambiguating ICC -> IMCC
    rec.onresult(
      buildSpeechResultEvent([
        {
          isFinal: true,
          alternatives: [
            { transcript: 'I study at ICC', confidence: 0.86 },
            { transcript: 'I study at IMCC', confidence: 0.83 }
          ]
        }
      ])
    );
    assert.equal(updates.at(-1).transcript, 'I study at IMCC');
    assert.equal(updates.at(-1).rawTranscript, 'I study at IMCC');

    // Boundary overlap across session restart is deduplicated cleanly
    assert.equal(
      mergeTranscriptChunks('I built projects using Python and SQL', 'Python and SQL at IMCC'),
      'I built projects using Python and SQL at IMCC'
    );

    // Pause Mic preserves existing transcript!
    const pausedStats = await engine.pauseCandidateRecording();
    assert.equal(pausedStats.transcript, 'I study at IMCC');
    assert.equal(engine.recognizedTranscript, 'I study at IMCC');

    // Resume on same question keeps prior transcript and appends new words
    await engine.startCandidateRecording({
      preserveTranscript: true,
      onTranscriptUpdate: (payload) => updates.push(payload)
    });

    // Unfinalized interim right before Done - Submit is flushed on stopCandidateRecording!
    rec.onresult(
      buildSpeechResultEvent([
        { isFinal: false, alternatives: [{ transcript: 'pursuing M C A with S Q L', confidence: 0.81 }] }
      ])
    );
    const finalStats = await engine.stopCandidateRecording();
    assert.equal(finalStats.transcript, 'I study at IMCC pursuing MCA with SQL');
    assert.equal(finalStats.rawTranscript, 'I study at IMCC pursuing M C A with S Q L');
    // After stopCandidateRecording(), internal buffer resets cleanly for the next question
    assert.equal(engine.recognizedTranscript, '');
  });

  await t.test('8. Recognition errors & empty/incomplete transcripts handled safely', async () => {
    const engine = new SpeechEngine();
    const errors = [];
    const states = [];

    await engine.startCandidateRecording({
      onStateChange: (s) => states.push(s),
      onError: (msg) => errors.push(msg)
    });

    // Empty / whitespace results do not crash or pollute transcript
    engine.recognition.onresult(
      buildSpeechResultEvent([{ isFinal: true, alternatives: [{ transcript: '   ', confidence: 0.9 }] }])
    );
    assert.equal(engine.recognizedTranscript, '');

    // Transient no-speech keeps listening alive
    engine.recognition.onerror({ error: 'no-speech' });
    assert.equal(states.at(-1), 'NO_SPEECH');
    assert.equal(engine.isListening, true);

    // Fatal permission denial stops listening cleanly and reports clear message
    engine.recognition.onerror({ error: 'not-allowed' });
    assert.equal(states.at(-1), 'ERROR');
    assert.equal(engine.isListening, false);
    assert.ok(errors.at(-1).includes('permission'));

    const stats = await engine.stopCandidateRecording();
    assert.equal(stats.transcript, '');
    assert.equal(stats.wordCount, 0);
  });

  await t.test('9. Active & Demo interview screens integrate locale picker, Pause preservation, and Edit button cleanly', async () => {
    const optsHtml = renderSpeechLangOptionsHTML('en-IN', [
      { code: 'en-IN', label: 'English (India)' },
      { code: 'en-US', label: 'English (US)' }
    ]);
    assert.ok(optsHtml.includes('<option value="en-IN" selected>English (India)</option>'));

    const warnEl = { textContent: '', style: {} };
    setSpeechWarningState(warnEl, 'Mic permission denied');
    assert.equal(warnEl.textContent, 'Mic permission denied');
    assert.equal(warnEl.style.display, 'block');
    setSpeechWarningState(warnEl, '');
    assert.equal(warnEl.style.display, 'none');

    const activeSrc = fs.readFileSync(path.resolve('src/modules/activeInterview.js'), 'utf8');
    const demoSrc = fs.readFileSync(path.resolve('src/modules/demoInterview.js'), 'utf8');
    assert.ok(activeSrc.includes('pauseCandidateRecording'));
    assert.ok(activeSrc.includes('preserveTranscript: resumingPaused'));
    assert.ok(activeSrc.includes('active-edit-transcript-btn'));
    assert.ok(activeSrc.includes('active-speech-lang'));
    assert.ok(demoSrc.includes('pauseCandidateRecording'));
    assert.ok(demoSrc.includes('preserveTranscript: resumingPaused'));
    assert.ok(demoSrc.includes('demo-edit-transcript-btn'));
    assert.ok(demoSrc.includes('demo-speech-lang'));
    assert.ok(activeSrc.includes('speechEngine.reset();'));
    assert.ok(demoSrc.includes('speechEngine.reset();'));

    // Async getUserMedia cancellation race stops leaked tracks and does not start recognition
    let trackStopped = false;
    const prevMediaDevices = globalThis.navigator.mediaDevices;
    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      value: {
        async getUserMedia() {
          await new Promise((r) => setTimeout(r, 15));
          return {
            getTracks() {
              return [{ stop() { trackStopped = true; } }];
            }
          };
        }
      },
      configurable: true
    });

    const raceEngine = new SpeechEngine();
    const startsBefore = raceEngine.recognition.startCount;
    const startPromise = raceEngine.startCandidateRecording({});
    raceEngine.reset();
    await startPromise;
    assert.equal(trackStopped, true);
    assert.equal(raceEngine.recognition.startCount, startsBefore);

    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      value: prevMediaDevices,
      configurable: true
    });
  });

  await t.test('10. Unsupported Web Speech, mic permission denial, language fallback & TTS cancel safety', async () => {
    // A. Missing SpeechRecognition emits UNSUPPORTED + clear error + sets isListening = false
    const prevRec = globalThis.window.SpeechRecognition;
    globalThis.window.SpeechRecognition = undefined;
    const unsupportedEngine = new SpeechEngine();
    const uStates = [];
    const uErrors = [];
    await unsupportedEngine.startCandidateRecording({
      onStateChange: (s) => uStates.push(s),
      onError: (e) => uErrors.push(e)
    });
    assert.equal(unsupportedEngine.isListening, false);
    assert.equal(uStates.at(-1), 'UNSUPPORTED');
    assert.ok(uErrors.at(-1).toLowerCase().includes('not supported') || uErrors.at(-1).toLowerCase().includes('unavailable'));
    globalThis.window.SpeechRecognition = prevRec;

    // B. getUserMedia NotAllowedError stops listening cleanly without starting SpeechRecognition
    const prevMedia = globalThis.navigator.mediaDevices;
    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      value: {
        async getUserMedia() {
          const err = new Error('Permission denied');
          err.name = 'NotAllowedError';
          throw err;
        }
      },
      configurable: true
    });
    const deniedEngine = new SpeechEngine();
    const startsBeforeDeny = deniedEngine.recognition.startCount;
    const denyStates = [];
    const denyErrors = [];
    await deniedEngine.startCandidateRecording({
      onStateChange: (s) => denyStates.push(s),
      onError: (e) => denyErrors.push(e)
    });
    assert.equal(deniedEngine.isListening, false);
    assert.equal(denyStates.at(-1), 'ERROR');
    assert.ok(denyErrors.at(-1).toLowerCase().includes('denied'));
    assert.equal(deniedEngine.recognition.startCount, startsBeforeDeny);
    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      value: prevMedia,
      configurable: true
    });

    // C. language-not-supported falls back from en-IN to en-US gracefully
    const langEngine = new SpeechEngine();
    langEngine.setRecognitionLang('en-IN', { persist: false });
    const langErrors = [];
    await langEngine.startCandidateRecording({
      onError: (e) => langErrors.push(e)
    });
    langEngine.recognition.onerror({ error: 'language-not-supported' });
    assert.equal(langEngine.getRecognitionLang(), 'en-US');
    assert.equal(langEngine.recognition.lang, 'en-US');
    assert.equal(langEngine.isListening, true);
    assert.ok(langErrors.at(-1).includes('English (US)'));

    // D. network error stops cleanly after repeated failures rather than silently staying active
    langEngine.recognition.onerror({ error: 'network' });
    assert.equal(langEngine.isListening, true);
    langEngine.recognition.onerror({ error: 'network' });
    assert.equal(langEngine.isListening, false);
    assert.ok(langErrors.at(-1).toLowerCase().includes('network'));

    // E. Canceling an utterance via speak() / stopSpeaking() ignores stale onerror('canceled')
    const prevSynth = globalThis.window.speechSynthesis;
    const prevUtt = globalThis.SpeechSynthesisUtterance;
    const utts = [];
    globalThis.SpeechSynthesisUtterance = function FakeUtterance(text) {
      this.text = text;
    };
    globalThis.window.speechSynthesis = {
      getVoices: () => [],
      cancel: () => {},
      speak: (u) => { utts.push(u); }
    };
    const ttsEngine = new SpeechEngine();
    let staleCalled = false;
    let activeCalled = false;
    ttsEngine.speak('First', 'vikram', () => { staleCalled = true; });
    const firstUtt = utts[0];
    ttsEngine.speak('Second', 'vikram', () => { activeCalled = true; });
    firstUtt.onerror({ error: 'canceled' });
    assert.equal(staleCalled, false);
    utts[1].onend();
    assert.equal(activeCalled, true);
    globalThis.window.speechSynthesis = prevSynth;
    globalThis.SpeechSynthesisUtterance = prevUtt;
  });
});
