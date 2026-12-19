import { SpeechEngine } from './speechEngine.js';
import { escapeHtml } from './dashboardAnalytics.js';
import { SUPPORTED_SPEECH_LANGS } from './speechTranscriptNormalizer.js';
import { evaluateAnswer, evaluateAnswerAsync } from './scoringEngine.js';
import { FaceAnalysisEngine, renderFaceAlertOverlay, cleanupFaceBoundingBoxes } from './faceAnalysisEngine.js';
import {
  renderTelemetryMetricsHTML,
  renderSpeechLangOptionsHTML,
  setSpeechWarningState,
  setTranscriptBoxState,
  isMediaStreamLive,
  describeCameraError,
  acquireWebcamStream,
  attachVideoStreamToElement,
  stopAndClearMediaStream
} from './liveInterviewUI.js';
import { INTERVIEWERS } from '../data/questionBank.js';
import {
  createFocusMonitor,
  requestInterviewFullscreen,
  exitInterviewFullscreen,
  createDemoSessionBackend,
  completeDemoSessionBackend,
  fetchDemoFocusEvents,
  clearPendingFocusQueue,
  saveActiveDemoState,
  clearActiveDemoState,
  renderFocusMonitoringSectionHtml,
  summarizeFocusEventsLocal
} from './focusMonitor.js';

// 3 fixed demo questions with comprehensive ideal answers and concept keywords
const DEMO_QUESTIONS = [
  {
    id: 'demo_q1',
    question: 'Tell me about yourself.',
    followUp: null,
    idealKeywords: ['experience', 'background', 'skills', 'education', 'career', 'passionate', 'goal', 'worked', 'project', 'team', 'technologies', 'software', 'developer'],
    idealAnswer: 'I have a strong background in computer science, software engineering, and application development. In my previous work and projects, I have designed and implemented full-stack applications, worked with databases, and developed APIs. I am passionate about solving complex engineering challenges, collaborating effectively within agile teams, and continuously learning new technologies to build scalable, high-impact products.',
    category: 'Behavioral'
  },
  {
    id: 'demo_q2',
    question: 'Tell me about your skills and what makes you stand out.',
    followUp: null,
    idealKeywords: ['problem solving', 'communication', 'leadership', 'technical', 'teamwork', 'analytical', 'adaptable', 'creative', 'organized', 'detail', 'architecture', 'clean code', 'troubleshooting'],
    idealAnswer: 'My core technical strengths include software engineering, architecture, clean code design, and problem-solving across modern frontend and backend stacks. What makes me stand out is my strong analytical capability, fast learning curve with new frameworks, proactive ownership of project deliverables, and ability to troubleshoot critical bottlenecks under tight deadlines.',
    category: 'Behavioral'
  },
  {
    id: 'demo_q3',
    question: 'Why should we hire you?',
    followUp: null,
    idealKeywords: ['value', 'contribute', 'experience', 'results', 'passion', 'dedicated', 'growth', 'impact', 'fit', 'motivated', 'ownership', 'deliver', 'work ethic', 'goals'],
    idealAnswer: 'You should hire me because I combine solid technical engineering execution with a proactive, collaborative work ethic. I have proven experience taking software projects from requirements to deployment, delivering clean maintainable solutions on time, and collaborating seamlessly with cross-functional teams to achieve measurable business impact.',
    category: 'Behavioral'
  }
];

// Safe default interviewer profile if the configured collection is empty or invalid
const FALLBACK_DEMO_INTERVIEWER = {
  id: 'vikram',
  name: 'Vikram Malhotra (AI Bot)',
  title: 'Executive Hiring Director',
  gender: 'male',
  company: 'InterviewIQ',
  avatarImage: '/interviewers/vikram_malhotra.jpg'
};

function buildDemoInterviewerProfile(rawProfile) {
  const source = (rawProfile && typeof rawProfile === 'object') ? rawProfile : FALLBACK_DEMO_INTERVIEWER;
  const name = typeof source.name === 'string' && source.name.trim()
    ? source.name.trim()
    : FALLBACK_DEMO_INTERVIEWER.name;
  const avatarImage = typeof source.avatarImage === 'string' && source.avatarImage.trim()
    ? source.avatarImage.trim()
    : FALLBACK_DEMO_INTERVIEWER.avatarImage;
  const greetings = Array.isArray(source.greetings) && source.greetings.length > 0
    ? [...source.greetings]
    : [
        `Hello! I am ${name}, your interview evaluator today. Let's start with our first question.`,
        "Thank you for that response. Let's proceed to question number two.",
        'Excellent. Here is your third and final question.'
      ];

  return {
    id: source.id || FALLBACK_DEMO_INTERVIEWER.id,
    name,
    title: source.title || FALLBACK_DEMO_INTERVIEWER.title,
    gender: source.gender === 'female' ? 'female' : 'male',
    company: source.company || 'InterviewIQ',
    avatarImage,
    greetings
  };
}

/**
 * Randomly selects one interviewer profile from the configured collection,
 * falling back safely when the collection is empty, single-item, or invalid.
 */
export function selectRandomDemoInterviewer(interviewers = INTERVIEWERS, randomFn = Math.random) {
  const valid = Array.isArray(interviewers)
    ? interviewers.filter(
        (entry) => entry
          && typeof entry === 'object'
          && typeof entry.name === 'string'
          && entry.name.trim().length > 0
          && typeof entry.avatarImage === 'string'
          && entry.avatarImage.trim().length > 0
      )
    : [];

  if (valid.length === 0) {
    return buildDemoInterviewerProfile(FALLBACK_DEMO_INTERVIEWER);
  }
  if (valid.length === 1) {
    return buildDemoInterviewerProfile(valid[0]);
  }

  const rawRandom = typeof randomFn === 'function' ? Number(randomFn()) : Math.random();
  const normalized = Number.isFinite(rawRandom)
    ? Math.min(0.999999999999, Math.max(0, rawRandom))
    : 0;
  const index = Math.floor(normalized * valid.length);
  return buildDemoInterviewerProfile(valid[index]);
}

/**
 * Initializes a new demo session with a randomly chosen interviewer,
 * or preserves the existing interviewer when resuming a session.
 */
