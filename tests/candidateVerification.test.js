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
  VerificationEventType,
  VerificationStatus,
  extractMouthRoiMetrics,
  computeMouthMotionScore,
  createCandidateVerificationController,
  renderCandidateVerificationSectionHtml,
  summarizeVerificationEventsLocal,
  saveVerificationRecovery,
  loadVerificationRecovery,
  clearVerificationRecovery
} = await import('../src/modules/candidateVerification.js');

const { FaceAnalysisEngine } = await import('../src/modules/faceAnalysisEngine.js');
const { createDemoSessionState } = await import('../src/modules/demoInterview.js');

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
    clear() { map.clear(); }
  };
}

function makeMockFetch({ mode = 'interview' } = {}) {
  const calls = [];
  let seq = 0;
  const store = new Map();

  const fetchFn = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method, body, headers: init.headers || {} });

    if (method === 'POST' && url.includes('/verification-events')) {
      const existing = [...store.values()].find((e) => e.client_event_key === body.clientEventKey);
      if (existing) {
        return { ok: true, status: 201, async json() { return { success: true, event: existing }; } };
      }
      seq += 1;
      const reviewStatus = body.eventType === 'POTENTIAL_SPEAKER_MISMATCH'
        ? 'pending_review'
        : (body.eventType === 'VERIFICATION_INCONCLUSIVE' ? 'inconclusive' : 'observed');
      const ev = {
        id: `srv_${seq}`,
        interview_id: body.interviewId || 'demo_test_1',
        session_type: mode,
        event_type: body.eventType,
        client_event_key: body.clientEventKey,
        event_timestamp: '2026-12-15T12:00:00Z',
        duration_sec: body.durationSec ?? null,
        confidence: body.confidence ?? null,
        signal_summary: body.signalSummary ?? null,
        review_status: reviewStatus,
        event_sequence: seq
      };
      store.set(ev.id, ev);
      return { ok: true, status: 201, async json() { return { success: true, event: ev }; } };
    }

    if (method === 'PUT' && url.includes('/complete')) {
      const m = url.match(/verification-events\/([^/]+)\/complete/);
      const id = m ? decodeURIComponent(m[1]) : null;
      const ev = store.get(id);
      if (ev) {
        ev.duration_sec = 4.2;
        if (body?.confidence != null) ev.confidence = body.confidence;
      }
      return { ok: Boolean(ev), status: ev ? 200 : 404, async json() { return { success: true, event: ev }; } };
    }

    return { ok: true, status: 200, async json() { return { success: true, events: [...store.values()] }; } };
  };

  return { fetchFn, calls, store };
}

function buildSyntheticFrame({
  width = 64,
  height = 48,
  baseLuma = 128,
  mouthStripeLuma = 90
} = {}) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      // Mouth ROI falls around y in [22..32], x in [20..44] for face box (0.25, 0.15, 0.5, 0.65)
      const inMouthBand = y >= 24 && y <= 30 && x >= 22 && x <= 42;
      const lum = inMouthBand ? ((y % 2 === 0) ? mouthStripeLuma : Math.min(255, mouthStripeLuma + 40)) : baseLuma;
      pixels[idx] = lum;
      pixels[idx + 1] = lum;
      pixels[idx + 2] = lum;
      pixels[idx + 3] = 255;
    }
  }
  return { pixels, width, height };
}

