import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SpeechEngine,
  selectSupportedAudioMimeType,
  getAudioFileExtension
} from '../src/modules/speechEngine.js';
import {
  renderFaceBoundingBoxes,
  cleanupFaceBoundingBoxes
} from '../src/modules/faceAnalysisEngine.js';

test('selectSupportedAudioMimeType picks Safari audio/mp4 when webm is unsupported', () => {
  const FakeMR = {
    isTypeSupported: (mime) => mime === 'audio/mp4'
  };
  assert.equal(selectSupportedAudioMimeType(FakeMR), 'audio/mp4');
  assert.equal(getAudioFileExtension('audio/mp4'), 'mp4');
  assert.equal(getAudioFileExtension('audio/mp4;codecs=mp4a.40.2'), 'mp4');
  assert.equal(getAudioFileExtension('audio/webm;codecs=opus'), 'webm');
});

test('selectSupportedAudioMimeType returns empty string when MediaRecorder.isTypeSupported is absent', () => {
  assert.equal(selectSupportedAudioMimeType({}), '');
  assert.equal(selectSupportedAudioMimeType(null), '');
});

test('reuses pre-warmed microphone stream, initializes MediaRecorder & AudioContext, and awaits async onstop', async (t) => {
  const originalMediaRecorder = globalThis.MediaRecorder;
  const originalAudioContext = globalThis.AudioContext;
  const originalWindow = globalThis.window;
  const originalURL = globalThis.URL;
  const originalNavigator = globalThis.navigator;

  t.after(() => {
    globalThis.MediaRecorder = originalMediaRecorder;
    globalThis.AudioContext = originalAudioContext;
    globalThis.window = originalWindow;
    globalThis.URL = originalURL;
    if (originalNavigator !== undefined) {
      Object.defineProperty(globalThis, 'navigator', {
        value: originalNavigator,
        configurable: true
      });
    }
  });

  const stopTrack = () => { stopTrack.calls += 1; };
  stopTrack.calls = 0;

  const fakeStream = {
    getAudioTracks: () => [{ readyState: 'live', stop: stopTrack }],
    getTracks: () => [{ readyState: 'live', stop: stopTrack }]
  };

  let getUserMediaCalls = 0;
  Object.defineProperty(globalThis, 'navigator', {
    value: {
      mediaDevices: {
        getUserMedia: async () => {
          getUserMediaCalls += 1;
          return fakeStream;
        }
      }
    },
    configurable: true
  });

  const createdRecorders = [];
  class FakeMediaRecorder {
    static isTypeSupported(mime) {
      return mime === 'audio/mp4';
    }
    constructor(stream, opts = {}) {
      this.stream = stream;
      this.mimeType = opts.mimeType || 'audio/mp4';
      this.state = 'inactive';
      this.ondataavailable = null;
      this.onstop = null;
      this.onerror = null;
      createdRecorders.push(this);
    }
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      setTimeout(() => {
        this.ondataavailable?.({ data: { size: 128 } });
        this.onstop?.();
      }, 15);
    }
  }
  globalThis.MediaRecorder = FakeMediaRecorder;

  let audioCloseCalls = 0;
  const createdAudioCtxs = [];
  globalThis.AudioContext = class FakeAudioContext {
    constructor() {
      this.state = 'running';
      createdAudioCtxs.push(this);
    }
    resume() { return Promise.resolve(); }
    close() {
      audioCloseCalls += 1;
      return Promise.resolve();
    }
    createMediaStreamSource() { return { connect: () => {} }; }
    createAnalyser() {
      return {
        fftSize: 64,
        frequencyBinCount: 4,
        getByteFrequencyData: () => {}
      };
    }
  };
  globalThis.window = globalThis;

  const revokedUrls = [];
  globalThis.URL = {
    createObjectURL: () => 'blob:mock-audio-1',
    revokeObjectURL: (url) => { revokedUrls.push(url); }
  };

  const engine = new SpeechEngine();
  engine.recognition = {
    start: () => {},
    stop: () => {},
    abort: () => {}
  };

  const prewarmed = await engine.ensureMicrophoneStream();
  assert.equal(prewarmed, fakeStream);
  assert.equal(getUserMediaCalls, 1);

  await engine.startCandidateRecording({ saveRecording: true });

  // Pre-warmed stream reused without calling getUserMedia a second time
  assert.equal(getUserMediaCalls, 1);
  assert.equal(createdRecorders.length, 1);
  assert.equal(createdRecorders[0].mimeType, 'audio/mp4');
  assert.equal(createdAudioCtxs.length, 1);

  const result = await engine.stopCandidateRecording();
  assert.equal(result.audioUrl, 'blob:mock-audio-1');
  assert.equal(result.audioMimeType, 'audio/mp4');
  assert.ok(audioCloseCalls >= 1);

  engine.revokeAllObjectUrls();
  assert.deepEqual(revokedUrls, ['blob:mock-audio-1']);
});