export function createDemoSessionState(options = {}) {
  const {
    existingSession = null,
    _recoveryState = null,
    forceNew = false,
    interviewers = INTERVIEWERS,
    randomFn = Math.random
  } = options || {};

  const sourceSession = existingSession || _recoveryState;

  if (sourceSession && !forceNew && sourceSession.interviewer) {
    return {
      demoSessionId: sourceSession.demoSessionId || `demo_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      demoToken: sourceSession.demoToken || null,
      interviewer: buildDemoInterviewerProfile(sourceSession.interviewer),
      phase: sourceSession.phase || 'intro',
      currentQIndex: Number.isInteger(sourceSession.currentQIndex) ? sourceSession.currentQIndex : 0,
      interviewState: sourceSession.interviewState || 'INTERVIEWER_SPEAKING',
      liveTranscript: sourceSession.liveTranscript || '',
      liveRawTranscript: sourceSession.liveRawTranscript || '',
      manualAnswerBuffer: sourceSession.manualAnswerBuffer || '',
      roundAnswers: Array.isArray(sourceSession.roundAnswers) ? [...sourceSession.roundAnswers] : [],
      answerMode: sourceSession.answerMode || 'auto',
      remainingSeconds: Number.isFinite(sourceSession.remainingSeconds) ? sourceSession.remainingSeconds : 5 * 60,
      focusWarningCount: Number(sourceSession.focusWarningCount) || 0,
      focusEvents: Array.isArray(sourceSession.focusEvents) ? [...sourceSession.focusEvents] : [],
      pendingWarningEvent: sourceSession.pendingWarningEvent || null
    };
  }

  return {
    demoSessionId: `demo_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    demoToken: null,
    interviewer: selectRandomDemoInterviewer(interviewers, randomFn),
    phase: 'intro',
    currentQIndex: 0,
    interviewState: 'INTERVIEWER_SPEAKING',
    liveTranscript: '',
    liveRawTranscript: '',
    manualAnswerBuffer: '',
    roundAnswers: [],
    answerMode: 'auto',
    remainingSeconds: 5 * 60,
    focusWarningCount: 0,
    focusEvents: [],
    pendingWarningEvent: null
  };
}

/**
 * Human Avatar Controller
 * Manages speech synthesis, reactive equalizer sound waves, and visual status indicators
 * without any artificial mouth overlays or lip distortions.
 */
class HumanAvatarController {
  constructor(containerEl, speechEngine, interviewerId = 'vikram') {
    this.container = containerEl;
    this.speechEngine = speechEngine;
    this.interviewerId = interviewerId || 'vikram';
    this.isSpeaking = false;
    this.currentText = '';
    this.animFrameId = null;
  }

  // Speak text with reactive audio wave visualization
  speakText(text, onComplete) {
    this.currentText = text;
    this.isSpeaking = true;
    this.updateStatusBadge('speaking');
    this.startSoundWaveLoop();

    this.speechEngine.speak(
      text,
      this.interviewerId,
      // onEnd
      () => {
        this.stopSpeech();
        if (onComplete) onComplete();
      },
      // onBoundary
      null,
      // onStart
      () => {
        this.isSpeaking = true;
        this.updateStatusBadge('speaking');
      }
    );
  }

  // Sound wave visualization loop while speaking
  startSoundWaveLoop() {
    if (this.animFrameId) cancelAnimationFrame(this.animFrameId);
    const tick = () => {
      if (!this.container) return;
      this.renderSoundWaves();
      if (this.isSpeaking) {
        this.animFrameId = requestAnimationFrame(tick);
      }
    };
    this.animFrameId = requestAnimationFrame(tick);
  }

  renderSoundWaves() {
    const bars = this.container.querySelectorAll('.avatar-wave-bar');
    if (!bars || bars.length === 0) return;

    bars.forEach((bar, idx) => {
      if (this.isSpeaking) {
        const baseH = (idx % 2 === 0 ? 18 : 26);
        const wave = Math.sin(Date.now() * 0.012 + idx * 0.8) * 0.5 + 0.5;
        const h = Math.max(4, Math.round(baseH * wave + 4));
        bar.style.height = `${h}px`;
        bar.classList.add('is-speaking');
      } else {
        bar.style.height = '4px';
        bar.classList.remove('is-speaking');
      }
    });
  }

  updateStatusBadge(status) {
    const badge = this.container.querySelector('.avatar-live-status-badge');
    const ring = this.container.querySelector('.avatar-glow-ring');
    const wrapper = this.container.querySelector('.avatar-frame-wrapper');
    if (!badge) return;

    if (status === 'speaking') {
      badge.className = 'badge badge-cyan avatar-live-status-badge';
      badge.innerHTML = `<span style="width: 6px; height: 6px; border-radius: 50%; background: currentColor; animation: demo-dot-blink 0.8s infinite; display: inline-block; margin-right: 4px;"></span> Speaking Now`;
      if (ring) {
        ring.classList.add('is-speaking');
        ring.style.boxShadow = '';
        ring.style.borderColor = '';
      }
      if (wrapper) {
        wrapper.classList.add('avatar-frame-speaking');
      }
    } else {
      badge.className = 'badge badge-purple avatar-live-status-badge';
      badge.innerHTML = `👂 Listening Attentively`;
      if (ring) {
        ring.classList.remove('is-speaking');
        ring.style.boxShadow = '';
        ring.style.borderColor = '';
      }
      if (wrapper) {
        wrapper.classList.remove('avatar-frame-speaking');
      }
    }
  }

  stopSpeech() {
    this.isSpeaking = false;
    if (this.animFrameId) cancelAnimationFrame(this.animFrameId);
    this.renderSoundWaves();
    this.updateStatusBadge('listening');
  }

  destroy() {
    if (this.animFrameId) cancelAnimationFrame(this.animFrameId);
    this.speechEngine.stopSpeaking();
  }
}

/**
 * Main Demo Interview Module
 */
export function renderDemoInterview(container, onSignUp, onGoHome, options = {}) {
  const sessionState = createDemoSessionState(options);
  const sessionInterviewer = sessionState.interviewer;
  let demoSessionId = sessionState.demoSessionId;
  let demoToken = sessionState.demoToken;
  let phase = sessionState.phase; // 'intro' | 'interview' | 'report'
  let currentQIndex = sessionState.currentQIndex;
  let interviewState = sessionState.interviewState;
  let liveTranscript = sessionState.liveTranscript;
  let liveRawTranscript = sessionState.liveRawTranscript || '';
  let manualAnswerBuffer = sessionState.manualAnswerBuffer;
  let speechPaused = Boolean(liveTranscript);
  let speechWasInterruptedByFocus = false;
  let speechWarning = '';
  let needsGestureResume = Boolean(options?._recoveryState && phase === 'interview');
  let isFinishing = false;
  let cleanedUp = false;
  let isFocusBlocked = false;
  let roundAnswers = sessionState.roundAnswers;
  let answerMode = sessionState.answerMode; // 'auto' (direct auto-listen) | 'manual' (click to speak)
  let demoFocusEventsSnapshot = Array.isArray(sessionState.focusEvents) ? [...sessionState.focusEvents] : [];
  let fetchedDemoFocusData = null;
  const onPhaseChange = typeof options?.onPhaseChange === 'function' ? options.onPhaseChange : null;
  const speechEngine = new SpeechEngine();
  let timerInterval = null;
  let introSpeechTimer = null;
  let remainingSeconds = sessionState.remainingSeconds;
  let videoStream = null;
  let webcamInitPromise = null;
  let cameraUnavailable = false;
  let avatarController = null;
  const demoFaceEngine = new FaceAnalysisEngine({ minConfidence: 0.65, minConsecutiveFrames: 2 });
  let videoAnalysisData = {
    illuminationScore: 88,
    framingScore: 92,
    stabilityScore: 90,
    audioPresenceScore: null,
    cameraActive: false,
    faceDetected: false,
    dominantState: 'Initializing...',
    composureScore: 0,
    eyeContactScore: 0,
    facePresencePct: 0
  };

  let demoCanvas = null;
  let latestMicVolume = null;
  let micVolumeSum = 0;
  let micVolumeCount = 0;
  let demoCanvasCtx = null;
  let demoLastLuma = null;
  let demoTelemetryInterval = null;

  function persistDemoRecoverySnapshot() {
    if (phase !== 'interview' || isFinishing) return;
    const focusSnap = focusMonitor ? focusMonitor.getState() : { warningCount: 0, focusEvents: [], pendingWarningEvent: null };
    saveActiveDemoState({
      demoSessionId,
      demoToken,
      interviewer: sessionInterviewer,
      currentQIndex,
      roundAnswers,
      answerMode,
      remainingSeconds,
      liveTranscript,
      liveRawTranscript,
      manualAnswerBuffer,
      focusWarningCount: focusSnap.warningCount,
      focusEvents: focusSnap.focusEvents,
      pendingWarningEvent: focusSnap.pendingWarningEvent
    });
  }

  function refreshDemoFocusStatusPill(count = 0) {
    const pill = container.querySelector('#demo-focus-status-pill');
    if (!pill) return;
    if (count > 0) {
      pill.className = 'badge badge-amber';
      pill.textContent = `⚠ Focus Events: ${count}`;
    } else {
      pill.className = 'badge badge-emerald';
      pill.textContent = '🔒 Focus Mode Active';
    }
  }

  const focusMonitor = createFocusMonitor({
    interviewId: demoSessionId,
    attemptNumber: 1,
    userId: 'demo_guest',
    sessionMode: 'demo',
    demoToken,
    initialCount: sessionState.focusWarningCount || 0,
    initialEvents: demoFocusEventsSnapshot,
    initialPendingEvent: sessionState.pendingWarningEvent || null,
    fetchFn: options?.fetchFn || globalThis?.fetch,
    hostContainer: document.body,
    onFocusLost: () => {
      isFocusBlocked = true;
      if (timerInterval) {
        clearInterval(timerInterval);
        timerInterval = null;
      }
      if (interviewState === 'RECORDING' && speechEngine.isListening) {
        speechWasInterruptedByFocus = true;
        speechPaused = true;
        speechEngine.pauseCandidateRecording().catch(() => {});
        interviewState = 'WAITING_FOR_ANSWER';
        updateUIState();
      }
      persistDemoRecoverySnapshot();
    },
    onFocusRestored: async () => {
      isFocusBlocked = false;
      if (!isFinishing && !cleanedUp && phase === 'interview' && !timerInterval && remainingSeconds > 0) {
        startTimer();
      }
      const snap = focusMonitor.getState();
      demoFocusEventsSnapshot = snap.focusEvents;
      refreshDemoFocusStatusPill(snap.warningCount);
      persistDemoRecoverySnapshot();
      if (speechWasInterruptedByFocus && answerMode === 'auto' && !speechEngine.isListening) {
        speechWasInterruptedByFocus = false;
        let canAutoResume = speechEngine.hasLiveAudioStream();
        try {
          if (!canAutoResume && typeof navigator !== 'undefined' && navigator.permissions?.query) {
            const perm = await navigator.permissions.query({ name: 'microphone' });
            if (perm?.state === 'granted') {
              canAutoResume = true;
            }
          }
        } catch {
          // Safari may throw on permissions.query({ name: 'microphone' }); rely on hasLiveAudioStream()
        }
        if (canAutoResume) {
          focusMonitor.suppressTemporarily(1200);
          void startRecording();
        }
      } else {
        speechWasInterruptedByFocus = false;
      }
    },
    onWarningCountChange: (newCount, allEvents) => {
      demoFocusEventsSnapshot = allEvents;
      refreshDemoFocusStatusPill(newCount);
      persistDemoRecoverySnapshot();
    },
    onSessionInvalid: ({ interviewId: invalidId } = {}) => {
      const targetId = invalidId || demoSessionId;
      clearPendingFocusQueue({ userId: 'demo_guest', sessionMode: 'demo', interviewId: targetId });
      if (!invalidId || invalidId === demoSessionId) {
        demoSessionId = null;
        demoToken = null;
        sessionState.demoSessionId = null;
        sessionState.demoToken = null;
        focusMonitor.setSessionCredentials({ nextInterviewId: null, nextDemoToken: null });
        persistDemoRecoverySnapshot();
      }
    }
  });

  // Inject CSS styles once
  if (!document.getElementById('demo-human-avatar-styles')) {
    const styleEl = document.createElement('style');
    styleEl.id = 'demo-human-avatar-styles';
    styleEl.textContent = `
      @keyframes demo-dot-blink {
        0%, 100% { opacity: 1; }
        50% { opacity: 0.25; }
      }
      @keyframes demo-glow-pulse {
        0%, 100% { box-shadow: 0 0 20px rgba(14,165,233,0.35), 0 0 45px rgba(99,102,241,0.2); }
        50% { box-shadow: 0 0 35px rgba(14,165,233,0.6), 0 0 70px rgba(99,102,241,0.4); }
      }
      @keyframes demo-fade-in-up {
        from { opacity: 0; transform: translateY(16px); }
        to { opacity: 1; transform: translateY(0); }
      }
      .demo-fade-in-up {
        animation: demo-fade-in-up 0.45s ease forwards;
      }
      .avatar-frame-wrapper {
        position: relative;
        width: 190px;
        height: 190px;
        margin: 0 auto;
        border-radius: 50%;
        padding: 4px;
        background: linear-gradient(135deg, rgba(14,165,233,0.4) 0%, rgba(99,102,241,0.2) 100%);
        transition: all 0.3s ease;
      }
      .avatar-frame-wrapper.avatar-frame-lg {
        width: 135px;
        height: 135px;
        padding: 3.5px;
      }
      .avatar-frame-speaking {
        animation: demo-glow-pulse 2s infinite ease-in-out;
      }
      .avatar-glow-ring {
        position: relative;
        width: 100%;
        height: 100%;
        border-radius: 50%;
        overflow: hidden;
        border: 2.5px solid rgba(255,255,255,0.15);
        box-shadow: 0 0 20px rgba(14,165,233,0.25);
        transition: all 0.35s ease;
        background: #080d1a;
      }
      .avatar-photo-base {
        width: 100%;
        height: 100%;
        object-fit: cover;
        object-position: center center;
        display: block;
        transform: scale(1.02);
      }
      .demo-video-overlay-grid {
        position: absolute;
        inset: 0;
        background:
          linear-gradient(rgba(14,165,233,0.08) 1px, transparent 1px),
          linear-gradient(90deg, rgba(14,165,233,0.08) 1px, transparent 1px);
        background-size: 32px 32px;
        pointer-events: none;
        opacity: 0.45;
      }
    `;
    document.head.appendChild(styleEl);
  }

  // ──── WEBCAM PROCTORING ────
  function showCameraFallback(err) {
    const videoEl = container.querySelector('#demo-webcam-video');
    if (videoEl) videoEl.style.display = 'none';
    const fallback = container.querySelector('#demo-webcam-fallback');
    if (fallback) {
      fallback.style.display = 'flex';
      const { title, detail } = describeCameraError(err, typeof navigator !== 'undefined' ? navigator : undefined);
      const titleEl = fallback.querySelector('#demo-webcam-fallback-title');
      const detailEl = fallback.querySelector('#demo-webcam-fallback-detail');
      if (titleEl) titleEl.textContent = title;
      if (detailEl) detailEl.textContent = detail;
    }
    const videoBoxEl = container.querySelector('#demo-webcam-box');
    const noCam = demoFaceEngine.handleNoVideoFrame();
    renderFaceAlertOverlay(videoBoxEl, noCam);
    updateVideoMetrics(noCam);
  }

  async function initWebcam({ retry = false } = {}) {
    const videoEl = container.querySelector('#demo-webcam-video');
    const fallbackEl = container.querySelector('#demo-webcam-fallback');

    if (isMediaStreamLive(videoStream)) {
      cameraUnavailable = false;
      attachVideoStreamToElement(videoEl, videoStream, fallbackEl, () => {
        void runDemoFrameAnalysis();
      });
      startVideoAnalysis();
      return videoStream;
    }

    if (videoStream) {
      stopAndClearMediaStream(videoStream, videoEl);
      videoStream = null;
    }

    if (webcamInitPromise && !retry) {
      return webcamInitPromise;
    }

    webcamInitPromise = (async () => {
      try {
        if (isFinishing || cleanedUp || phase !== 'interview') return null;
        focusMonitor.suppressTemporarily(8000);
        const stream = await acquireWebcamStream();
        focusMonitor.suppressTemporarily(1200);

        if (isFinishing || cleanedUp || phase !== 'interview') {
          stopAndClearMediaStream(stream);
          return null;
        }

        videoStream = stream;
        cameraUnavailable = false;
        const currentVideoEl = container.querySelector('#demo-webcam-video');
        const currentFallbackEl = container.querySelector('#demo-webcam-fallback');
        attachVideoStreamToElement(currentVideoEl, videoStream, currentFallbackEl, () => {
          void runDemoFrameAnalysis();
        });
        startVideoAnalysis();
        return videoStream;
      } catch (e) {
        console.warn('Webcam permission not granted:', e);
        cameraUnavailable = true;
        showCameraFallback(e);
        return null;
      } finally {
        webcamInitPromise = null;
      }
    })();

    return webcamInitPromise;
  }

  function stopWebcam() {
    if (demoTelemetryInterval) {
      clearInterval(demoTelemetryInterval);
      demoTelemetryInterval = null;
    }
    const videoEl = container.querySelector('#demo-webcam-video');
    cleanupFaceBoundingBoxes(container.querySelector('#demo-webcam-box'));
    stopAndClearMediaStream(videoStream, videoEl);
    videoStream = null;
    webcamInitPromise = null;
  }

  async function runDemoFrameAnalysis() {
    if (phase !== 'interview' || isFinishing || cleanedUp) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    if (!demoCanvas || !demoCanvasCtx) {
      demoCanvas = document.createElement('canvas');
      demoCanvas.width = 64;
      demoCanvas.height = 48;
      demoCanvasCtx = demoCanvas.getContext('2d', { willReadFrequently: true });
    }

    const videoEl = container.querySelector('#demo-webcam-video');
    const videoBoxEl = container.querySelector('#demo-webcam-box');
    const fallbackEl = container.querySelector('#demo-webcam-fallback');

    if (videoStream && !isMediaStreamLive(videoStream)) {
      stopAndClearMediaStream(videoStream, videoEl);
      videoStream = null;
      cameraUnavailable = true;
      showCameraFallback(new DOMException('Camera stream ended', 'NotReadableError'));
      return;
    }

    // Auto-reattach camera stream if newly rendered video element lost its srcObject
    if (videoEl && videoStream && (videoEl.srcObject !== videoStream || videoEl.paused)) {
      attachVideoStreamToElement(videoEl, videoStream, fallbackEl);
    }

    if (
      !videoEl ||
      !videoStream ||
      videoEl.videoWidth === 0 ||
      videoEl.paused ||
      (typeof videoEl.readyState === 'number' && videoEl.readyState < 2)
    ) {
      videoAnalysisData.cameraActive = false;
      const noVideo = demoFaceEngine.handleNoVideoFrame();
      renderFaceAlertOverlay(videoBoxEl, noVideo);
      updateVideoMetrics(noVideo);
      return;
    }

    try {
      videoAnalysisData.cameraActive = true;
      const faceResult = await demoFaceEngine.analyzeFrame(videoEl, demoCanvas, demoCanvasCtx);
      renderFaceAlertOverlay(videoBoxEl, faceResult);

      videoAnalysisData.faceDetected = faceResult.faceDetected;
      videoAnalysisData.state = faceResult.state;
      videoAnalysisData.dominantState = faceResult.dominantState;
      videoAnalysisData.dominantColor = faceResult.dominantColor;
      videoAnalysisData.composureScore = faceResult.composureScore;
      videoAnalysisData.eyeContactScore = faceResult.eyeContactScore;
      videoAnalysisData.stabilityScore = faceResult.stabilityScore;
      videoAnalysisData.facePresencePct = faceResult.facePresencePct;
      videoAnalysisData.confidentScore = faceResult.confidentScore;
      videoAnalysisData.tensedScore = faceResult.tensedScore;
      videoAnalysisData.engagedScore = faceResult.engagedScore;
      videoAnalysisData.detectionConfidence = faceResult.detectionConfidence;

      // Audio presence derived from aggregated live microphone volume samples when recording
      videoAnalysisData.audioPresenceScore = (interviewState === 'RECORDING' && micVolumeCount > 0)
        ? Math.round(micVolumeSum / micVolumeCount)
        : null;

      updateVideoMetrics(faceResult);
    } catch (e) {
      const errResult = demoFaceEngine.handleNoVideoFrame();
      updateVideoMetrics(errResult);
    }
  }

  // Real-time camera & framing computer vision telemetry
  function startVideoAnalysis() {
    if (!demoCanvas || !demoCanvasCtx) {
      demoCanvas = document.createElement('canvas');
      demoCanvas.width = 64;
      demoCanvas.height = 48;
      demoCanvasCtx = demoCanvas.getContext('2d', { willReadFrequently: true });
    }

    if (demoTelemetryInterval) clearInterval(demoTelemetryInterval);
    demoTelemetryInterval = setInterval(() => {
      if (phase !== 'interview') {
        clearInterval(demoTelemetryInterval);
        demoTelemetryInterval = null;
        return;
      }
      void runDemoFrameAnalysis();
    }, 1200);
  }

  function updateVideoMetrics(faceResult = {}) {
    const metricsContainer = container.querySelector('#demo-video-metrics');
    if (!metricsContainer) return;

    metricsContainer.innerHTML = renderTelemetryMetricsHTML(faceResult);
  }

  // ──── PHOTOREALISTIC AVATAR HTML BUILDER ────
  function getAvatarHTML(isSpeakingNow, isLarge = false, customSize = null) {
    const waveCount = 9;
    const sizeStyle = customSize ? `width: ${customSize}px; height: ${customSize}px;` : '';
    return `
      <div class="human-avatar-root" style="display: flex; flex-direction: column; align-items: center; position: relative;">
        
        <!-- Portrait Container with Ambient Aura -->
        <div class="avatar-frame-wrapper ${isLarge ? 'avatar-frame-lg' : ''} ${isSpeakingNow ? 'avatar-frame-speaking' : ''}" style="${sizeStyle}">
          <div class="avatar-glow-ring">
            
            <!-- Photorealistic High-Definition Corporate Interviewer Portrait -->
            <img
              src="${sessionInterviewer.avatarImage}"
              alt="${sessionInterviewer.name}"
              class="avatar-photo-base"
            />

          </div>
        </div>

        <!-- Dynamic Equalizer Sound Waves (reactive during speech) -->
        <div class="active-avatar-wave" style="margin-top: ${customSize ? '9px' : '10px'}; height: ${customSize ? '26px' : '26px'};">
          ${Array.from({ length: waveCount }).map(() => `
            <span class="avatar-wave-bar"></span>
          `).join('')}
        </div>

        <!-- Name & Professional Title -->
        <div style="text-align: center; margin-top: 5px;">
          <div class="active-interviewer-name" style="font-size: ${customSize ? '1.35rem' : '1.05rem'};">${sessionInterviewer.name}</div>
          <div class="active-interviewer-title" style="font-size: ${customSize ? '0.94rem' : '0.76rem'};">${sessionInterviewer.title}</div>
        </div>

      </div>
    `;
  }

  // ──── INTRO SCREEN ────
  function renderIntro() {
    document.body.classList.add('interview-no-scroll');
    document.documentElement.classList.add('interview-no-scroll');

    container.innerHTML = `
      <div class="demo-fade-in-up demo-interview-viewport" style="max-width: 1260px; margin: 0 auto; width: 100%; height: 100%; display: flex !important; flex-direction: column !important; justify-content: space-evenly !important; align-items: center !important; text-align: center; overflow: hidden; padding: 0.5rem 1.5rem; box-sizing: border-box;">

        <!-- AI Interviewer Preview Avatar -->
        <div style="flex-shrink: 0;">
          ${getAvatarHTML(false, false, 196)}
        </div>

        <!-- Title & Subtitle Info -->
        <div style="flex-shrink: 0; max-width: 900px;">
          <h1 style="font-size: 2.6rem; font-weight: 800; color: #fff; letter-spacing: -0.035em; margin: 0 0 0.4rem; line-height: 1.15;">
            Free Demo Interview
          </h1>
          <p style="font-size: 1.2rem; color: var(--text-secondary); margin: 0 auto 0.55rem; line-height: 1.45;">
            Meet <strong style="color: #38bdf8;">${sessionInterviewer.name}</strong>, your AI interviewer. ${sessionInterviewer.gender === 'female' ? 'She' : 'He'} will ask you 3 foundational interview questions using real voice.
          </p>
          <div style="display: inline-flex; align-items: center; gap: 1.15rem; background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12); padding: 0.48rem 1.6rem; border-radius: 9999px; font-size: 0.96rem; color: var(--text-secondary); font-weight: 600; box-shadow: 0 4px 20px rgba(0,0,0,0.25);">
            <span style="display: inline-flex; align-items: center; gap: 0.45rem;">🗣️ Live Voice &amp; Video Interview</span>
            <span style="color: rgba(255,255,255,0.3);">•</span>
            <span style="display: inline-flex; align-items: center; gap: 0.45rem;">📹 Real-Time Proctor Analytics</span>
            <span style="color: rgba(255,255,255,0.3);">•</span>
            <span style="display: inline-flex; align-items: center; gap: 0.45rem;">🎯 Instant AI Analysis</span>
          </div>
        </div>

        <!-- 3 Demo Question Cards (Horizontal 3-Column Preview) -->
        <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 1.25rem; width: 100%; max-width: 1200px; margin: 0 auto; flex-shrink: 0;">
          ${DEMO_QUESTIONS.map((q, i) => `
            <div class="glass-card demo-question-card demo-question-card-${i + 1}" style="border-top: 4.5px solid ${['#0ea5e9', '#8b5cf6', '#10b981'][i]};">
              <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem;">
                <div class="demo-question-num-badge demo-question-num-badge-${i + 1}">
                  ${i + 1}
                </div>
                <span class="badge demo-question-category">${q.category}</span>
              </div>
              <div>
                <div class="demo-question-title">${q.question}</div>
                <div class="demo-question-subtitle">Behavioral Assessment</div>
              </div>
            </div>
          `).join('')}
        </div>

        <!-- Action Buttons -->
        <div style="display: flex; gap: 1.35rem; justify-content: center; align-items: center; flex-shrink: 0;">
          <button type="button" id="demo-start-btn" class="btn btn-primary" style="background: linear-gradient(135deg, #0284c7 0%, #0ea5e9 100%); border: none; padding: 1.05rem 4.2rem; border-radius: 9999px; font-weight: 800; font-size: 1.25rem; box-shadow: 0 8px 32px rgba(14,165,233,0.6); display: inline-flex; align-items: center; gap: 0.65rem; cursor: pointer; transition: transform 0.2s, box-shadow 0.2s;">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
            Start Free Demo
          </button>
          <button type="button" id="demo-back-btn" class="btn btn-secondary" style="padding: 1.05rem 3.2rem; border-radius: 9999px; font-size: 1.15rem; font-weight: 600; cursor: pointer;">
            ← Back to Home
          </button>
        </div>

      </div>
    `;

    // Initialize controller on preview avatar for natural blinking
    avatarController = new HumanAvatarController(container, speechEngine, sessionInterviewer.id);

    container.querySelector('#demo-start-btn').addEventListener('click', async () => {
      focusMonitor.suppressTemporarily(2500);
      phase = 'interview';
      sessionState.phase = 'interview';
      if (onPhaseChange) onPhaseChange('interview', sessionState);

      focusMonitor.start();
      persistDemoRecoverySnapshot();

      void createDemoSessionBackend({
        interviewerId: sessionInterviewer.id,
        attemptNumber: 1,
        fetchFn: options?.fetchFn || globalThis?.fetch
      }).then((res) => {
        if (res?.demoSessionId) {
          demoSessionId = res.demoSessionId;
          sessionState.demoSessionId = demoSessionId;
        }
        if (res?.demoToken) {
          demoToken = res.demoToken;
          sessionState.demoToken = demoToken;
        }
        focusMonitor.setSessionCredentials({
          nextInterviewId: demoSessionId,
          nextDemoToken: demoToken
        });
        persistDemoRecoverySnapshot();
      });

      renderInterviewUI();
      // Request camera & microphone permissions on the active page
      await Promise.all([
        initWebcam(),
        speechEngine.ensureMicrophoneStream()
      ]);
      if (cleanedUp || isFinishing || phase !== 'interview') return;
      startTimer();

      // Short delay then interviewer greets and articulates the first question
      if (introSpeechTimer) clearTimeout(introSpeechTimer);
      introSpeechTimer = setTimeout(() => {
        introSpeechTimer = null;
        const fullGreeting = `${sessionInterviewer.greetings[0]} Question 1: ${getCurrentQuestionText()}`;
        if (avatarController) {
          avatarController.speakText(fullGreeting, () => {
            onInterviewerFinishedSpeaking();
          });
        }
      }, 500);
    });

    container.querySelector('#demo-back-btn').addEventListener('click', () => {
      sessionState.cleanup();
      clearActiveDemoState();
      if (onPhaseChange) onPhaseChange('exited', sessionState);
      document.body.classList.remove('interview-no-scroll');
      document.documentElement.classList.remove('interview-no-scroll');
      if (onGoHome) onGoHome();
    });
  }

  // ──── ACTIVE INTERVIEW UI ────
  function getCurrentQuestionText() {
    return DEMO_QUESTIONS[currentQIndex]?.question || '';
  }

  // Hand-off after interviewer finishes asking the question
  function onInterviewerFinishedSpeaking() {
    if (answerMode === 'auto') {
      interviewState = 'RECORDING';
      updateUIState();
      startRecording();
    } else {
      interviewState = 'WAITING_FOR_ANSWER';
      updateUIState();
    }
  }

  function startTimer() {
    if (timerInterval) clearInterval(timerInterval);
    timerInterval = setInterval(() => {
      remainingSeconds--;
      const el = container.querySelector('#demo-timer');
      if (el) {
        const m = Math.floor(remainingSeconds / 60);
        const s = remainingSeconds % 60;
        el.textContent = `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
        if (remainingSeconds <= 60) el.style.color = '#fda4af';
      }
      if (remainingSeconds % 5 === 0) {
        persistDemoRecoverySnapshot();
      }
      if (remainingSeconds <= 0) {
        clearInterval(timerInterval);
        finishDemo('completed');
      }
    }, 1000);
  }

  async function speakCurrentQuestion() {
    if (cleanedUp || isFinishing) return;
    needsGestureResume = false;
    if (speechEngine.isListening || interviewState === 'RECORDING') {
      const paused = await speechEngine.pauseCandidateRecording();
      if (paused?.transcript) {
        liveTranscript = paused.transcript;
        liveRawTranscript = paused.rawTranscript || paused.transcript;
      }
      speechPaused = Boolean(liveTranscript);
    }
    if (cleanedUp || isFinishing) return;
    interviewState = 'INTERVIEWER_SPEAKING';
    speechEngine.setContext({
      questionText: getCurrentQuestionText(),
      role: 'Candidate Demo',
      category: 'Behavioral'
    });
    updateUIState();
    const prefix = sessionInterviewer.greetings[currentQIndex] || sessionInterviewer.greetings[0];
    const fullSpeech = `${prefix} ${getCurrentQuestionText()}`;

    if (avatarController) {
      avatarController.speakText(fullSpeech, () => {
        if (cleanedUp || isFinishing || phase !== 'interview') return;
        onInterviewerFinishedSpeaking();
      });
    }
  }

  async function startRecording() {
    needsGestureResume = false;
    const resumingPaused = speechPaused && Boolean(liveTranscript);
    speechPaused = false;
    speechWarning = '';
    if (!resumingPaused) {
      liveTranscript = '';
      liveRawTranscript = '';
      manualAnswerBuffer = '';
    }

    setSpeechWarningState(container.querySelector('#demo-speech-warning'), '');
    focusMonitor.suppressTemporarily(8000);

    latestMicVolume = null;
    micVolumeSum = 0;
    micVolumeCount = 0;
    await speechEngine.startCandidateRecording({
      preserveTranscript: resumingPaused,
      onTranscriptUpdate: ({ transcript, rawTranscript, fillers }) => {
        liveTranscript = transcript;
        liveRawTranscript = rawTranscript || transcript;
        speechWarning = '';
        setSpeechWarningState(container.querySelector('#demo-speech-warning'), '');
        const box = container.querySelector('#demo-transcript-box');
        setTranscriptBoxState(box, transcript ? 'live' : 'listening', transcript || 'Listening...');
        const fillerBadge = container.querySelector('#demo-filler-count');
        if (fillerBadge) fillerBadge.textContent = `${fillers.length} fillers`;
      },
      onVolumeUpdate: (level) => {
        if (typeof level === 'number' && Number.isFinite(level)) {
          latestMicVolume = Math.max(0, Math.min(100, Math.round(level)));
          micVolumeSum += latestMicVolume;
          micVolumeCount += 1;
        } else {
          latestMicVolume = null;
        }
        const bars = container.querySelectorAll('.demo-candidate-bar');
        bars.forEach((bar, i) => {
          const h = Math.min(28, Math.max(4, Math.round((level / 100) * 28 * (i % 2 === 0 ? 1 : 0.75))));
          bar.style.height = `${h}px`;
        });
      },
      onStateChange: (state) => {
        if (state === 'LISTENING') {
          interviewState = 'RECORDING';
          updateUIState();
          return;
        }
        if (state === 'NO_SPEECH' && interviewState === 'RECORDING' && !liveTranscript) {
          const box = container.querySelector('#demo-transcript-box');
          setTranscriptBoxState(
            box,
            'listening',
            '🎙️ Mic active — no speech detected yet. Speak clearly into your microphone...'
          );
          return;
        }
        if (state === 'ERROR' || state === 'UNSUPPORTED' || (state === 'PAUSED' && interviewState === 'RECORDING' && !speechEngine.isListening)) {
          interviewState = 'WAITING_FOR_ANSWER';
          updateUIState();
        }
      },
      onError: (message) => {
        speechWarning = message;
        setSpeechWarningState(container.querySelector('#demo-speech-warning'), message);
        if (interviewState === 'RECORDING' && !speechEngine.isListening) {
          interviewState = 'WAITING_FOR_ANSWER';
          updateUIState();
        }
      }
    });

    focusMonitor.suppressTemporarily(1200);
    if (interviewState === 'RECORDING' && !speechEngine.isListening) {
      interviewState = 'WAITING_FOR_ANSWER';
      updateUIState();
    }
  }

  async function submitAnswer() {
    if (interviewState === 'EVALUATING') return;
    const recordedAudioPresence = micVolumeCount > 0 ? Math.round(micVolumeSum / micVolumeCount) : null;
    interviewState = 'EVALUATING';
    speechPaused = false;
    speechWarning = '';
    updateUIState();

    const telemetry = await speechEngine.stopCandidateRecording();

    const manualInput = container.querySelector('#demo-manual-input');
    const typedText = (manualInput ? manualInput.value : '').trim();
    const spokenText = (telemetry.transcript || liveTranscript || '').trim();

    // Prioritize explicitly typed text if entered; otherwise use spoken transcript for THIS question
    const effectiveText = typedText || spokenText;

    telemetry.rawTranscript = telemetry.rawTranscript || liveRawTranscript || spokenText;
    telemetry.transcript = effectiveText;
    if (!effectiveText || typedText) {
      telemetry.rawTranscript = typedText || '';
      telemetry.wordCount = effectiveText ? effectiveText.split(/\s+/).filter(Boolean).length : 0;
      telemetry.durationSec = 0;
      telemetry.avgPaceWpm = 0;
      telemetry.fillerWordsCount = 0;
      telemetry.fillerWordsList = [];
      telemetry.pausesCount = 0;
      telemetry.responseDelaySec = null;
    }

    telemetry.videoAnalysis = {
      ...videoAnalysisData,
      audioPresenceScore: recordedAudioPresence
    };

    const evaluation = await evaluateAnswerAsync({
      questionObj: DEMO_QUESTIONS[currentQIndex],
      answerText: telemetry.transcript,
      deliveryTelemetry: telemetry,
      demoSessionId,
      demoToken
    });

    roundAnswers.push({
      question: getCurrentQuestionText(),
      isFollowUp: false,
      category: 'Behavioral',
      answerText: telemetry.transcript,
      telemetry,
      evaluation,
      videoAnalysis: { ...videoAnalysisData }
    });

    currentQIndex++;
    sessionState.currentQIndex = currentQIndex;
    liveTranscript = '';
    liveRawTranscript = '';
    manualAnswerBuffer = '';
    speechPaused = false;
    speechEngine.reset();

    if (currentQIndex < DEMO_QUESTIONS.length) {
      persistDemoRecoverySnapshot();
      renderInterviewUI();
      const manualInput = container.querySelector('#demo-manual-input');
      if (manualInput) manualInput.value = '';
      const transcriptBox = container.querySelector('#demo-transcript-box');
      setTranscriptBoxState(transcriptBox, 'standby', 'Microphone will capture speech here when you begin speaking...');
      speakCurrentQuestion();
    } else {
      finishDemo('completed');
    }
  }

  function finishDemo(completionStatus = 'completed') {
    if (isFinishing) return;
    isFinishing = true;
    cleanedUp = true;

    const focusSnap = focusMonitor.getState();
    demoFocusEventsSnapshot = [...focusSnap.focusEvents];
    focusMonitor.stop();
    clearActiveDemoState();
    void exitInterviewFullscreen(document);

    document.body.classList.remove('interview-no-scroll');
    document.documentElement.classList.remove('interview-no-scroll');
    speechEngine.stopSpeaking();
    speechEngine.reset();
    if (introSpeechTimer) clearTimeout(introSpeechTimer);
    if (timerInterval) clearInterval(timerInterval);
    if (avatarController) avatarController.destroy();
    stopWebcam();
    phase = 'report';
    sessionState.phase = 'report';
    if (onPhaseChange) onPhaseChange('report', sessionState);
    renderReport();

    if (demoSessionId && demoToken) {
      void completeDemoSessionBackend(demoSessionId, demoToken, {
        status: completionStatus,
        fetchFn: options?.fetchFn || globalThis?.fetch
      }).then((res) => {
        if (!res?.success) return;
        fetchedDemoFocusData = res;
        demoFocusEventsSnapshot = Array.isArray(res.events) ? res.events : demoFocusEventsSnapshot;
        const mount = container.querySelector('#demo-focus-monitoring-mount');
        if (mount) {
          mount.innerHTML = renderFocusMonitoringSectionHtml(
            { focusEvents: demoFocusEventsSnapshot, focusSummary: res.summary },
            fetchedDemoFocusData
          );
        }
      });
    }
  }

  // Updates buttons and banners without destroying avatar canvas/event bindings
  function updateUIState() {
    const isBotSpeaking = interviewState === 'INTERVIEWER_SPEAKING';
    const isRecording = interviewState === 'RECORDING';

    // Update mic status badge
    const micStatusPill = container.querySelector('#demo-mic-status-pill');
    if (micStatusPill) {
      if (interviewState === 'RECORDING') {
        micStatusPill.className = 'badge badge-emerald';
        micStatusPill.textContent = answerMode === 'auto' ? '● Auto-Listening (Speak Now)' : '● Mic Active (Speak Now)';
      } else if (isBotSpeaking) {
        micStatusPill.className = 'badge badge-cyan';
        micStatusPill.textContent = '○ Interviewer Speaking';
      } else {
        micStatusPill.className = 'badge badge-purple';
        micStatusPill.textContent = '○ Mic Standby';
      }
    }

    // Update transcript placeholder if empty
    const transcriptBox = container.querySelector('#demo-transcript-box');
    if (transcriptBox && !liveTranscript) {
      if (interviewState === 'RECORDING') {
        setTranscriptBoxState(
          transcriptBox,
          'listening',
          answerMode === 'auto'
            ? '🎙️ Direct auto-listening active: Speak your answer into your mic...'
            : '🎙️ Microphone active: Speak your answer into your mic...'
        );
      } else if (isBotSpeaking) {
        setTranscriptBoxState(
          transcriptBox,
          'standby',
          `${sessionInterviewer.name} is speaking... System will ${answerMode === 'auto' ? 'auto-listen' : 'wait for you'} next.`
        );
      } else {
        setTranscriptBoxState(
          transcriptBox,
          'standby',
          'Click "Speak Your Answer" or type in the box below...'
        );
      }
    }

    // Update Mode Buttons
    const btnAuto = container.querySelector('#btn-mode-auto');
    const btnManual = container.querySelector('#btn-mode-manual');
    const modeDesc = container.querySelector('#demo-mode-desc');
    if (btnAuto && btnManual) {
      btnAuto.className = `btn btn-sm ${answerMode === 'auto' ? 'btn-primary' : 'btn-secondary'}`;
      btnManual.className = `btn btn-sm ${answerMode === 'manual' ? 'btn-primary' : 'btn-secondary'}`;
      if (modeDesc) {
        modeDesc.textContent = answerMode === 'auto'
          ? '⚡ Direct Auto-Listen (System listens as soon as question finishes)'
          : '🎙️ Click to Speak (Press button when you are ready)';
      }
    }

    const actionContainer = container.querySelector('#demo-actions-container');
    if (actionContainer) {
      if (interviewState === 'WAITING_FOR_ANSWER') {
        actionContainer.innerHTML = `
          ${needsGestureResume ? `
            <button type="button" id="demo-resume-audio-btn" class="btn btn-secondary" style="display: inline-flex; align-items: center; gap: 0.4rem; padding: 0.75rem 1.25rem; font-weight: 600;">
              🔊 Hear Question
            </button>
          ` : ''}
          <button type="button" id="demo-start-rec-btn" class="btn btn-primary" style="box-shadow: 0 0 20px rgba(99,102,241,0.35); display: inline-flex; align-items: center; gap: 0.45rem; padding: 0.75rem 1.6rem; font-weight: 600;">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
              <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path>
              <path d="M19 10v2a7 7 0 0 1-14 0v-2"></path>
            </svg>
            Speak Your Answer
          </button>
          <button type="button" id="demo-submit-text-btn" class="btn btn-secondary" style="display: inline-flex; align-items: center; gap: 0.45rem; padding: 0.75rem 1.6rem; font-weight: 600;">
            ⌨️ Submit Typed Answer
          </button>
        `;
        const resumeAudioBtn = container.querySelector('#demo-resume-audio-btn');
        if (resumeAudioBtn) {
          resumeAudioBtn.addEventListener('click', () => {
            void speakCurrentQuestion();
          });
        }
        const startRec = container.querySelector('#demo-start-rec-btn');
        if (startRec) startRec.addEventListener('click', startRecording);
        const submitText = container.querySelector('#demo-submit-text-btn');
        if (submitText) submitText.addEventListener('click', submitAnswer);
      } else if (isRecording) {
        actionContainer.innerHTML = `
          <button type="button" id="demo-submit-btn" class="btn btn-primary" style="background: linear-gradient(135deg, #10b981, #059669); box-shadow: 0 0 20px rgba(16,185,129,0.35); display: inline-flex; align-items: center; gap: 0.45rem; padding: 0.75rem 1.8rem; font-weight: 600;">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
              <polyline points="20 6 9 17 4 12"></polyline>
            </svg>
            Done — Submit Answer
          </button>
          <button type="button" id="demo-pause-btn" class="btn btn-secondary" style="display: inline-flex; align-items: center; gap: 0.4rem; padding: 0.75rem 1.2rem; font-size: 0.82rem; font-weight: 600;">
            ⏸️ Pause Mic
          </button>
          <button type="button" id="demo-submit-text-btn" class="btn btn-secondary" style="display: inline-flex; align-items: center; gap: 0.4rem; padding: 0.75rem 1.2rem; font-size: 0.82rem; font-weight: 600;">
            ⌨️ Submit Typed
          </button>
        `;
        const submitBtn = container.querySelector('#demo-submit-btn');
        if (submitBtn) submitBtn.addEventListener('click', submitAnswer);
        const pauseBtn = container.querySelector('#demo-pause-btn');
        if (pauseBtn) {
          pauseBtn.addEventListener('click', async () => {
            const paused = await speechEngine.pauseCandidateRecording();
            if (paused?.transcript) {
              liveTranscript = paused.transcript;
              liveRawTranscript = paused.rawTranscript || paused.transcript;
            }
            speechPaused = true;
            interviewState = 'WAITING_FOR_ANSWER';
            updateUIState();
          });
        }
        const submitText = container.querySelector('#demo-submit-text-btn');
        if (submitText) submitText.addEventListener('click', submitAnswer);
      } else if (interviewState === 'EVALUATING') {
        actionContainer.innerHTML = `
          <button type="button" class="btn btn-secondary" disabled style="padding: 0.75rem 1.6rem;">
            ⏳ Analyzing response & video telemetry...
          </button>
        `;
      } else {
        actionContainer.innerHTML = `
          <div class="active-speaking-status">
            <span class="active-speaking-dot"></span>
            ${sessionInterviewer.name} is speaking... (${answerMode === 'auto' ? 'Direct Auto-Listen will start' : 'Click to Speak ready'})
          </div>
        `;
      }
    }
  }

  function renderInterviewUI() {
    document.body.classList.add('interview-no-scroll');
    document.documentElement.classList.add('interview-no-scroll');

    const totalQ = DEMO_QUESTIONS.length;
    const progressPct = Math.round((currentQIndex / totalQ) * 100);
    const qText = getCurrentQuestionText();
    const qNum = currentQIndex + 1;

    container.innerHTML = `
      <div class="demo-fade-in-up demo-interview-viewport" style="max-width: 1180px; margin: 0 auto; width: 100%; height: 100%; display: flex; flex-direction: column; overflow: hidden;">

        <!-- Compact Top Navigation Status Bar -->
        <div class="glass-card" style="padding: 0.35rem 0.95rem; margin-bottom: 0.35rem; display: flex; justify-content: space-between; align-items: center; border-left: 3px solid #0ea5e9; flex-shrink: 0;">
          <div style="display: flex; align-items: center; gap: 0.55rem;">
            <span class="badge badge-cyan" style="font-size: 0.62rem; padding: 0.15rem 0.45rem;">DEMO ROUND</span>
            <span class="active-interview-role-title">Live Voice &amp; Video</span>
            <span style="font-size: 0.7rem; color: var(--text-muted); font-weight: 500;">• Question ${qNum} of ${totalQ}</span>
          </div>
          <div style="display: flex; align-items: center; gap: 0.65rem;">
            <span id="demo-focus-status-pill" class="badge ${focusMonitor.getState().warningCount > 0 ? 'badge-amber' : 'badge-emerald'}" style="font-size: 0.62rem; padding: 0.16rem 0.5rem;">
              ${focusMonitor.getState().warningCount > 0 ? `⚠ Focus Events: ${focusMonitor.getState().warningCount}` : '🔒 Focus Mode Active'}
            </span>
            <div class="active-interview-timer-box">
              <span class="active-interview-timer-label">Time</span>
              <span id="demo-timer" style="font-family: var(--font-mono); font-size: 0.82rem; font-weight: 700; color: var(--secondary);">
                ${Math.floor(remainingSeconds / 60).toString().padStart(2, '0')}:${(remainingSeconds % 60).toString().padStart(2, '0')}
              </span>
            </div>
            <button type="button" id="demo-end-btn" class="btn btn-secondary btn-sm active-abort-btn">
              End Demo
            </button>
          </div>
        </div>

        <!-- Slim Progress Bar -->
        <div class="active-interview-progress-track">
          <div style="width: ${progressPct}%; height: 100%; background: linear-gradient(90deg, #0284c7, #6366f1); transition: width 0.4s;"></div>
        </div>

        <!-- TOP ROW: Side-by-Side Video Feeds (Left: AI Interviewer | Right: Candidate Live Video Stream) -->
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 0.85rem; margin-bottom: 0.65rem; align-items: stretch; flex-shrink: 0;">

          <!-- LEFT: AI Executive Interviewer Card -->
          <div class="glass-card active-interviewer-card">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.25rem;">
              <span class="active-card-heading">AI Executive Interviewer</span>
              <span class="badge badge-cyan avatar-live-status-badge" style="font-size: 0.68rem; padding: 0.18rem 0.5rem;">
                🔊 Speaking Question
              </span>
            </div>

            <!-- Photorealistic Avatar Centered -->
            <div style="flex: 1; display: flex; align-items: center; justify-content: center; padding: 0.15rem 0;">
              ${getAvatarHTML(true, true)}
            </div>

            <button type="button" id="demo-replay-btn" class="btn btn-secondary btn-sm" style="margin-top: 0.35rem; width: 100%; font-size: 0.76rem; padding: 0.3rem; display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem;">
              🔄 Replay Question Voice
            </button>
          </div>

          <!-- RIGHT: Candidate Live Video Stream Card -->
          <div class="glass-card active-video-stream-card">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.35rem;">
              <span class="active-card-heading">Candidate Live Video Stream</span>
              <div class="active-stream-status-pill">
                <span class="active-stream-status-dot"></span>
                <span class="active-stream-status-text">ACTIVE</span>
              </div>
            </div>

            <!-- 2-Part Side-by-Side: Left = Live Video Feed | Right = Real-time Telemetry Metrics -->
            <div style="display: grid; grid-template-columns: 1.05fr 1fr; gap: 0.75rem; align-items: stretch; flex: 1;">
              
              <!-- LEFT: Candidate Live Video (Vertical) -->
              <div id="demo-webcam-box" style="width: 100%; height: 100%; min-height: 140px; background: #000; border-radius: var(--radius-sm); overflow: hidden; position: relative; border: 1px solid var(--border-subtle); transition: border-color 0.3s, box-shadow 0.3s;">
                <video id="demo-webcam-video" autoplay playsinline muted style="width: 100%; height: 100%; object-fit: cover; transform: scaleX(-1);"></video>
                <div id="demo-webcam-fallback" style="display: none; width: 100%; height: 100%; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 0.65rem; gap: 0.35rem; color: var(--text-muted); background: #0a0f1e;">
                  <div style="font-size: 1.5rem; line-height: 1;">📷</div>
                  <span id="demo-webcam-fallback-title" style="font-size: 0.72rem; font-weight: 700; color: #f8fafc;">Camera not accessible</span>
                  <span id="demo-webcam-fallback-detail" style="font-size: 0.62rem; color: #94a3b8; line-height: 1.3;">Allow camera permission in your browser settings, then click Retry.</span>
                  <button type="button" id="demo-retry-cam-btn" class="btn btn-secondary btn-sm" style="margin-top: 0.15rem; font-size: 0.64rem; padding: 0.2rem 0.65rem;">
                    Retry Camera
                  </button>
                </div>

                <!-- Live Grid Overlay -->
                <div class="demo-video-overlay-grid"></div>

                <div style="position: absolute; bottom: 6px; left: 6px; background: rgba(0,0,0,0.7); padding: 2px 6px; border-radius: 4px; font-size: 0.6rem; color: #38bdf8; backdrop-filter: blur(4px);">
                  Vision Sensor
                </div>

                <!-- Mic indicator bars on video -->
                <div style="position: absolute; bottom: 6px; right: 6px; display: flex; gap: 2px; align-items: flex-end; height: 16px; background: rgba(0,0,0,0.65); padding: 2px 6px; border-radius: 4px;">
                  ${[6, 14, 8, 16, 10].map(() => `
                    <span class="demo-candidate-bar" style="width: 2.5px; height: 4px; background: #10b981; border-radius: 1px; transition: height 0.1s;"></span>
                  `).join('')}
                </div>
              </div>

              <!-- RIGHT: Telemetry Metrics HUD (Vertical Stack) -->
              <div id="demo-video-metrics" style="display: flex; flex-direction: column; justify-content: space-between; gap: 0.3rem;">
                <!-- Populated dynamically -->
              </div>

            </div>
          </div>

        </div>

        <!-- BELOW: Question & Answering Section -->
        <div class="glass-card" style="padding: 1.05rem 1.35rem; flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; justify-content: space-between; overflow: hidden; margin-bottom: 0;">
          
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.55rem; flex-wrap: wrap; gap: 0.5rem; flex-shrink: 0;">
            <div style="display: flex; align-items: center; gap: 0.45rem;">
              <span class="active-qnum-circle">
                ${qNum}
              </span>
              <span class="badge badge-cyan" style="font-size: 0.68rem;">Behavioral</span>
              <span class="badge active-question-count-badge" style="font-size: 0.68rem;">Question ${qNum} of ${totalQ}</span>
            </div>

            <!-- Hybrid Answering Mode Control -->
            <div class="active-flow-pill">
              <span class="active-flow-label">Answer Mode:</span>
              <span id="demo-mode-desc" style="display: none;">${answerMode === 'auto' ? '⚡ Direct Auto-Listen' : '🎙️ Click to Speak'}</span>
              <div style="display: flex; gap: 0.3rem;" id="demo-mode-toggle-group">
                <button type="button" id="btn-mode-auto" class="btn btn-sm ${answerMode === 'auto' ? 'btn-primary' : 'btn-secondary'}" style="font-size: 0.7rem; padding: 0.2rem 0.65rem; border-radius: 9999px;">
                  ⚡ Direct Auto-Listen
                </button>
                <button type="button" id="btn-mode-manual" class="btn btn-sm ${answerMode === 'manual' ? 'btn-primary' : 'btn-secondary'}" style="font-size: 0.7rem; padding: 0.2rem 0.65rem; border-radius: 9999px;">
                  🎙️ Click to Speak
                </button>
              </div>
            </div>
          </div>

          <h2 class="active-question-title">
            "${qText}"
          </h2>

          <!-- 2-Column Answering Area: Left = Spoken Stream | Right = Manual Typing -->
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 0.95rem; align-items: stretch; flex: 1 1 auto; min-height: 0; margin-bottom: 0.55rem;">
            
            <!-- Real-time Speech-to-text Transcription -->
            <div class="active-transcription-panel">
              <div>
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.35rem; margin-bottom: 0.35rem; flex-wrap: wrap;">
                  <div style="display: flex; align-items: center; gap: 0.4rem;">
                    <span class="active-panel-kicker">🎙️ Spoken Transcription</span>
                    <span id="demo-mic-status-pill" class="badge ${interviewState === 'RECORDING' ? 'badge-emerald' : 'badge-purple'}" style="font-size: 0.6rem;">
                      ${interviewState === 'RECORDING' ? (answerMode === 'auto' ? '● Auto-Listening' : '● Mic Active') : '○ Standby'}
                    </span>
                  </div>
                  <div style="display: flex; align-items: center; gap: 0.35rem;">
                    <select id="demo-speech-lang" class="active-lang-select" aria-label="Speech Recognition Accent" title="Speech recognition accent">
                      ${renderSpeechLangOptionsHTML(speechEngine.getRecognitionLang(), SUPPORTED_SPEECH_LANGS)}
                    </select>
                    <button type="button" id="demo-edit-transcript-btn" class="active-edit-transcript-btn" title="Copy spoken transcript to the answer editor to fix any misheard word">
                      ✏️ Edit
                    </button>
                    <span id="demo-filler-count" class="badge active-filler-badge" style="font-size: 0.62rem;">0 fillers</span>
                  </div>
                </div>
                <div id="demo-speech-warning" class="active-speech-warning" style="display: ${speechWarning ? 'block' : 'none'};">${escapeHtml(speechWarning)}</div>
                <div id="demo-transcript-box" class="active-transcript-content ${liveTranscript ? 'is-live-transcript' : 'is-standby'}">
                  ${liveTranscript ? escapeHtml(liveTranscript) : 'Microphone will capture speech here when you begin speaking...'}
                </div>
              </div>
            </div>

            <!-- Manual / Text Buffer Override -->
            <div style="display: flex; flex-direction: column; height: 100%; min-height: 0;">
              <label class="input-label active-panel-kicker" style="margin-bottom: 0.25rem;">✍️ Or Type Your Answer:</label>
              <textarea id="demo-manual-input" class="input-textarea" rows="3" style="flex: 1 1 auto; resize: none; min-height: 0; font-size: 0.86rem; padding: 0.55rem 0.75rem;" placeholder="If you prefer typing, share your background, experience, key skills, and impact here...">${escapeHtml(manualAnswerBuffer)}</textarea>
            </div>

          </div>

          <!-- Dynamic Action Controls -->
          <div id="demo-actions-container" class="active-actions-bar">
            <!-- Populated by updateUIState() -->
          </div>

        </div>

      </div>
    `;

    // Reattach existing live webcam stream to the newly rendered video element
    const webcamVideo = container.querySelector('#demo-webcam-video');
    const webcamFallback = container.querySelector('#demo-webcam-fallback');
    if (webcamVideo && isMediaStreamLive(videoStream)) {
      attachVideoStreamToElement(webcamVideo, videoStream, webcamFallback);
    }

    const retryCamBtn = container.querySelector('#demo-retry-cam-btn');
    if (retryCamBtn) {
      retryCamBtn.addEventListener('click', () => {
        void initWebcam({ retry: true });
      });
    }

    // Initialize controller for the active interview screen
    if (avatarController) avatarController.destroy();
    avatarController = new HumanAvatarController(container, speechEngine, sessionInterviewer.id);

    const replayBtn = container.querySelector('#demo-replay-btn');
    if (replayBtn) {
      replayBtn.addEventListener('click', () => {
        void speakCurrentQuestion();
      });
    }

    const endBtn = container.querySelector('#demo-end-btn');
    if (endBtn) {
      endBtn.addEventListener('click', () => {
        focusMonitor.openEndConfirmationModal({
          answeredCount: roundAnswers.length,
          totalQuestions: DEMO_QUESTIONS.length,
          badgeLabel: 'End Free Demo?',
          titleLabel: 'End Free Demo Session Early?',
          confirmLabel: 'Confirm End Demo',
          onConfirmEnd: () => {
            finishDemo('ended_early');
          }
        });
      });
    }

    // Bind Hybrid Mode Toggle Controls
    const btnAuto = container.querySelector('#btn-mode-auto');
    const btnManual = container.querySelector('#btn-mode-manual');
    if (btnAuto) {
      btnAuto.addEventListener('click', () => {
        answerMode = 'auto';
        updateUIState();
        if (interviewState === 'WAITING_FOR_ANSWER') {
          interviewState = 'RECORDING';
          updateUIState();
          startRecording();
        }
      });
    }
    if (btnManual) {
      btnManual.addEventListener('click', async () => {
        answerMode = 'manual';
        updateUIState();
      });
    }

    const demoManualArea = container.querySelector('#demo-manual-input');
    if (demoManualArea) {
      if (manualAnswerBuffer && !demoManualArea.value) {
        demoManualArea.value = manualAnswerBuffer;
      }
      demoManualArea.addEventListener('input', () => {
        manualAnswerBuffer = demoManualArea.value;
        persistDemoRecoverySnapshot();
      });
    }

    const demoEditBtn = container.querySelector('#demo-edit-transcript-btn');
    if (demoEditBtn) {
      demoEditBtn.addEventListener('click', () => {
        const area = container.querySelector('#demo-manual-input');
        const currentSpoken = (liveTranscript || speechEngine.recognizedTranscript || '').trim();
        if (area && currentSpoken) {
          area.value = currentSpoken;
          manualAnswerBuffer = currentSpoken;
          if (typeof area.focus === 'function') area.focus();
        }
      });
    }

    const demoLangSelect = container.querySelector('#demo-speech-lang');
    if (demoLangSelect) {
      demoLangSelect.addEventListener('change', (e) => {
        speechEngine.setRecognitionLang(e.target.value);
      });
    }

    updateUIState();
    if (cameraUnavailable) {
      updateVideoMetrics(demoFaceEngine.handleNoVideoFrame());
    } else if (isMediaStreamLive(videoStream) && demoFaceEngine.state === 'ANALYSIS_READY') {
      updateVideoMetrics(videoAnalysisData);
    } else {
      updateVideoMetrics({ state: 'INITIALIZING', faceDetected: false, facePresencePct: 0 });
    }
    void initWebcam();
  }

  // ──── FINAL REPORT SCREEN ────
  function renderReport() {
    let effectiveAnswers = [...roundAnswers];

    // Targeted coaching tips per question
    const DEFAULT_COACHING_TIPS = [
      "Strong narrative structure. Quantify your team impact with concrete metrics (e.g. 35% speedup) to make your introduction memorable.",
      "Solid technical breadth. Cite an architectural trade-off or high-stakes bug to demonstrate senior-level problem solving.",
      "Compelling value proposition. Link your ownership mindset directly to the company's tech stack and upcoming roadmap."
    ];

    // If the candidate ended early or skipped questions, record them accurately as unattempted (0 score)
    if (effectiveAnswers.length < 3) {
      for (let i = effectiveAnswers.length; i < 3; i++) {
        effectiveAnswers.push({
          question: DEMO_QUESTIONS[i].question,
          category: DEMO_QUESTIONS[i].category,
          answerText: '(No answer submitted / Unattempted)',
          evaluation: {
            overallScore: 0,
            metrics: { correctness: 0, depth: 0, clarity: 0, examples: 0 },
            coachingTips: [{ action: 'Attempt all questions to receive an evaluation. Leaving a question blank results in 0 marks.' }]
          },
          videoAnalysis: {
            illuminationScore: 0,
            framingScore: 0,
            stabilityScore: 0,
            audioPresenceScore: 0,
            cameraActive: false
          }
        });
      }
    }

    const count = effectiveAnswers.length || 1;
    let totalScore = 0, avgCorrectness = 0, avgDepth = 0, avgClarity = 0, avgExamples = 0;
    let avgLighting = 0, avgFraming = 0, avgStability = 0, avgAudio = 0;
    let activeCameraCount = 0;

    effectiveAnswers.forEach(ans => {
      const qScore = typeof ans.evaluation?.overallScore === 'number' ? ans.evaluation.overallScore : 0;
      totalScore += qScore;
      avgCorrectness += typeof ans.evaluation?.metrics?.correctness === 'number' ? ans.evaluation.metrics.correctness : 0;
      avgDepth += typeof ans.evaluation?.metrics?.depth === 'number' ? ans.evaluation.metrics.depth : 0;
      avgClarity += typeof ans.evaluation?.metrics?.clarity === 'number' ? ans.evaluation.metrics.clarity : 0;
      avgExamples += typeof ans.evaluation?.metrics?.examples === 'number' ? ans.evaluation.metrics.examples : 0;

      const va = ans.videoAnalysis || {};
      if (va.cameraActive) {
        activeCameraCount++;
        avgLighting += typeof va.illuminationScore === 'number' ? va.illuminationScore : 0;
        avgFraming += typeof va.framingScore === 'number' ? va.framingScore : 0;
        avgStability += typeof va.stabilityScore === 'number' ? va.stabilityScore : 0;
        avgAudio += typeof va.audioPresenceScore === 'number' ? va.audioPresenceScore : 0;
      }
    });

    const overall = Math.round(totalScore / count);
    const correctness = Math.round(avgCorrectness / count);
    const depth = Math.round(avgDepth / count);
    const clarity = Math.round(avgClarity / count);
    const examples = Math.round(avgExamples / count);

    const proctoring = demoFaceEngine.getSessionSummary();
    const hasAttemptedAnswers = effectiveAnswers.some(ans => ans.answerText && ans.answerText !== '(No answer submitted / Unattempted)');

    const hasValidVideo = Boolean(proctoring.hasValidData && proctoring.presencePct > 0 && proctoring.avgComposure !== null && activeCameraCount > 0);
    const presenceVal = (activeCameraCount > 0 && hasAttemptedAnswers) ? proctoring.presencePct : 0;
    const composureVal = hasValidVideo ? proctoring.avgComposure : null;
    const eyeContactVal = hasValidVideo ? proctoring.avgEyeContact : null;
    const stabilityVal = hasValidVideo ? proctoring.avgStability : null;

    const videoScore = hasValidVideo ? composureVal : null;
    // Standardized Scoring: Content score is the primary overall score. Visual telemetry is separate.
    const combinedScore = !hasAttemptedAnswers ? 0 : overall;

    const scoreColor = combinedScore >= 80 ? '#10b981' : combinedScore >= 60 ? '#f59e0b' : '#ef4444';
    const scoreLabel = !hasAttemptedAnswers ? 'Unattempted / Incomplete' : combinedScore >= 80 ? 'Excellent Performance!' : combinedScore >= 60 ? 'Solid Foundation!' : 'Needs Preparation';

    document.body.classList.remove('interview-no-scroll');
    document.documentElement.classList.remove('interview-no-scroll');

    container.innerHTML = `
      <div class="demo-fade-in-up demo-report-viewport" style="max-width: 1240px; margin: 0 auto; width: 100%; display: flex; flex-direction: column; gap: 0.75rem; padding: 0.75rem 0.5rem 2rem; box-sizing: border-box;">

        <!-- 1. HEADER SECTION -->
        <div style="display: flex; justify-content: space-between; align-items: center; padding: 0.45rem 0.85rem; background: rgba(15, 23, 42, 0.7); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: var(--radius-md); backdrop-filter: blur(8px); flex-shrink: 0; margin-bottom: 0.55rem;">
          <div style="display: flex; align-items: center; gap: 0.75rem;">
            <div style="width: 36px; height: 36px; border-radius: 9px; background: linear-gradient(135deg, #0ea5e9 0%, #6366f1 100%); display: flex; align-items: center; justify-content: center; font-size: 1.25rem; box-shadow: 0 4px 12px rgba(14, 165, 233, 0.35);">
              🎯
            </div>
            <div>
              <h1 style="font-size: 1.35rem; font-weight: 800; color: #fff; line-height: 1.2; margin: 0; letter-spacing: -0.02em;">
                Demo Interview Evaluation Report
              </h1>
              <p style="font-size: 0.8rem; color: var(--text-secondary); margin: 0.15rem 0 0;">
                Evaluated by <strong style="color: #38bdf8;">${sessionInterviewer.name}</strong> • Combined Voice &amp; Video Proctoring Analysis
              </p>
            </div>
          </div>
          <div style="display: flex; align-items: center; gap: 0.65rem;">
            <span style="font-size: 0.72rem; color: var(--text-muted); background: rgba(255,255,255,0.04); padding: 0.25rem 0.65rem; border-radius: 9999px; border: 1px solid rgba(255,255,255,0.08);">
              Free Diagnostic Round
            </span>
            <span class="badge" style="background: ${scoreColor}22; color: ${scoreColor}; border: 1.5px solid ${scoreColor}66; font-size: 0.82rem; padding: 0.32rem 0.95rem; font-weight: 700; border-radius: 9999px; box-shadow: 0 0 16px ${scoreColor}22;">
              ${scoreLabel}
            </span>
          </div>
        </div>

        <!-- 2. COMPOSITE SCORE SNAPSHOT (3 CARDS) -->
        <div style="display: grid; grid-template-columns: 215px 1fr 1fr; gap: 0.75rem; margin-bottom: 0.55rem; flex-shrink: 0;">

          <!-- Overall Composite Score Card -->
          <div class="glass-card" style="padding: 0.75rem 0.9rem; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; border-radius: var(--radius-md); border: 1px solid rgba(255,255,255,0.09);">
            <div style="width: 86px; height: 86px; border-radius: 50%; background: conic-gradient(${scoreColor} 0% ${combinedScore}%, rgba(255,255,255,0.08) ${combinedScore}% 100%); display: flex; align-items: center; justify-content: center; box-shadow: 0 0 20px ${scoreColor}33;">
              <div style="width: 70px; height: 70px; border-radius: 50%; background: var(--bg-card); display: flex; flex-direction: column; align-items: center; justify-content: center;">
                <span style="font-size: 1.75rem; font-weight: 800; color: #fff; line-height: 1;">${combinedScore}</span>
                <span style="font-size: 0.62rem; color: var(--text-muted); line-height: 1; margin-top: 2px;">/ 100</span>
              </div>
            </div>
            <div style="margin-top: 0.4rem; font-weight: 700; color: ${scoreColor}; font-size: 0.85rem; letter-spacing: -0.01em;">${scoreLabel}</div>
            <div style="font-size: 0.66rem; color: var(--text-muted); margin-top: 1px;">Overall Composite Score</div>
          </div>

          <!-- Voice & Verbal Content Card -->
          <div class="glass-card" style="padding: 0.85rem 1.15rem; display: flex; flex-direction: column; justify-content: space-between; border-radius: var(--radius-md); border: 1px solid rgba(255,255,255,0.09);">
            <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 0.45rem;">
              <div style="display: flex; align-items: center; gap: 0.45rem;">
                <span style="font-size: 1.1rem;">🎙️</span>
                <h3 style="font-size: 0.92rem; font-weight: 700; color: #fff; margin: 0;">Voice &amp; Content</h3>
              </div>
              <span class="badge" style="background: rgba(56,189,248,0.15); color: #38bdf8; border: 1px solid rgba(56,189,248,0.3); font-size: 0.88rem; font-weight: 800; padding: 0.18rem 0.6rem;">
                ${overall}%
              </span>
            </div>
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem 0.95rem;">
              ${[
                { label: 'Technical Correctness', val: correctness, color: '#38bdf8' },
                { label: 'Depth & Reasoning', val: depth, color: '#a78bfa' },
                { label: 'Vocal Articulation', val: clarity, color: '#34d399' },
                { label: 'Evidence & Examples', val: examples, color: '#fbbf24' }
              ].map(m => `
                <div>
                  <div style="display: flex; justify-content: space-between; font-size: 0.74rem; margin-bottom: 3px;">
                    <span style="color: var(--text-secondary); text-overflow: ellipsis; overflow: hidden; white-space: nowrap; font-weight: 500;">${m.label}</span>
                    <span style="color: ${m.color}; font-weight: 700; font-family: var(--font-mono); margin-left: 4px;">${m.val}/100</span>
                  </div>
                  <div style="height: 5px; background: rgba(255,255,255,0.08); border-radius: 999px; overflow: hidden;">
                    <div style="width: ${m.val}%; height: 100%; background: ${m.color}; border-radius: 999px; transition: width 0.6s;"></div>
                  </div>
                </div>
              `).join('')}
            </div>
          </div>

          <!-- Video & Proctoring Telemetry Card -->
          <div class="glass-card" style="padding: 0.85rem 1.15rem; display: flex; flex-direction: column; justify-content: space-between; border-radius: var(--radius-md); border: 1px solid rgba(255,255,255,0.09);">
            <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 0.45rem;">
              <div style="display: flex; align-items: center; gap: 0.45rem;">
                <span style="font-size: 1.1rem;">📹</span>
                <h3 style="font-size: 0.92rem; font-weight: 700; color: #fff; margin: 0;">Face Demeanor &amp; Proctoring</h3>
              </div>
              <span class="badge" style="background: rgba(167,139,250,0.15); color: ${hasValidVideo ? '#a78bfa' : '#64748b'}; border: 1px solid rgba(167,139,250,0.3); font-size: 0.88rem; font-weight: 800; padding: 0.18rem 0.6rem;">
                ${hasValidVideo ? `${videoScore}%` : 'Unavailable'}
              </span>
            </div>
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem 0.95rem;">
              ${[
                { label: 'Face In-View Rate', val: presenceVal, color: '#38bdf8', icon: '👤', isPct: true },
                { label: 'Composure & Poise', val: composureVal, color: '#10b981', icon: '👔' },
                { label: 'Eye Contact Alignment', val: eyeContactVal, color: '#a78bfa', icon: '👁️' },
                { label: 'Posture Stability', val: stabilityVal, color: '#fbbf24', icon: '🎥' }
              ].map(m => `
                <div>
                  <div style="display: flex; justify-content: space-between; font-size: 0.74rem; margin-bottom: 3px;">
                    <span style="color: var(--text-secondary); text-overflow: ellipsis; overflow: hidden; white-space: nowrap; font-weight: 500;">${m.icon} ${m.label}</span>
                    <span style="color: ${m.val !== null ? m.color : '#64748b'}; font-weight: 700; font-family: var(--font-mono); margin-left: 4px;">${m.val !== null ? (m.isPct ? `${m.val}%` : `${m.val}/100`) : '—'}</span>
                  </div>
                  <div style="height: 5px; background: rgba(255,255,255,0.08); border-radius: 999px; overflow: hidden;">
                    <div style="width: ${m.val !== null ? m.val : 0}%; height: 100%; background: ${m.val !== null ? m.color : 'transparent'}; border-radius: 999px; transition: width 0.6s;"></div>
                  </div>
                </div>
              `).join('')}
            </div>
          </div>

        </div>

        <!-- 3. QUESTION-BY-QUESTION BREAKDOWN (3 HORIZONTAL CARDS) -->
        <div style="display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; margin-bottom: 0.55rem;">
          <div style="font-size: 0.88rem; font-weight: 700; color: #fff; margin-bottom: 0.4rem; display: flex; justify-content: space-between; align-items: center; flex-shrink: 0; padding: 0 0.25rem;">
            <div style="display: flex; align-items: center; gap: 0.45rem;">
              <span>📋</span>
              <span>Question-by-Question Breakdown (${effectiveAnswers.length} Questions)</span>
            </div>
            <span style="font-size: 0.72rem; color: var(--text-muted); font-weight: 500;">Multi-Pillar Rubric Scoring</span>
          </div>

          <div style="display: grid; grid-template-columns: repeat(${Math.max(1, effectiveAnswers.length)}, 1fr); gap: 0.75rem; flex: 1 1 auto; min-height: 0;">
            ${effectiveAnswers.map((ans, i) => {
              const e = ans.evaluation || { overallScore: 0, metrics: { correctness: 0, depth: 0, clarity: 0, examples: 0 } };
              const borderCol = ['#0ea5e9', '#8b5cf6', '#10b981'][i] || '#0ea5e9';
              
              // Pick personalized coaching tip
              const tipText = (e.coachingTips && e.coachingTips[0]?.action && !e.coachingTips[0].action.includes('cut p99 from'))
                ? e.coachingTips[0].action
                : DEFAULT_COACHING_TIPS[i] || 'Structure past experiences strictly using Situation -> Task -> Action -> Result.';

              const scoreCol = e.overallScore >= 80 ? '#10b981' : e.overallScore >= 60 ? '#f59e0b' : '#ef4444';

              return `
                <div class="glass-card" style="padding: 0.75rem 0.95rem; border-top: 3px solid ${borderCol}; border-radius: var(--radius-md); display: flex; flex-direction: column; justify-content: space-between; min-height: 0; overflow: hidden; background: rgba(15, 23, 42, 0.75); border-left: 1px solid rgba(255,255,255,0.07); border-right: 1px solid rgba(255,255,255,0.07); border-bottom: 1px solid rgba(255,255,255,0.07);">
                  <div>
                    <!-- Question Title & Score Badge -->
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.4rem;">
                      <div style="display: flex; align-items: center; gap: 0.45rem; overflow: hidden; flex: 1; padding-right: 0.5rem;">
                        <span style="width: 22px; height: 22px; border-radius: 6px; background: ${borderCol}22; border: 1px solid ${borderCol}55; display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: 0.72rem; color: ${borderCol}; flex-shrink: 0;">
                          ${i + 1}
                        </span>
                        <span style="font-weight: 700; color: #fff; font-size: 0.84rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${ans.question}">${ans.question}</span>
                      </div>
                      <div style="background: ${scoreCol}18; border: 1px solid ${scoreCol}55; padding: 0.18rem 0.55rem; border-radius: 9999px; display: flex; align-items: baseline; gap: 2px; flex-shrink: 0;">
                        <span style="font-size: 0.95rem; font-weight: 800; color: ${scoreCol}; line-height: 1;">${e.overallScore}</span>
                        <span style="font-size: 0.58rem; color: var(--text-muted); font-weight: 600;">/100</span>
                      </div>
                    </div>

                    <!-- Spoken Transcript Excerpt -->
                    <div style="background: rgba(0,0,0,0.35); border-left: 2.5px solid ${borderCol}; padding: 0.35rem 0.6rem; border-radius: 4px; font-size: 0.74rem; color: #cbd5e1; margin-bottom: 0.45rem; font-style: italic; max-height: 44px; line-height: 1.35; overflow-y: auto;">
                      "${ans.answerText.length > 130 ? ans.answerText.slice(0, 130) + '...' : ans.answerText}"
                    </div>

                    <!-- 4-Pillar Sub-Scores Grid -->
                    <div style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.3rem; margin-bottom: 0.35rem;">
                      ${[
                        { label: 'Correct', val: e.metrics.correctness, col: '#38bdf8' },
                        { label: 'Depth', val: e.metrics.depth, col: '#a78bfa' },
                        { label: 'Clarity', val: e.metrics.clarity, col: '#34d399' },
                        { label: 'Example', val: e.metrics.examples, col: '#fbbf24' }
                      ].map(s => `
                        <div style="text-align: center; padding: 0.25rem 0.15rem; background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.06); border-radius: 6px;">
                          <div style="font-size: 0.92rem; font-weight: 800; color: ${s.col}; line-height: 1.1;">${s.val}</div>
                          <div style="font-size: 0.6rem; color: var(--text-muted); margin-top: 1px; font-weight: 500;">${s.label}</div>
                        </div>
                      `).join('')}
                    </div>
                  </div>

                  <!-- Actionable Coaching Tip -->
                  <div style="border-top: 1px solid rgba(255,255,255,0.07); padding-top: 0.35rem; display: flex; align-items: flex-start; gap: 0.35rem;">
                    <span style="font-size: 0.66rem; color: #38bdf8; font-weight: 800; white-space: nowrap;">💡 TIP:</span>
                    <span style="font-size: 0.72rem; color: var(--text-secondary); line-height: 1.35;">${tipText}</span>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>

        <!-- FOCUS MONITORING SECTION (SEPARATE FROM DEMO SCORE) -->
        <div id="demo-focus-monitoring-mount">
          ${renderFocusMonitoringSectionHtml(
            {
              focusEvents: demoFocusEventsSnapshot,
              focusSummary: fetchedDemoFocusData?.summary || summarizeFocusEventsLocal(demoFocusEventsSnapshot)
            },
            fetchedDemoFocusData
          )}
        </div>

        <!-- 4. HORIZONTAL FULL-SCALE INTERVIEW MASTERY BANNER -->
        <div class="glass-card" style="padding: 0.85rem 1.4rem; border: 1.5px solid rgba(99,102,241,0.45); background: linear-gradient(135deg, rgba(99,102,241,0.15) 0%, rgba(14,165,233,0.1) 100%); flex-shrink: 0; display: flex; flex-direction: column; gap: 0.55rem; border-radius: var(--radius-md); box-shadow: 0 8px 30px -8px rgba(99,102,241,0.25);">
          
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 1.25rem;">
            <!-- Left: Headline & Description -->
            <div style="display: flex; align-items: center; gap: 0.85rem; flex: 1; text-align: left;">
              <div style="font-size: 2rem; flex-shrink: 0;">🚀</div>
              <div>
                <h2 style="font-size: 1.18rem; font-weight: 800; color: #fff; margin: 0 0 0.15rem; letter-spacing: -0.015em;">
                  Ready for Full-Scale Interview Mastery?
                </h2>
                <p style="font-size: 0.8rem; color: var(--text-secondary); margin: 0; line-height: 1.4; max-width: 740px;">
                  Create an account to unlock <strong style="color: #fff;">in-depth rubric breakdowns</strong>, practice across <strong style="color: #fff;">multiple roles</strong> (Full Stack, Data Science, Product, HR), experience <strong style="color: #fff;">adaptive follow-up questions</strong>, and get resume-tailored practice sessions.
                </p>
              </div>
            </div>

            <!-- Right: Action Buttons -->
            <div style="display: flex; flex-direction: column; align-items: center; gap: 0.3rem; flex-shrink: 0;">
              <button type="button" id="demo-signup-btn" class="btn btn-primary" style="background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%); border: none; padding: 0.68rem 2.2rem; border-radius: 9999px; font-weight: 700; font-size: 0.96rem; box-shadow: 0 6px 20px rgba(99,102,241,0.45); display: inline-flex; align-items: center; gap: 0.5rem; cursor: pointer; white-space: nowrap; transition: transform 0.2s, box-shadow 0.2s;">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                  <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"></path>
                  <polyline points="10 17 15 12 10 7"></polyline>
                  <line x1="15" y1="12" x2="3" y2="12"></line>
                </svg>
                Sign In / Register Free
              </button>
              <button type="button" id="demo-home-btn" style="background: none; border: none; color: var(--text-muted); font-size: 0.8rem; cursor: pointer; text-decoration: underline; padding: 0.15rem;">
                ← Back to Main Home
              </button>
            </div>
          </div>

          <!-- Bottom: 5 Horizontal Features Strip -->
          <div style="display: flex; justify-content: space-between; align-items: center; border-top: 1px solid rgba(255,255,255,0.08); padding-top: 0.45rem; gap: 0.5rem;">
            ${[
              { icon: '🎭', label: '10+ Specialized Roles' },
              { icon: '📊', label: 'Human-Calibrated Rubrics' },
              { icon: '📹', label: 'Proctor Video Telemetry' },
              { icon: '🎯', label: 'Adaptive Follow-Ups' },
              { icon: '📈', label: 'Progress Tracking' }
            ].map(f => `
              <div style="display: inline-flex; align-items: center; gap: 0.4rem; font-size: 0.76rem; color: var(--text-secondary); font-weight: 600; background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.06); padding: 0.24rem 0.65rem; border-radius: 9999px;">
                <span style="font-size: 0.95rem;">${f.icon}</span>
                <span>${f.label}</span>
              </div>
            `).join('')}
          </div>

        </div>

      </div>
    `;

    container.querySelector('#demo-signup-btn')?.addEventListener('click', () => {
      document.body.classList.remove('interview-no-scroll');
      document.documentElement.classList.remove('interview-no-scroll');
      if (onSignUp) onSignUp();
    });

    container.querySelector('#demo-home-btn')?.addEventListener('click', () => {
      document.body.classList.remove('interview-no-scroll');
      document.documentElement.classList.remove('interview-no-scroll');
      if (onGoHome) onGoHome();
    });
  }

  // ──── BOOT ────
  sessionState.cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    focusMonitor.stop();
    speechEngine.stopSpeaking();
    speechEngine.reset();
    if (introSpeechTimer) {
      clearTimeout(introSpeechTimer);
      introSpeechTimer = null;
    }
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
    if (avatarController) avatarController.destroy();
    stopWebcam();
  };
  sessionState.focusMonitor = focusMonitor;

  if (phase === 'report') {
    if (onPhaseChange) onPhaseChange('report', sessionState);
    renderReport();
    if (demoSessionId && demoToken) {
      void fetchDemoFocusEvents(demoSessionId, demoToken, {
        fetchFn: options?.fetchFn || globalThis?.fetch
      }).then((res) => {
        if (!res?.success) return;
        fetchedDemoFocusData = res;
        demoFocusEventsSnapshot = Array.isArray(res.events) ? res.events : demoFocusEventsSnapshot;
        const mount = container.querySelector('#demo-focus-monitoring-mount');
        if (mount) {
          mount.innerHTML = renderFocusMonitoringSectionHtml(
            { focusEvents: demoFocusEventsSnapshot, focusSummary: res.summary },
            fetchedDemoFocusData
          );
        }
      });
    }
  } else if (phase === 'interview') {
    if (liveTranscript) {
      speechEngine.recognizedTranscript = liveTranscript;
      speechEngine.rawTranscript = liveRawTranscript || liveTranscript;
    }
    focusMonitor.start();
    if (onPhaseChange) onPhaseChange('interview', sessionState);
    if (options?._recoveryState) {
      interviewState = 'WAITING_FOR_ANSWER';
      sessionState.interviewState = 'WAITING_FOR_ANSWER';
      needsGestureResume = true;
    }
    renderInterviewUI();
    updateUIState();
    if (options?._recoveryState) {
      startTimer();
      // Validate recovered demo session on backend without auto-triggering blocked audio playback.
      if (demoSessionId && demoToken) {
        void fetchDemoFocusEvents(demoSessionId, demoToken, {
          fetchFn: options?.fetchFn || globalThis?.fetch
        }).then((res) => {
          if (cleanedUp || isFinishing) return;
          if (res?.terminal) {
            clearPendingFocusQueue({ userId: 'demo_guest', sessionMode: 'demo', interviewId: demoSessionId });
            demoSessionId = null;
            demoToken = null;
            sessionState.demoSessionId = null;
            sessionState.demoToken = null;
            focusMonitor.setSessionCredentials({ nextInterviewId: null, nextDemoToken: null });
            persistDemoRecoverySnapshot();
          }
        });
      }
    }
  } else {
    if (onPhaseChange) onPhaseChange('intro', sessionState);
    renderIntro();
  }

  return sessionState;
}