test('Mouth ROI extraction & motion scoring distinguish dark, static, and speaking frames', () => {
  const faceBox = { x: 0.25, y: 0.15, width: 0.5, height: 0.65 };

  // Too dark lighting -> illumOk = false (cautious Inconclusive trigger)
  const darkFrame = buildSyntheticFrame({ baseLuma: 10, mouthStripeLuma: 12 });
  const darkRoi = extractMouthRoiMetrics(darkFrame.pixels, 64, 48, faceBox);
  assert.equal(darkRoi.valid, true);
  assert.equal(darkRoi.illumOk, false);

  // Static lit mouth across two frames -> near-zero motion
  const staticA = extractMouthRoiMetrics(buildSyntheticFrame({ baseLuma: 135, mouthStripeLuma: 95 }).pixels, 64, 48, faceBox);
  const staticB = extractMouthRoiMetrics(buildSyntheticFrame({ baseLuma: 135, mouthStripeLuma: 95 }).pixels, 64, 48, faceBox);
  const staticMotion = computeMouthMotionScore(staticA, staticB, 0);
  assert.equal(staticMotion.valid, true);
  assert.equal(staticMotion.illumOk, true);
  assert.ok(staticMotion.mouthMotion < 0.03, `Expected near-zero motion, got ${staticMotion.mouthMotion}`);

  // Speaking mouth movement (large open/close contrast shift) -> high mouthMotion
  const openMouth = extractMouthRoiMetrics(buildSyntheticFrame({ baseLuma: 135, mouthStripeLuma: 195 }).pixels, 64, 48, faceBox);
  const speakMotion = computeMouthMotionScore(staticA, openMouth, 0);
  assert.equal(speakMotion.valid, true);
  assert.ok(speakMotion.mouthMotion >= 0.14, `Expected >= 0.14 speaking motion, got ${speakMotion.mouthMotion}`);
});

test('Controller integrates with FaceAnalysisEngine NO_FACE, ONE_FACE, MULTIPLE_FACES and recovery transitions', async () => {
  const storage = createMemoryStorage();
  const mock = makeMockFetch();
  let t = 1000;
  const ctrl = createCandidateVerificationController({
    interviewId: 'inv_face_1',
    userId: 'u_1',
    storage,
    fetchFn: mock.fetchFn,
    getHeaders: () => ({ 'Content-Type': 'application/json' }),
    nowFn: () => t,
    sustainedNoFaceMs: 3000,
    sustainedMultiFaceMs: 2000
  });
  ctrl.start();

  const engine = new FaceAnalysisEngine({ minConfidence: 0.65, minConsecutiveFrames: 1 });
  let currentDetections = [
    { boundingBox: { originX: 16, originY: 8, width: 32, height: 32 }, categories: [{ score: 0.92 }] }
  ];
  engine.hasMediaPipeSupport = true;
  engine.mediaPipeDetector = { detect: () => ({ detections: currentDetections }) };

  const frameData = buildSyntheticFrame();
  const mockCanvas = { width: 64, height: 48 };
  const mockCtx = { drawImage: () => {}, getImageData: () => ({ data: frameData.pixels }) };
  const mockVideo = { videoWidth: 64, videoHeight: 48, paused: false, ended: false, srcObject: { active: true } };

  // One clean face -> no anomaly emitted
  const oneFace = await engine.analyzeFrame(mockVideo, mockCanvas, mockCtx);
  assert.equal(oneFace.faceDetected, true);
  assert.equal(oneFace.faceCount, 1);
  ctrl.ingestFaceFrame(oneFace, frameData, t);
  assert.equal(ctrl.getEvents().length, 0);

  // Brief glance away (2000ms < 3000ms) -> no event
  t += 500;
  currentDetections = [];
  const noFace1 = await engine.analyzeFrame(mockVideo, mockCanvas, mockCtx);
  assert.equal(noFace1.state, 'NO_FACE');
  ctrl.ingestFaceFrame(noFace1, null, t);
  t += 1500;
  ctrl.ingestFaceFrame(noFace1, null, t);
  assert.equal(ctrl.getEvents().length, 0);

  // Sustained no face (>= 3000ms) -> emits FACE_NOT_DETECTED once (no duplicate spam)
  t += 2000;
  ctrl.ingestFaceFrame(noFace1, null, t);
  t += 1500;
  ctrl.ingestFaceFrame(noFace1, null, t);
  assert.equal(ctrl.getEvents().filter((e) => e.event_type === VerificationEventType.FACE_NOT_DETECTED).length, 1);

  // Candidate returns -> closes FACE_NOT_DETECTED event with duration_sec
  t += 1500;
  currentDetections = [
    { boundingBox: { originX: 16, originY: 8, width: 32, height: 32 }, categories: [{ score: 0.92 }] }
  ];
  const returnedFace = await engine.analyzeFrame(mockVideo, mockCanvas, mockCtx);
  ctrl.ingestFaceFrame(returnedFace, frameData, t);
  const closedNoFace = ctrl.getEvents().find((e) => e.event_type === VerificationEventType.FACE_NOT_DETECTED);
  assert.ok(closedNoFace.duration_sec >= 5);

  // Multiple faces sustained (>= 2000ms) -> emits MULTIPLE_FACES_DETECTED
  currentDetections = [
    { boundingBox: { originX: 4, originY: 8, width: 20, height: 20 }, categories: [{ score: 0.9 }] },
    { boundingBox: { originX: 38, originY: 8, width: 20, height: 20 }, categories: [{ score: 0.88 }] }
  ];
  const multiFace = await engine.analyzeFrame(mockVideo, mockCanvas, mockCtx);
  assert.equal(multiFace.state, 'MULTIPLE_FACES');
  t += 1000;
  ctrl.ingestFaceFrame(multiFace, null, t);
  t += 2200;
  ctrl.ingestFaceFrame(multiFace, null, t);
  assert.equal(ctrl.getEvents().filter((e) => e.event_type === VerificationEventType.MULTIPLE_FACES_DETECTED).length, 1);
  await ctrl.flushPendingOperations();
  assert.ok(mock.store.size >= 2);
  ctrl.stop(t + 500);
});