test('respects saveRecording: false by skipping MediaRecorder initialization', async (t) => {
  const originalMediaRecorder = globalThis.MediaRecorder;
  t.after(() => {
    globalThis.MediaRecorder = originalMediaRecorder;
  });

  const fakeStream = {
    getAudioTracks: () => [{ readyState: 'live', stop: () => {} }],
    getTracks: () => [{ readyState: 'live', stop: () => {} }]
  };

  const createdRecorders = [];
  globalThis.MediaRecorder = class FakeMediaRecorder {
    static isTypeSupported() { return true; }
    constructor() { createdRecorders.push(this); }
    start() {}
    stop() {}
  };

  const engine = new SpeechEngine();
  engine.mediaStream = fakeStream;
  engine.recognition = { start: () => {}, stop: () => {}, abort: () => {} };

  await engine.startCandidateRecording({ saveRecording: false });
  assert.equal(createdRecorders.length, 0);
  engine.reset();
});

test('disconnects ResizeObserver and clears bounding layer on cleanupFaceBoundingBoxes', (t) => {
  const originalResizeObserver = globalThis.ResizeObserver;
  t.after(() => {
    globalThis.ResizeObserver = originalResizeObserver;
  });

  let disconnectCalls = 0;
  const observed = [];
  globalThis.ResizeObserver = class FakeResizeObserver {
    observe(el) { observed.push(el); }
    disconnect() { disconnectCalls += 1; }
  };

  const children = [];
  let layerRemoveCalls = 0;
  const fakeLayer = {
    className: 'face-detection-bounding-layer',
    style: { cssText: '' },
    innerHTML: '',
    remove: () => {
      layerRemoveCalls += 1;
      const idx = children.indexOf(fakeLayer);
      if (idx >= 0) children.splice(idx, 1);
    }
  };

  const fakeVideoBox = {
    clientWidth: 320,
    clientHeight: 240,
    ownerDocument: {
      createElement: () => fakeLayer
    },
    querySelector: (sel) => {
      if (sel === '.face-detection-bounding-layer') return children[0] || null;
      return null;
    },
    appendChild: (el) => children.push(el)
  };

  renderFaceBoundingBoxes(fakeVideoBox, {
    faceDetected: true,
    state: 'FACE_DETECTED',
    boundingBox: { x: 0.2, y: 0.2, width: 0.4, height: 0.4 }
  });

  assert.deepEqual(observed, [fakeVideoBox]);
  assert.ok(fakeVideoBox._resizeObserver);

  cleanupFaceBoundingBoxes(fakeVideoBox);
  assert.equal(disconnectCalls, 1);
  assert.equal(fakeVideoBox._resizeObserver, null);
  assert.equal(fakeVideoBox._hasResizeListener, false);
  assert.equal(layerRemoveCalls, 1);
});

test('revokes unsubmitted recordedAudioUrl on new recording without prematurely revoking submitted URLs', async (t) => {
  const originalURL = globalThis.URL;
  const originalMediaRecorder = globalThis.MediaRecorder;

  t.after(() => {
    globalThis.URL = originalURL;
    globalThis.MediaRecorder = originalMediaRecorder;
  });

  const revokedUrls = [];
  globalThis.URL = {
    createObjectURL: () => 'blob:mock-audio-next',
    revokeObjectURL: (url) => { revokedUrls.push(url); }
  };
  globalThis.MediaRecorder = undefined;

  const engine = new SpeechEngine();
  engine.recognition = { start: () => {}, stop: () => {}, abort: () => {} };

  // Case 1: unsubmitted URL still held on engine -> revoked when starting fresh question
  engine.recordedAudioUrl = 'blob:unsubmitted-audio';
  await engine.startCandidateRecording({ preserveTranscript: false, saveRecording: false });
  assert.deepEqual(revokedUrls, ['blob:unsubmitted-audio']);
  assert.equal(engine.recordedAudioUrl, null);

  // Case 2: submitted URL returned by _finishRecording -> ownership transferred, not revoked on next start
  engine.recordedAudioUrl = 'blob:submitted-audio';
  const result = await engine.stopCandidateRecording();
  assert.equal(result.audioUrl, 'blob:submitted-audio');
  await engine.startCandidateRecording({ preserveTranscript: false, saveRecording: false });
  assert.deepEqual(revokedUrls, ['blob:unsubmitted-audio']);
  engine.reset();
});
