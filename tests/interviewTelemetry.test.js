import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SpeechEngine } from '../src/modules/speechEngine.js';

if (!globalThis.localStorage) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(String(k), String(v)),
    removeItem: (k) => store.delete(String(k)),
    clear: () => store.clear()
  };
}

const { evaluateAnswer } = await import('../src/modules/scoringEngine.js');
const { renderFeedbackReport } = await import('../src/modules/feedbackReport.js');

function createMockContainer() {
  const listeners = new Map();
  const el = {
    innerHTML: '',
    style: {},
    classList: { add: () => {}, remove: () => {}, contains: () => false },
    addEventListener: (ev, fn) => { listeners.set(ev, fn); },
    querySelector: () => null,
    querySelectorAll: () => []
  };
  return el;
}

test('evaluateAnswer never fabricates 135 WPM or 2.2s delay for silent or typed-only answers', () => {
  const q = {
    question: 'Explain database indexing.',
    idealKeywords: ['index', 'b-tree', 'query'],
    idealAnswer: 'B-Tree indexes speed up query lookups.'
  };

  const silent = evaluateAnswer({ questionObj: q, answerText: '', deliveryTelemetry: {} });
  assert.equal(silent.overallScore, 0);
  assert.equal(silent.metrics.avgPaceWpm, 0);
  assert.equal(silent.metrics.responseDelaySec, null);
  assert.equal(silent.metrics.pausesCount, 0);
  assert.equal(silent.metrics.fillerWordsCount, 0);

  const typed = evaluateAnswer({
    questionObj: q,
    answerText: 'B-Tree indexes speed up database query lookups by reducing disk reads.',
    deliveryTelemetry: { avgPaceWpm: 0, responseDelaySec: null, pausesCount: 0, fillerWordsCount: 0 }
  });
  assert.equal(typed.deliveryAnalysis.paceEvaluation.status, 'Not Measured');
  assert.equal(typed.deliveryAnalysis.delayEvaluation.status, 'Not Measured');
  assert.match(typed.explainableRubric.clarity.evidence, /Typed or non-verbal response/);
  assert.doesNotMatch(typed.explainableRubric.clarity.evidence, /135 WPM/);
});

test('SpeechEngine returns null responseDelaySec when no speech occurred and ignores delayed onresult callbacks for pauses', async () => {
  const engine = new SpeechEngine();
  engine.recognition = { start: () => {}, stop: () => {}, abort: () => {} };

  await engine.startCandidateRecording({ saveRecording: false });
  const silentResult = await engine.stopCandidateRecording();
  assert.equal(silentResult.responseDelaySec, null);
  assert.equal(silentResult.pausesCount, 0);

  // Delayed onresult callbacks alone without Web Audio silence must not increment pausesCount
  await engine.startCandidateRecording({ saveRecording: false });
  engine.lastSpeechTimestamp = Date.now() - 5000;
  engine.handleRecognitionResult({
    resultIndex: 0,
    results: [
      Object.assign([{ transcript: 'hello world', confidence: 0.9 }], { isFinal: true })
    ]
  });
  const spokenResult = await engine.stopCandidateRecording();
  assert.equal(spokenResult.pausesCount, 0);
});

test('SpeechEngine pause/resume clears lastSpeechTimestamp and missing AudioContext degrades safely', async () => {
  const originalWindow = globalThis.window;
  try {
    globalThis.window = {}; // AudioContext missing
    const engine = new SpeechEngine();
    engine.recognition = { start: () => {}, stop: () => {}, abort: () => {} };

    await engine.startCandidateRecording({ saveRecording: false });
    engine.lastSpeechTimestamp = Date.now() - 4000;
    const paused = await engine.pauseCandidateRecording();
    assert.equal(engine.lastSpeechTimestamp, 0);
    assert.equal(paused.pausesCount, 0);

    await engine.startCandidateRecording({ preserveTranscript: true, saveRecording: false });
    assert.equal(engine.lastSpeechTimestamp, 0);
    engine.reset();
  } finally {
    globalThis.window = originalWindow;
  }
});