test('Speech activity ignores AI TTS & ambient noise, detects real voice, and handles prolonged silence vs manual typing', () => {
  const storage = createMemoryStorage();
  let t = 1000;
  const ctrl = createCandidateVerificationController({
    interviewId: 'inv_audio_1',
    userId: 'u_audio',
    storage,
    fetchFn: null,
    nowFn: () => t,
    thinkingGraceMs: 4000,
    prolongedSilenceMs: 6000
  });
  ctrl.start();

  // During INTERVIEWER_SPEAKING, loud audio (AI TTS) is ignored
  ctrl.setPhase('INTERVIEWER_SPEAKING', t);
  ctrl.ingestAudioSample({ level: 65, hasTranscriptUpdate: false, now: t + 1000 });
  assert.equal(ctrl.getEvents().length, 0);

  // Start answer phase with thinking grace + low ambient noise floor (level 8)
  t += 2000;
  ctrl.setPhase('CANDIDATE_ANSWER', t);
  ctrl.ingestAudioSample({ level: 8, now: t + 1000 });
  assert.equal(ctrl.getEvents().length, 0);

  // Manual typing suppresses PROLONGED_SILENCE even after grace + silence duration
  ctrl.setManualTypingActive(true, t + 1500);
  t += 13000;
  ctrl.ingestAudioSample({ level: 4, now: t });
  assert.equal(ctrl.getEvents().filter((e) => e.event_type === VerificationEventType.PROLONGED_SILENCE).length, 0);

  // Turn off manual typing -> prolonged silence fires after grace + prolongedSilenceMs
  ctrl.setManualTypingActive(false, t);
  t += 1000;
  ctrl.ingestAudioSample({ level: 4, now: t });
  t += 7000;
  ctrl.ingestAudioSample({ level: 4, now: t });
  assert.equal(ctrl.getEvents().filter((e) => e.event_type === VerificationEventType.PROLONGED_SILENCE).length, 1);

  // Real speech arrives -> closes silence & emits VOICE_ACTIVITY_DETECTED
  t += 1000;
  ctrl.ingestAudioSample({ level: 42, hasTranscriptUpdate: true, now: t });
  const silenceEv = ctrl.getEvents().find((e) => e.event_type === VerificationEventType.PROLONGED_SILENCE);
  assert.ok(typeof silenceEv.duration_sec === 'number' && silenceEv.duration_sec > 0);
  assert.equal(ctrl.getEvents().filter((e) => e.event_type === VerificationEventType.VOICE_ACTIVITY_DETECTED).length, 1);
  ctrl.stop(t + 100);
});

test('Audiovisual synchronization separates Consistent, Potential Mismatch, and Inconclusive safely', () => {
  const storage = createMemoryStorage();
  const faceBox = { x: 0.25, y: 0.15, width: 0.5, height: 0.65 };

  // Case A: Consistent speaking mouth movement + speech -> Consistent, zero mismatches
  let t = 1000;
  const cConsistent = createCandidateVerificationController({
    interviewId: 'inv_sync_ok',
    storage,
    fetchFn: null,
    nowFn: () => t,
    syncWindowMs: 4000,
    sustainedMismatchMs: 2500
  });
  cConsistent.start();
  cConsistent.setPhase('CANDIDATE_ANSWER', t);
  for (let i = 0; i < 4; i++) {
    t += 700;
    const frame = buildSyntheticFrame({ baseLuma: 135, mouthStripeLuma: i % 2 === 0 ? 80 : 195 });
    cConsistent.ingestFaceFrame({ state: 'ONE_FACE', faceDetected: true, faceCount: 1, detectionConfidence: 0.9, boundingBox: faceBox }, frame, t);
    cConsistent.ingestAudioSample({ level: 48, hasTranscriptUpdate: i > 1, now: t });
  }
  assert.equal(cConsistent.getSummary().associationStatus, VerificationStatus.CONSISTENT);
  assert.equal(cConsistent.getEvents().filter((e) => e.event_type === VerificationEventType.POTENTIAL_SPEAKER_MISMATCH).length, 0);

  // Case B: High-confidence completely static mouth + sustained speech -> POTENTIAL_SPEAKER_MISMATCH (pending_review)
  t = 1000;
  const cMismatch = createCandidateVerificationController({
    interviewId: 'inv_sync_mismatch',
    storage,
    fetchFn: null,
    nowFn: () => t,
    syncWindowMs: 5000,
    sustainedMismatchMs: 2000
  });
  cMismatch.start();
  cMismatch.setPhase('CANDIDATE_ANSWER', t);
  for (let i = 0; i < 8; i++) {
    t += 800;
    const staticFrame = buildSyntheticFrame({ baseLuma: 135, mouthStripeLuma: 95 });
    cMismatch.ingestFaceFrame({ state: 'ONE_FACE', faceDetected: true, faceCount: 1, detectionConfidence: 0.92, boundingBox: faceBox }, staticFrame, t);
    cMismatch.ingestAudioSample({ level: 55, hasTranscriptUpdate: true, now: t + 400 });
  }
  const mismatchEvents = cMismatch.getEvents().filter((e) => e.event_type === VerificationEventType.POTENTIAL_SPEAKER_MISMATCH);
  assert.equal(mismatchEvents.length, 1);
  assert.equal(mismatchEvents[0].review_status, 'pending_review');
  assert.equal(cMismatch.getSummary().associationStatus, VerificationStatus.POTENTIAL_MISMATCH);

  // Case C: Low lighting / insufficient frame quality during speech -> VERIFICATION_INCONCLUSIVE
  t = 1000;
  const cInconclusive = createCandidateVerificationController({
    interviewId: 'inv_sync_inc',
    storage,
    fetchFn: null,
    nowFn: () => t,
    syncWindowMs: 4000
  });
  cInconclusive.start();
  cInconclusive.setPhase('CANDIDATE_ANSWER', t);
  for (let i = 0; i < 4; i++) {
    t += 700;
    const darkFrame = buildSyntheticFrame({ baseLuma: 10, mouthStripeLuma: 12 });
    cInconclusive.ingestFaceFrame({ state: 'ONE_FACE', faceDetected: true, faceCount: 1, detectionConfidence: 0.9, boundingBox: faceBox }, darkFrame, t);
    cInconclusive.ingestAudioSample({ level: 45, hasTranscriptUpdate: true, now: t + 400 });
  }
  const incEvents = cInconclusive.getEvents().filter((e) => e.event_type === VerificationEventType.VERIFICATION_INCONCLUSIVE);
  assert.ok(incEvents.length >= 1);
  assert.equal(cInconclusive.getSummary().associationStatus, VerificationStatus.INCONCLUSIVE);
});