test('SpeechEngine Web Audio RMS sampling detects vocal pauses and trailing silence', async (t) => {
  const originalWindow = globalThis.window;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;

  t.after(() => {
    globalThis.window = originalWindow;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
  });

  let sampleLevel = 40;
  let rafCallback = null;
  globalThis.requestAnimationFrame = (cb) => {
    rafCallback = cb;
    return 1;
  };
  globalThis.cancelAnimationFrame = () => { rafCallback = null; };

  globalThis.window = {
    AudioContext: class FakeAudioContext {
      constructor() { this.state = 'running'; }
      resume() { return Promise.resolve(); }
      close() { return Promise.resolve(); }
      createMediaStreamSource() { return { connect: () => {} }; }
      createAnalyser() {
        return {
          fftSize: 64,
          frequencyBinCount: 4,
          getByteFrequencyData: (arr) => { arr.fill(sampleLevel); }
        };
      }
    }
  };

  const engine = new SpeechEngine();
  engine.mediaStream = {
    getAudioTracks: () => [{ readyState: 'live', stop: () => {} }],
    getTracks: () => [{ readyState: 'live', stop: () => {} }]
  };
  engine.recognition = { start: () => {}, stop: () => {}, abort: () => {} };

  await engine.startCandidateRecording({ saveRecording: false });
  // Voice detected at sampleLevel=40 -> normalized ~31 (>= 8)
  assert.equal(engine._hasDetectedVoice, true);

  // Drop to silence (0) and simulate > 1.6s trailing silence before stop
  sampleLevel = 0;
  rafCallback?.();
  engine._silenceStartAt = Date.now() - 2500;

  const result = await engine.stopCandidateRecording();
  assert.equal(result.pausesCount, 1);
});

test('activeInterview, demoInterview, and appLayout contain no fabricated 135 WPM / count*2 / static filler fallbacks', () => {
  const activeSrc = fs.readFileSync(path.resolve('src/modules/activeInterview.js'), 'utf8');
  const demoSrc = fs.readFileSync(path.resolve('src/modules/demoInterview.js'), 'utf8');
  const appLayoutSrc = fs.readFileSync(path.resolve('src/modules/appLayout.js'), 'utf8');

  assert.doesNotMatch(activeSrc, /fillerWordsList:\s*\['um',\s*'like',\s*'basically'\]/);
  assert.doesNotMatch(activeSrc, /pausesCount:\s*Math\.round\(count\s*\*\s*2\)/);
  assert.doesNotMatch(activeSrc, /\|\|\s*135\b/);
  assert.doesNotMatch(activeSrc, /liveTranscript\s*\?\s*92\s*:\s*82/);
  assert.doesNotMatch(demoSrc, /liveTranscript\s*\?\s*92\s*:\s*82/);
  assert.doesNotMatch(appLayoutSrc, /\|\|\s*135\b/);
});

test('feedbackReport renders dash placeholders when avgPaceWpm is 0 and responseDelaySec is null', () => {
  const container = createMockContainer();
  const handle = renderFeedbackReport(container, {
    id: 'inv_unavailable_test',
    category: 'Technical',
    role: 'Backend Engineer',
    overallScore: 70,
    metrics: {
      correctness: 70,
      depth: 70,
      clarity: 70,
      examples: 70,
      avgPaceWpm: 0,
      responseDelaySec: null,
      fillerWordsCount: 0,
      pausesCount: 0
    },
    answers: [
      {
        question: 'Explain indexing.',
        answerText: 'Typed answer.',
        evaluation: { overallScore: 70, metrics: { correctness: 70, depth: 70, clarity: 70, examples: 70 } }
      }
    ]
  });

  assert.match(container.innerHTML, /Avg Speech Pace:<\/span>\s*<strong[^>]*>—<\/strong>/);
  assert.match(container.innerHTML, /Response Delay:<\/span>\s*<strong[^>]*>—<\/strong>/);
  assert.doesNotMatch(container.innerHTML, /135 WPM/);
  handle?.cleanup?.();
});