test('Consent opt-out, permission denied fallback, session isolation, and refresh recovery work cleanly', () => {
  const storage = createMemoryStorage();

  // Opt-out -> zero events recorded, Not Available summary
  const optedOut = createCandidateVerificationController({
    interviewId: 'inv_opt_out',
    userId: 'u_opt',
    consentGranted: false,
    storage,
    fetchFn: null
  });
  optedOut.start();
  optedOut.setPhase('CANDIDATE_ANSWER', 1000);
  optedOut.ingestFaceFrame({ state: 'NO_FACE', faceDetected: false }, null, 8000);
  assert.equal(optedOut.getEvents().length, 0);
  assert.equal(optedOut.getSummary().associationStatus, VerificationStatus.NOT_AVAILABLE);

  // Permission denial -> non-blocking graceful fallback with VERIFICATION_INCONCLUSIVE
  let t = 20000;
  const deniedCtrl = createCandidateVerificationController({
    interviewId: 'inv_perm_denied',
    userId: 'u_perm',
    consentGranted: true,
    storage,
    fetchFn: null,
    nowFn: () => t
  });
  deniedCtrl.start();
  deniedCtrl.markCameraUnavailable('Camera denied', t);
  assert.equal(deniedCtrl.getState().cameraAvailable, false);
  assert.equal(deniedCtrl.getSummary().inconclusiveCount, 1);

  // Recovery persistence round-trip & isolation between demo vs regular
  const sampleEvents = [{ event_type: VerificationEventType.VOICE_ACTIVITY_DETECTED, client_event_key: 'rk_1', confidence: 0.8, review_status: 'observed' }];
  saveVerificationRecovery('demo_abc', sampleEvents, storage);
  assert.equal(loadVerificationRecovery('demo_abc', storage).length, 1);
  assert.equal(loadVerificationRecovery('user_regular', storage).length, 0);

  const rehydratedDemo = createDemoSessionState({
    _recoveryState: {
      demoSessionId: 'demo_abc',
      interviewer: { id: 'vikram', name: 'Vikram' },
      verificationConsent: false,
      verificationEvents: sampleEvents
    }
  });
  assert.equal(rehydratedDemo.verificationConsent, false);
  assert.equal(rehydratedDemo.verificationEvents.length, 1);

  clearVerificationRecovery('demo_abc', storage);
  assert.equal(loadVerificationRecovery('demo_abc', storage).length, 0);
});

test('Verification report renders cleanly without accusatory claims and CSS supports Light & Dark mode while focusMonitor.js stays untouched', () => {
  const reportHtml = renderCandidateVerificationSectionHtml({
    verificationEvents: [
      {
        event_sequence: 1,
        event_type: VerificationEventType.POTENTIAL_SPEAKER_MISMATCH,
        event_timestamp: '2026-12-15T12:00:00Z',
        duration_sec: 4.5,
        confidence: 0.82,
        review_status: 'pending_review',
        signal_summary: 'Sustained voice activity observed with minimal visible lip movement; flagged for human review.'
      }
    ],
    verificationSummary: summarizeVerificationEventsLocal([
      {
        event_type: VerificationEventType.POTENTIAL_SPEAKER_MISMATCH,
        duration_sec: 4.5,
        confidence: 0.82
      }
    ])
  });

  assert.match(reportHtml, /Candidate Presence &amp; Speaker Verification/);
  assert.match(reportHtml, /Potential Face–Voice Mismatch/);
  assert.match(reportHtml, /Pending Review/);
  assert.match(reportHtml, /never automatic proof of misconduct—and do not alter interview scores/);
  assert.doesNotMatch(reportHtml, /\bCheating Confirmed\b/i);

  const skippedHtml = renderCandidateVerificationSectionHtml({
    verificationEvents: [],
    verificationSummary: summarizeVerificationEventsLocal([], { consentGranted: false })
  });
  assert.match(skippedHtml, /Not Available/);
  assert.match(skippedHtml, /Interview evaluation remained uninterrupted/);

  const root = path.resolve(import.meta.dirname, '..');
  const css = fs.readFileSync(path.join(root, 'src/styles/main.css'), 'utf8');
  assert.match(css, /\.iq-ver-consent-card/);
  assert.match(css, /\[data-theme="light"\] \.iq-ver-report-card/);
  assert.match(css, /\.iq-ver-metrics-grid/);

  // Guarantee separation: focusMonitor.js must remain untouched and unaware of candidateVerification
  const focusCode = fs.readFileSync(path.join(root, 'src/modules/focusMonitor.js'), 'utf8');
  assert.doesNotMatch(focusCode, /candidateVerification|POTENTIAL_SPEAKER_MISMATCH|verification_events/);
});