test('SpeechEngine detects mid-answer pause when voice resumes after > 1.6s silence', async (t) => {
  const originalWindow = globalThis.window;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;

  t.after(() => {
    globalThis.window = originalWindow;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
  });

  let sampleLevel = 45;
  let rafCallback = null;
  globalThis.requestAnimationFrame = (cb) => {
    rafCallback = cb;
    return 1;
  };
  globalThis.cancelAnimationFrame = () => { rafCallback = null; };

  globalThis.window = {
    AudioContext: class FakeAudioContext {
      constructor() { this.state = 'running'; }
      resume() { return Promise.resolve(); }
      close() { return Promise.resolve(); }
      createMediaStreamSource() { return { connect: () => {} }; }
      createAnalyser() {
        return {
          fftSize: 64,
          frequencyBinCount: 4,
          getByteFrequencyData: (arr) => { arr.fill(sampleLevel); }
        };
      }
    }
  };

  const engine = new SpeechEngine();
  engine.mediaStream = {
    getAudioTracks: () => [{ readyState: 'live', stop: () => {} }],
    getTracks: () => [{ readyState: 'live', stop: () => {} }]
  };
  engine.recognition = { start: () => {}, stop: () => {}, abort: () => {} };

  await engine.startCandidateRecording({ saveRecording: false });
  assert.equal(engine._hasDetectedVoice, true);

  // Drop to silence, advance silence timestamp > 1.6s, then resume voice
  sampleLevel = 0;
  rafCallback?.();
  engine._silenceStartAt = Date.now() - 2200;

  sampleLevel = 50;
  rafCallback?.();

  const result = await engine.stopCandidateRecording();
  assert.equal(result.pausesCount, 1);
});

test('SpeechEngine does not report artificial zero-volume when AudioContext stays suspended', async (t) => {
  const originalWindow = globalThis.window;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;

  t.after(() => {
    globalThis.window = originalWindow;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
  });

  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};

  globalThis.window = {
    AudioContext: class SuspendedAudioContext {
      constructor() { this.state = 'suspended'; }
      resume() { return Promise.resolve(); }
      close() { return Promise.resolve(); }
      createMediaStreamSource() { return { connect: () => {} }; }
      createAnalyser() {
        return {
          fftSize: 64,
          frequencyBinCount: 4,
          getByteFrequencyData: (arr) => { arr.fill(0); }
        };
      }
    }
  };

  const volumeUpdates = [];
  const engine = new SpeechEngine();
  engine.mediaStream = {
    getAudioTracks: () => [{ readyState: 'live', stop: () => {} }],
    getTracks: () => [{ readyState: 'live', stop: () => {} }]
  };
  engine.recognition = { start: () => {}, stop: () => {}, abort: () => {} };

  await engine.startCandidateRecording({
    saveRecording: false,
    onVolumeUpdate: (v) => volumeUpdates.push(v)
  });

  assert.equal(volumeUpdates.length, 0);
  assert.equal(engine._audioSilenceMonitoring, false);

  const result = await engine.stopCandidateRecording();
  assert.equal(result.pausesCount, 0);
});

test('activeInterview and demoInterview isolate typed overrides and capture aggregated audioPresenceScore before EVALUATING', () => {
  for (const file of ['src/modules/activeInterview.js', 'src/modules/demoInterview.js']) {
    const src = fs.readFileSync(path.resolve(file), 'utf8');
    assert.match(src, /const recordedAudioPresence = micVolumeCount > 0 \? Math\.round\(micVolumeSum \/ micVolumeCount\) : null;/);
    assert.match(src, /telemetry\.rawTranscript = typedText \|\| '';/);
    assert.match(src, /telemetry\.wordCount = effectiveText \? effectiveText\.split\(\/\\s\+\/\)\.filter\(Boolean\)\.length : 0;/);
    assert.match(src, /telemetry\.durationSec = 0;/);
    assert.match(src, /audioPresenceScore:\s*recordedAudioPresence/);
  }
});
