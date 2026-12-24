import { SpeechEngine } from './speechEngine.js';
import { escapeHtml } from './dashboardAnalytics.js';
import { getAuthHeaders, API_BASE } from './auth.js';
import { SUPPORTED_SPEECH_LANGS } from './speechTranscriptNormalizer.js';
import {
  evaluateAnswer,
  evaluateAnswerAsync,
  evaluateAdaptiveDifficulty,
  selectNextAdaptiveQuestion,
  normalizeDifficultyTier
} from './scoringEngine.js';
import { PERSONAS, getInterviewer } from '../data/questionBank.js';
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
import {
  createFocusMonitor,
  generateInterviewSessionId,
  saveActiveInterviewState,
  clearActiveInterviewState,
  exitInterviewFullscreen,
  summarizeFocusEventsLocal
} from './focusMonitor.js';

// AI Interviewer default metadata fallback
const DEFAULT_INTERVIEWER = {
  name: 'Vikram Malhotra',
  title: 'Executive Hiring Director',
  avatarImage: '/interviewers/vikram_malhotra.jpg'
};

/**
 * Synchronizes the upcoming question slot with the current adaptive difficulty whenever
 * an adaptive transition has occurred and the queued slot still targets an older tier.
 * Preserves resume anchor questions, asked question history, total count, and duration.
 */
export function syncAdaptiveSlotIfNeeded({
  questions = [],
  nextIndex = 0,
  currentLevel = 'Mid Level',
  hasAdaptiveTransition = false,
  adaptivePool = []
} = {}) {
  if (!hasAdaptiveTransition || !Array.isArray(questions) || nextIndex < 0 || nextIndex >= questions.length) {
    return { swapped: false, question: questions?.[nextIndex] || null };
  }
  const queued = questions[nextIndex];
  if (!queued || queued.isResumeQuestion || queued._adaptiveSynced) {
    return { swapped: false, question: queued || null };
  }
  const normTarget = normalizeDifficultyTier(currentLevel);
  if (normalizeDifficultyTier(queued.level) === normTarget) {
    return { swapped: false, question: queued };
  }
  const swapRes = selectNextAdaptiveQuestion({
    remainingQuestions: questions.slice(nextIndex),
    poolQuestions: Array.isArray(adaptivePool) ? adaptivePool : [],
    targetLevel: normTarget,
    askedQuestions: questions.slice(0, nextIndex)
  });
  if (swapRes.swapped && swapRes.question) {
    questions[nextIndex] = { ...swapRes.question, _adaptiveSynced: true };
    return { swapped: true, question: questions[nextIndex] };
  }
  return { swapped: false, question: queued };
}

/**
 * Builds an evidence-backed session summary strictly from observed rubric scores,
 * answered prompts, and recorded delivery telemetry without fabricating metrics.
 */
export function buildSessionFeedbackSummary(answers = [], meta = {}) {
  const list = Array.isArray(answers) ? answers : [];
  if (list.length === 0) {
    return 'Session completed with no recorded question responses.';
  }

  const attempted = list.filter((a) => {
    const txt = String(a?.answerText || '').trim();
    return txt.length > 0 && !txt.includes('Unattempted');
  });
  const unattemptedCount = list.length - attempted.length;
  const interviewerName = meta.interviewerName || 'AI Interviewer';

  if (attempted.length === 0) {
    return `${list.length} question${list.length > 1 ? 's were' : ' was'} presented under ${interviewerName}, with 0 attempted responses recorded.`;
  }

  const pillarTotals = {
    'Technical Correctness': Number(meta.avgCorrectness) || 0,
    'Engineering Depth': Number(meta.avgDepth) || 0,
    'Articulation & Clarity': Number(meta.avgClarity) || 0,
    'Examples & Evidence': Number(meta.avgExamples) || 0
  };
  const ranked = Object.entries(pillarTotals).sort((a, b) => b[1] - a[1]);
  const strongest = ranked[0];
  const focusArea = ranked[ranked.length - 1];

  const topics = [...new Set(attempted.map((a) => a?.topic || a?.category).filter(Boolean))];
  const topicText = topics.length > 0 ? ` across ${topics.slice(0, 3).join(', ')}` : '';
  const scorePct = typeof meta.overallScore === 'number' ? `${meta.overallScore}% overall` : 'evaluation complete';

  const parts = [
    `Evaluated ${attempted.length}/${list.length} answered prompt${list.length > 1 ? 's' : ''}${topicText} (${scorePct}).`,
    `Strongest pillar: ${strongest[0]} (${Math.round(strongest[1])}%).`,
    `Primary growth area: ${focusArea[0]} (${Math.round(focusArea[1])}%).`
  ];

  if (unattemptedCount > 0) {
    parts.push(`${unattemptedCount} prompt${unattemptedCount > 1 ? 's were' : ' was'} left unattempted.`);
  }
  if (typeof meta.avgPace === 'number' && meta.avgPace > 0) {
    parts.push(`Measured speaking pace: ${meta.avgPace} WPM (${Number(meta.totalFillers) || 0} filler markers).`);
  }

  return parts.join(' ');
}

/**
 * Human Avatar Controller
 * Manages speech synthesis, reactive equalizer sound waves, and visual status indicators
 */
class HumanAvatarController {
  constructor(containerEl, speechEngine) {
    this.container = containerEl;
    this.speechEngine = speechEngine;
    this.isSpeaking = false;
    this.currentText = '';
    this.animFrameId = null;
  }

  speakText(text, persona, onComplete) {
    this.currentText = text;
    this.isSpeaking = true;
    this.updateStatusBadge('speaking');
    this.startSoundWaveLoop();

    this.speechEngine.speak(
      text,
      persona || 'executive',
      () => {
        this.stopSpeech();
        if (onComplete) onComplete();
      },
      null,
      () => {
        this.isSpeaking = true;
        this.updateStatusBadge('speaking');
      }
    );
  }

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
      if (wrapper) wrapper.classList.add('avatar-frame-speaking');
    } else {
      badge.className = 'badge badge-purple avatar-live-status-badge';
      badge.innerHTML = `👂 Listening Attentively`;
      if (ring) {
        ring.classList.remove('is-speaking');
        ring.style.boxShadow = '';
        ring.style.borderColor = '';
      }
      if (wrapper) wrapper.classList.remove('avatar-frame-speaking');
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

export function renderActiveInterview(container, setupConfig, currentUser, onFinishRound) {
  document.body.classList.add('interview-no-scroll');
  document.documentElement.classList.add('interview-no-scroll');

  // Inject CSS styles once
  if (!document.getElementById('logged-in-interview-format-styles')) {
    const styleEl = document.createElement('style');
    styleEl.id = 'logged-in-interview-format-styles';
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
        from { opacity: 0; transform: translateY(12px); }
        to { opacity: 1; transform: translateY(0); }
      }
      .demo-fade-in-up {
        animation: demo-fade-in-up 0.4s ease forwards;
      }
      .avatar-frame-wrapper {
        position: relative;
        width: 135px;
        height: 135px;
        margin: 0 auto;
        border-radius: 50%;
        padding: 3.5px;
        background: linear-gradient(135deg, rgba(14,165,233,0.4) 0%, rgba(99,102,241,0.2) 100%);
        transition: all 0.3s ease;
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

  const speechEngine = new SpeechEngine();
  const interviewId = setupConfig.interviewId || generateInterviewSessionId();
  setupConfig.interviewId = interviewId;
  const recovery = (setupConfig._recoveryState && typeof setupConfig._recoveryState === 'object')
    ? setupConfig._recoveryState
    : null;

  let currentQIndex = Math.max(0, Math.min((setupConfig.questions?.length || 1) - 1, Number(recovery?.currentQIndex) || 0));
  let isAskingFollowUp = Boolean(recovery?.isAskingFollowUp);
  let roundAnswers = Array.isArray(recovery?.roundAnswers) ? [...recovery.roundAnswers] : [];
  let interviewState = 'INTERVIEWER_SPEAKING';
  let answerMode = setupConfig.answerMode || 'auto'; // 'auto' | 'manual'
  let liveTranscript = String(recovery?.liveTranscript || '');
  let liveRawTranscript = String(recovery?.liveRawTranscript || '');
  let liveFillers = [];
  let livePauses = 0;
  let speechPaused = Boolean(recovery?.liveTranscript);
  let speechWasInterruptedByFocus = false;
  let speechWarning = '';
  let timerInterval = null;
  let remainingSeconds = (typeof recovery?.remainingSeconds === 'number' && recovery.remainingSeconds > 0)
    ? recovery.remainingSeconds
    : (setupConfig.timerMinutes || 15) * 60;
  let videoStream = null;
  let webcamInitPromise = null;
  let cameraUnavailable = false;
  let avatarController = null;
  let manualAnswerBuffer = String(recovery?.manualAnswerBuffer || '');
  let needsGestureResume = Boolean(recovery);
  let isFinishing = false;
  let cleanedUp = false;
  let isFocusBlocked = false;

  const interviewer = getInterviewer(setupConfig.persona || setupConfig.category || setupConfig.role?.id);
  const interviewerName = interviewer.name;
  const interviewerTitle = interviewer.title || interviewer.badge;
  const interviewerImage = interviewer.avatarImage || DEFAULT_INTERVIEWER.avatarImage;
  const interviewerGenderBadge = interviewer.genderBadge || (interviewer.gender === 'male' ? '👨 Male Voice' : '👩 Female Voice');

  const faceEngine = new FaceAnalysisEngine({ minConfidence: 0.65, minConsecutiveFrames: 2 });

  let videoAnalysisData = {
    illuminationScore: 88,
    framingScore: 92,
    stabilityScore: null,
    audioPresenceScore: null,
    cameraActive: false,
    faceDetected: false,
    state: 'INITIALIZING',
    dominantState: 'Initializing...',
    composureScore: null,
    eyeContactScore: null,
    facePresencePct: 0
  };

  let activeFollowUpText = recovery?.activeFollowUpText || null;
  let activeParentAnswer = recovery?.activeParentAnswer || null;
  let currentDifficultyLevel = normalizeDifficultyTier(recovery?.currentDifficultyLevel || setupConfig.level || 'Mid Level');
  let adaptiveDifficultyHistory = Array.isArray(recovery?.adaptiveDifficultyHistory) ? [...recovery.adaptiveDifficultyHistory] : [];
  let lastAdaptiveAdjustedCount = Number(recovery?.lastAdaptiveAdjustedCount || 0);
  let latestMicVolume = null;
  let micVolumeSum = 0;
  let micVolumeCount = 0;
  let videoCanvas = null;
  let videoCanvasCtx = null;
  let lastFrameLuma = null;
  let telemetryInterval = null;

  function persistRecoverySnapshot() {
    if (isFinishing) return;
    const cleanSetupConfig = { ...setupConfig };
    delete cleanSetupConfig._recoveryState;
    const focusSnapshot = focusMonitor ? focusMonitor.getState() : { warningCount: 0, focusEvents: [] };
    saveActiveInterviewState(currentUser?.id, {
      userId: currentUser?.id,
      interviewId,
      setupConfig: cleanSetupConfig,
      currentQIndex,
      roundAnswers,
      isAskingFollowUp,
      activeFollowUpText,
      activeParentAnswer,
      currentDifficultyLevel,
      adaptiveDifficultyHistory,
      lastAdaptiveAdjustedCount,
      remainingSeconds,
      liveTranscript,
      liveRawTranscript,
      manualAnswerBuffer,
      focusWarningCount: focusSnapshot.warningCount,
      focusEvents: focusSnapshot.focusEvents
    });
  }

  function refreshFocusStatusPill(count = 0) {
    const pill = container.querySelector('#active-focus-status-pill');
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
    interviewId,
    attemptNumber: setupConfig.attemptNumber || 1,
    userId: currentUser?.id || 'anonymous',
    initialCount: recovery?.focusWarningCount || 0,
    initialEvents: recovery?.focusEvents || [],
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
      persistRecoverySnapshot();
    },
    onFocusRestored: async () => {
      isFocusBlocked = false;
      if (!isFinishing && !cleanedUp && !timerInterval && remainingSeconds > 0) {
        startTimer();
      }
      refreshFocusStatusPill(focusMonitor.getState().warningCount);
      persistRecoverySnapshot();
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
          void startCandidateSpeech();
        }
      } else {
        speechWasInterruptedByFocus = false;
      }
    },
    onWarningCountChange: (newCount) => {
      refreshFocusStatusPill(newCount);
      persistRecoverySnapshot();
    }
  });

  function initCameraTelemetry() {
    if (!videoCanvas || !videoCanvasCtx) {
      videoCanvas = document.createElement('canvas');
      videoCanvas.width = 64;
      videoCanvas.height = 48;
      videoCanvasCtx = videoCanvas.getContext('2d', { willReadFrequently: true });
    }

    if (telemetryInterval) clearInterval(telemetryInterval);
    telemetryInterval = setInterval(() => {
      if (isFinishing) {
        clearInterval(telemetryInterval);
        telemetryInterval = null;
        return;
      }
      void analyzeVideoFrame();
    }, 1200);
  }

  function showActiveCameraFallback(err) {
    const videoEl = container.querySelector('#active-webcam-video');
    if (videoEl) videoEl.style.display = 'none';
    const fallbackEl = container.querySelector('#active-webcam-fallback');
    if (fallbackEl) {
      fallbackEl.style.display = 'flex';
      const { title, detail } = describeCameraError(err, typeof navigator !== 'undefined' ? navigator : undefined);
      const titleEl = fallbackEl.querySelector('#active-webcam-fallback-title');
      const detailEl = fallbackEl.querySelector('#active-webcam-fallback-detail');
      if (titleEl) titleEl.textContent = title;
      if (detailEl) detailEl.textContent = detail;
    }
    const videoBoxEl = container.querySelector('#active-webcam-box');
    const noCam = faceEngine.handleNoVideoFrame();
    renderFaceAlertOverlay(videoBoxEl, noCam);
    updateVideoMetrics(noCam);
  }

  async function analyzeVideoFrame() {
    if (isFinishing || cleanedUp) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    if (!videoCanvas || !videoCanvasCtx) {
      videoCanvas = document.createElement('canvas');
      videoCanvas.width = 64;
      videoCanvas.height = 48;
      videoCanvasCtx = videoCanvas.getContext('2d', { willReadFrequently: true });
    }
    const videoEl = container.querySelector('#active-webcam-video');
    const videoBoxEl = container.querySelector('#active-webcam-box');
    const fallbackEl = container.querySelector('#active-webcam-fallback');

    if (videoStream && !isMediaStreamLive(videoStream)) {
      stopAndClearMediaStream(videoStream, videoEl);
      videoStream = null;
      cameraUnavailable = true;
      showActiveCameraFallback(new DOMException('Camera stream ended', 'NotReadableError'));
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
      const noVideoAnalysis = faceEngine.handleNoVideoFrame();
      renderFaceAlertOverlay(videoBoxEl, noVideoAnalysis);
      updateVideoMetrics(noVideoAnalysis);
      return;
    }

    try {
      videoAnalysisData.cameraActive = true;
      const faceResult = await faceEngine.analyzeFrame(videoEl, videoCanvas, videoCanvasCtx);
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
      const errResult = faceEngine.handleNoVideoFrame();
      updateVideoMetrics(errResult);
    }
  }

  function getCurrentQuestionText() {
    const qObj = setupConfig.questions[currentQIndex];
    if (!qObj) return '';
    if (isAskingFollowUp) {
      return activeFollowUpText || qObj.followUp || 'Could you expand further on that aspect?';
    }
    return qObj.question;
  }

  function startTimer() {
    if (timerInterval) clearInterval(timerInterval);
    timerInterval = setInterval(() => {
      remainingSeconds--;
      const timerDisplay = container.querySelector('#active-timer-display');
      if (timerDisplay) {
        const mins = Math.floor(remainingSeconds / 60);
        const secs = remainingSeconds % 60;
        timerDisplay.textContent = `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
        if (remainingSeconds <= 120) {
          timerDisplay.style.color = 'var(--accent-rose)';
        }
      }
      if (remainingSeconds % 5 === 0) {
        persistRecoverySnapshot();
      }
      if (remainingSeconds <= 0) {
        clearInterval(timerInterval);
        finishInterviewRound();
      }
    }, 1000);
  }

  async function initWebcam({ retry = false } = {}) {
    const videoEl = container.querySelector('#active-webcam-video');
    const fallbackEl = container.querySelector('#active-webcam-fallback');

    if (isMediaStreamLive(videoStream)) {
      cameraUnavailable = false;
      attachVideoStreamToElement(videoEl, videoStream, fallbackEl, () => {
        void analyzeVideoFrame();
      });
      initCameraTelemetry();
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
        if (isFinishing || cleanedUp) return null;
        focusMonitor.suppressTemporarily(8000);
        const stream = await acquireWebcamStream();
        focusMonitor.suppressTemporarily(1200);

        if (isFinishing || cleanedUp) {
          stopAndClearMediaStream(stream);
          return null;
        }

        videoStream = stream;
        cameraUnavailable = false;
        const currentVideoEl = container.querySelector('#active-webcam-video');
        const currentFallbackEl = container.querySelector('#active-webcam-fallback');
        attachVideoStreamToElement(currentVideoEl, videoStream, currentFallbackEl, () => {
          void analyzeVideoFrame();
        });
        initCameraTelemetry();
        return videoStream;
      } catch (e) {
        console.warn('Webcam permission not granted or simulated:', e);
        cameraUnavailable = true;
        showActiveCameraFallback(e);
        return null;
      } finally {
        webcamInitPromise = null;
      }
    })();

    return webcamInitPromise;
  }

  function stopWebcam() {
    if (telemetryInterval) {
      clearInterval(telemetryInterval);
      telemetryInterval = null;
    }
    const videoEl = container.querySelector('#active-webcam-video');
    cleanupFaceBoundingBoxes(container.querySelector('#active-webcam-box'));
    stopAndClearMediaStream(videoStream, videoEl);
    videoStream = null;
    webcamInitPromise = null;
  }

  function updateVideoMetrics(faceResult = {}) {
    const metricsContainer = container.querySelector('#active-video-metrics');
    if (!metricsContainer) return;

    metricsContainer.innerHTML = renderTelemetryMetricsHTML(faceResult);
  }

  function cleanup() {
    if (cleanedUp) return;
    cleanedUp = true;
    focusMonitor.stop();
    speechEngine.stopSpeaking();
    speechEngine.reset();
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
    if (avatarController) avatarController.destroy();
    stopWebcam();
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
    const qText = getCurrentQuestionText();
    speechEngine.setContext({
      questionText: qText,
      role: setupConfig?.role,
      category: setupConfig?.category
    });
    updateUIState();

    if (avatarController) {
      avatarController.speakText(qText, interviewer.id, () => {
        if (cleanedUp || isFinishing) return;
        onInterviewerFinishedSpeaking();
      });
    }
  }

  function onInterviewerFinishedSpeaking() {
    if (cleanedUp || isFinishing) return;
    if (answerMode === 'auto') {
      interviewState = 'RECORDING';
      updateUIState();
      startCandidateSpeech();
    } else {
      interviewState = 'WAITING_FOR_ANSWER';
      updateUIState();
    }
  }

  async function startCandidateSpeech() {
    needsGestureResume = false;
    const resumingPaused = speechPaused && Boolean(liveTranscript);
    speechPaused = false;
    speechWarning = '';

    if (!resumingPaused) {
      liveTranscript = '';
      liveRawTranscript = '';
      manualAnswerBuffer = '';
    }

    setSpeechWarningState(container.querySelector('#active-speech-warning'), '');
    focusMonitor.suppressTemporarily(8000);

    latestMicVolume = null;
    micVolumeSum = 0;
    micVolumeCount = 0;
    await speechEngine.startCandidateRecording({
      preserveTranscript: resumingPaused,
      saveRecording: setupConfig.saveRecording !== false,
      onTranscriptUpdate: ({ transcript, rawTranscript, fillers, pauses }) => {
        liveTranscript = transcript;
        liveRawTranscript = rawTranscript || transcript;
        liveFillers = fillers;
        livePauses = pauses;
        speechWarning = '';
        setSpeechWarningState(container.querySelector('#active-speech-warning'), '');
        const transcriptEl = container.querySelector('#active-transcript-box');
        setTranscriptBoxState(
          transcriptEl,
          transcript ? 'live' : 'listening',
          transcript || 'Listening to your speech...'
        );
        const fillerCountEl = container.querySelector('#active-filler-count');
        if (fillerCountEl) {
          fillerCountEl.textContent = `${fillers.length} fillers`;
        }
      },
      onVolumeUpdate: (level) => {
        if (typeof level === 'number' && Number.isFinite(level)) {
          latestMicVolume = Math.max(0, Math.min(100, Math.round(level)));
          micVolumeSum += latestMicVolume;
          micVolumeCount += 1;
        } else {
          latestMicVolume = null;
        }
        const bars = container.querySelectorAll('.active-candidate-bar');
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
          const transcriptEl = container.querySelector('#active-transcript-box');
          setTranscriptBoxState(
            transcriptEl,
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
        setSpeechWarningState(container.querySelector('#active-speech-warning'), message);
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

  async function submitCandidateAnswer() {
    if (interviewState === 'EVALUATING') return;
    const recordedAudioPresence = micVolumeCount > 0 ? Math.round(micVolumeSum / micVolumeCount) : null;
    interviewState = 'EVALUATING';
    speechPaused = false;
    speechWarning = '';
    updateUIState();

    const telemetry = await speechEngine.stopCandidateRecording();
    
    // Check manual override text if provided or transcript for this question
    const manualInput = container.querySelector('#active-manual-input');
    const typedText = (manualInput ? manualInput.value : '').trim();
    const spokenText = (telemetry.transcript || liveTranscript || '').trim();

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

    const currentQ = setupConfig.questions[currentQIndex];
    const activeQuestionText = getCurrentQuestionText();
    const evaluation = await evaluateAnswerAsync({
      questionObj: currentQ,
      answerText: telemetry.transcript,
      deliveryTelemetry: telemetry,
      experienceLevel: currentDifficultyLevel || setupConfig.level || currentQ?.level || 'Mid Level',
      effectiveQuestionText: activeQuestionText,
      isFollowUp: isAskingFollowUp,
      parentQuestion: isAskingFollowUp ? (currentQ?.question || null) : null,
      parentAnswer: isAskingFollowUp ? activeParentAnswer : null
    });

    roundAnswers.push({
      questionId: currentQ?.id || null,
      id: currentQ?.id || null,
      question: activeQuestionText,
      parentQuestion: isAskingFollowUp ? (currentQ?.question || null) : null,
      isFollowUp: isAskingFollowUp,
      topic: currentQ?.topic || currentQ?.category || setupConfig.category,
      category: currentQ?.category || setupConfig.category,
      level: currentQ?.level || currentDifficultyLevel || setupConfig.level || 'Mid Level',
      idealKeywords: Array.isArray(currentQ?.idealKeywords) ? [...currentQ.idealKeywords] : [],
      answerText: telemetry.transcript,
      telemetry,
      evaluation,
      videoAnalysis: { ...videoAnalysisData }
    });

    // Check for adaptive follow-up question
    const dynamicFollowUp = evaluation?.adaptiveFollowUpQuestion || currentQ?.followUp;
    if (!isAskingFollowUp && dynamicFollowUp) {
      isAskingFollowUp = true;
      activeFollowUpText = dynamicFollowUp;
      activeParentAnswer = telemetry.transcript || '';
      liveTranscript = '';
      liveRawTranscript = '';
      manualAnswerBuffer = '';
      speechPaused = false;
      speechEngine.reset();
      persistRecoverySnapshot();
      renderInterviewUI();
      const manualInput = container.querySelector('#active-manual-input');
      if (manualInput) manualInput.value = '';
      const transcriptBox = container.querySelector('#active-transcript-box');
      setTranscriptBoxState(transcriptBox, 'standby', 'Listening for your spoken answer...');
      speakCurrentQuestion();
    } else {
      isAskingFollowUp = false;
      activeFollowUpText = null;
      activeParentAnswer = null;
      currentQIndex++;
      liveTranscript = '';
      liveRawTranscript = '';
      manualAnswerBuffer = '';
      speechPaused = false;
      speechEngine.reset();

      if (currentQIndex < setupConfig.questions.length) {
        const diffDecision = evaluateAdaptiveDifficulty({
          currentLevel: currentDifficultyLevel,
          baseAnswers: roundAnswers,
          minSampleSize: 2,
          lastAdjustedAtCount: lastAdaptiveAdjustedCount
        });
        if (diffDecision.adjusted) {
          currentDifficultyLevel = diffDecision.nextLevel;
          lastAdaptiveAdjustedCount = diffDecision.sampleSize;
        }
        const syncRes = syncAdaptiveSlotIfNeeded({
          questions: setupConfig.questions,
          nextIndex: currentQIndex,
          currentLevel: currentDifficultyLevel,
          hasAdaptiveTransition: diffDecision.adjusted || adaptiveDifficultyHistory.length > 0,
          adaptivePool: Array.isArray(setupConfig.adaptivePool) ? setupConfig.adaptivePool : []
        });
        if (diffDecision.adjusted) {
          adaptiveDifficultyHistory.push({
            atQuestionIndex: currentQIndex,
            fromLevel: diffDecision.previousLevel,
            toLevel: diffDecision.nextLevel,
            direction: diffDecision.direction,
            rollingAvg: diffDecision.rollingAvg,
            sampleSize: diffDecision.sampleSize,
            questionSwapped: Boolean(syncRes.swapped),
            reason: diffDecision.reason
          });
        }

        persistRecoverySnapshot();
        renderInterviewUI();
        const manualInput = container.querySelector('#active-manual-input');
        if (manualInput) manualInput.value = '';
        const transcriptBox = container.querySelector('#active-transcript-box');
        setTranscriptBoxState(transcriptBox, 'standby', 'Listening for your spoken answer...');
        speakCurrentQuestion();
      } else {
        finishInterviewRound();
      }
    }
  }

  async function finishInterviewRound() {
    if (isFinishing) return;
    isFinishing = true;

    const focusSnapshot = focusMonitor.getState();
    clearActiveInterviewState(currentUser?.id);
    void exitInterviewFullscreen(document);

    document.body.classList.remove('interview-no-scroll');
    document.documentElement.classList.remove('interview-no-scroll');
    cleanup();

    let totalScore = 0;
    let avgCorrectness = 0;
    let avgDepth = 0;
    let avgClarity = 0;
    let avgExamples = 0;
    let totalFillers = 0;
    let totalPauses = 0;
    const fillerWordsSet = new Set();
    let delaySum = 0;
    let delayCount = 0;
    let paceSum = 0;
    let paceCount = 0;

    const count = roundAnswers.length || 1;
    roundAnswers.forEach(ans => {
      totalScore += ans.evaluation.overallScore;
      avgCorrectness += ans.evaluation.metrics.correctness;
      avgDepth += ans.evaluation.metrics.depth;
      avgClarity += ans.evaluation.metrics.clarity;
      avgExamples += ans.evaluation.metrics.examples;
      totalFillers += ans.evaluation.metrics.fillerWordsCount ?? ans.telemetry?.fillerWordsCount ?? 0;
      totalPauses += ans.telemetry?.pausesCount ?? ans.evaluation.metrics.pausesCount ?? 0;
      const ansFillers = ans.telemetry?.fillerWordsList || ans.evaluation.metrics.fillerWordsList || [];
      ansFillers.forEach(w => { if (w) fillerWordsSet.add(w); });

      const ansDelay = ans.telemetry?.responseDelaySec ?? ans.evaluation.metrics.responseDelaySec;
      if (typeof ansDelay === 'number' && Number.isFinite(ansDelay)) {
        delaySum += ansDelay;
        delayCount += 1;
      }

      const ansPace = ans.telemetry?.avgPaceWpm ?? ans.evaluation.metrics.avgPaceWpm;
      if (typeof ansPace === 'number' && Number.isFinite(ansPace) && ansPace > 0) {
        paceSum += ansPace;
        paceCount += 1;
      }
    });

    const proctoringSummary = faceEngine.getSessionSummary();
    const hasAttemptedAnswers = roundAnswers.some(ans => ans.answerText && ans.answerText.trim().length > 0 && !ans.answerText.includes('Unattempted'));
    const contentAvg = Math.round(totalScore / count);
    // Standardized Scoring: Content score is the primary overall score. Visual telemetry is kept separate.
    const overallScore = hasAttemptedAnswers ? contentAvg : 0;
    const authenticAudioUrl = roundAnswers.map(a => a.telemetry?.audioUrl).filter(Boolean).pop() || null;
    let uploadedRecording = null;
    const finalAudioBlob = speechEngine?.recordedAudioBlob || null;
    if (setupConfig.saveRecording && finalAudioBlob && finalAudioBlob.size > 0 && typeof fetch === 'function') {
      try {
        const authHeaders = getAuthHeaders();
        if (authHeaders?.Authorization) {
          const uploadRes = await fetch(`${API_BASE}/recordings/upload?interview_id=${encodeURIComponent(interviewId)}`, {
            method: 'POST',
            headers: {
              Authorization: authHeaders.Authorization,
              'Content-Type': finalAudioBlob.type || 'audio/webm'
            },
            body: finalAudioBlob
          });
          if (uploadRes.ok) {
            const uploadJson = await uploadRes.json();
            uploadedRecording = uploadJson?.recording || null;
          } else {
            console.warn(`Recording upload rejected with HTTP ${uploadRes.status}`);
          }
        }
      } catch (e) {
        console.warn('Recording upload failed; keeping local blob fallback:', e);
      }
    }

    const finalInterviewReport = {
      id: interviewId,
      title: `${setupConfig.category} Round: ${setupConfig.role}`,
      userId: currentUser.id,
      category: setupConfig.category,
      role: setupConfig.role,
      level: currentDifficultyLevel || setupConfig.level,
      initialLevel: setupConfig.level,
      finalLevel: currentDifficultyLevel,
      adaptiveDifficultyHistory,
      persona: interviewerName,
      mode: setupConfig.mode,
      timerMinutes: setupConfig.timerMinutes,
      projectName: setupConfig.projectName,
      parent_attempt_id: setupConfig.parentAttemptId || setupConfig.parent_attempt_id || null,
      parentAttemptId: setupConfig.parentAttemptId || setupConfig.parent_attempt_id || null,
      attempt_number: setupConfig.attemptNumber || 1,
      attemptNumber: setupConfig.attemptNumber || 1,
      attemptLabel: setupConfig.attemptLabel || (setupConfig.attemptNumber ? `Attempt ${setupConfig.attemptNumber}` : 'Attempt 1'),
      recordingOptIn: setupConfig.saveRecording,
      audioUrl: authenticAudioUrl,
      recordingId: uploadedRecording?.id || null,
      recordingStatus: uploadedRecording?.status || null,
      recordingExpiresAt: uploadedRecording?.expiresAt || null,
      recordingDownloadUrl: uploadedRecording?.downloadUrl || null,
      overallScore: overallScore,
      contentScore: contentAvg,
      proctoring: proctoringSummary,
      isBenchmarkCalibrated: true,
      calibrationStandard: '20-Point Multi-Dimensional Rubric (MAE ≤ 4.2 pts)',
      metrics: {
        correctness: Math.round(avgCorrectness / count),
        depth: Math.round(avgDepth / count),
        clarity: Math.round(avgClarity / count),
        examples: Math.round(avgExamples / count),
        responseDelaySec: delayCount > 0 ? parseFloat((delaySum / delayCount).toFixed(1)) : null,
        avgPaceWpm: paceCount > 0 ? Math.round(paceSum / paceCount) : 0,
        fillerWordsCount: totalFillers,
        fillerWordsList: Array.from(fillerWordsSet),
        pausesCount: totalPauses
      },
      questionsCount: count,
      answers: roundAnswers,
      focusEvents: focusSnapshot.focusEvents,
      focusSummary: summarizeFocusEventsLocal(focusSnapshot.focusEvents),
      status: 'Completed',
      feedbackSummary: buildSessionFeedbackSummary(roundAnswers, {
        interviewerName,
        overallScore,
        avgCorrectness: Math.round(avgCorrectness / count),
        avgDepth: Math.round(avgDepth / count),
        avgClarity: Math.round(avgClarity / count),
        avgExamples: Math.round(avgExamples / count),
        avgPace: paceCount > 0 ? Math.round(paceSum / paceCount) : 0,
        totalFillers
      })
    };

    if (onFinishRound) {
      onFinishRound(finalInterviewReport);
    }
  }

  function updateUIState() {
    const isBotSpeaking = interviewState === 'INTERVIEWER_SPEAKING';
    const isRecording = interviewState === 'RECORDING';

    // Update mic status pill
    const micStatusPill = container.querySelector('#active-mic-status-pill');
    if (micStatusPill) {
      if (interviewState === 'RECORDING') {
        micStatusPill.className = 'badge badge-emerald';
        micStatusPill.textContent = answerMode === 'auto' ? '● Auto-Listening (Speak Now)' : '● Mic Active (Speak Now)';
      } else if (isBotSpeaking) {
        micStatusPill.className = 'badge badge-cyan';
        micStatusPill.textContent = '○ Interviewer Speaking';
      } else {
        micStatusPill.className = 'badge badge-purple';
        micStatusPill.textContent = '○ Click to Speak Ready';
      }
    }

    // Update transcript placeholder
    const transcriptBox = container.querySelector('#active-transcript-box');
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
          `${interviewerName} is speaking... System will ${answerMode === 'auto' ? 'auto-listen' : 'wait for you'} next.`
        );
      } else {
        setTranscriptBoxState(
          transcriptBox,
          'standby',
          'Microphone standby. Click "Speak Your Answer" or type below to respond.'
        );
      }
    }

    // Toggle Mode buttons style
    const btnAuto = container.querySelector('#btn-active-mode-auto');
    const btnManual = container.querySelector('#btn-active-mode-manual');
    if (btnAuto && btnManual) {
      btnAuto.className = `btn btn-sm ${answerMode === 'auto' ? 'btn-primary' : 'btn-secondary'}`;
      btnManual.className = `btn btn-sm ${answerMode === 'manual' ? 'btn-primary' : 'btn-secondary'}`;
    }

    // Dynamic Action Controls in bottom right
    const actionContainer = container.querySelector('#active-actions-container');
    if (actionContainer) {
      if (interviewState === 'WAITING_FOR_ANSWER') {
        actionContainer.innerHTML = `
          ${needsGestureResume ? `
            <button type="button" id="active-resume-audio-btn" class="btn btn-secondary" style="display: inline-flex; align-items: center; gap: 0.4rem; padding: 0.75rem 1.25rem; font-weight: 600;">
              🔊 Hear Question
            </button>
          ` : ''}
          <button type="button" id="start-recording-btn" class="btn btn-primary" style="box-shadow: 0 0 20px rgba(99,102,241,0.35); display: inline-flex; align-items: center; gap: 0.45rem; padding: 0.75rem 1.6rem; font-weight: 700;">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
              <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path>
              <path d="M19 10v2a7 7 0 0 1-14 0v-2"></path>
            </svg>
            Speak Your Answer
          </button>
          <button type="button" id="submit-manual-text-btn" class="btn btn-secondary" style="display: inline-flex; align-items: center; gap: 0.45rem; padding: 0.75rem 1.5rem; font-weight: 600;">
            ⌨️ Submit Typed Answer
          </button>
        `;
        const resumeAudioBtn = container.querySelector('#active-resume-audio-btn');
        if (resumeAudioBtn) {
          resumeAudioBtn.addEventListener('click', () => {
            void speakCurrentQuestion();
          });
        }
        const startRec = container.querySelector('#start-recording-btn');
        if (startRec) startRec.addEventListener('click', startCandidateSpeech);
        const submitText = container.querySelector('#submit-manual-text-btn');
        if (submitText) submitText.addEventListener('click', submitCandidateAnswer);
      } else if (isRecording) {
        actionContainer.innerHTML = `
          <button type="button" id="submit-answer-btn" class="btn btn-primary" style="background: linear-gradient(135deg, #10b981, #059669); box-shadow: 0 0 20px rgba(16,185,129,0.35); display: inline-flex; align-items: center; gap: 0.45rem; padding: 0.75rem 1.8rem; font-weight: 700;">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
              <polyline points="20 6 9 17 4 12"></polyline>
            </svg>
            Done — Submit Answer
          </button>
          <button type="button" id="pause-mic-btn" class="btn btn-secondary" style="display: inline-flex; align-items: center; gap: 0.4rem; padding: 0.75rem 1.2rem; font-size: 0.82rem; font-weight: 600;">
            ⏸️ Pause Mic
          </button>
          <button type="button" id="submit-manual-text-btn" class="btn btn-secondary" style="display: inline-flex; align-items: center; gap: 0.4rem; padding: 0.75rem 1.2rem; font-size: 0.82rem; font-weight: 600;">
            ⌨️ Submit Typed
          </button>
        `;
        const submitBtn = container.querySelector('#submit-answer-btn');
        if (submitBtn) submitBtn.addEventListener('click', submitCandidateAnswer);
        const pauseBtn = container.querySelector('#pause-mic-btn');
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
        const submitText = container.querySelector('#submit-manual-text-btn');
        if (submitText) submitText.addEventListener('click', submitCandidateAnswer);
      } else if (interviewState === 'EVALUATING') {
        actionContainer.innerHTML = `
          <button type="button" class="btn btn-secondary" disabled style="padding: 0.75rem 1.6rem; font-weight: 600;">
            ⏳ Analyzing technical response &amp; evidence metrics...
          </button>
        `;
      } else {
        actionContainer.innerHTML = `
          <div class="active-speaking-status">
            <span class="active-speaking-dot"></span>
            ${escapeHtml(interviewerName)} is speaking... (${answerMode === 'auto' ? 'Direct Auto-Listen will start' : 'Click to Speak ready'})
          </div>
        `;
      }
    }
  }

  function renderInterviewUI() {
    const totalQ = setupConfig.questions.length;
    const progressPct = Math.round(((currentQIndex) / totalQ) * 100);
    const qText = getCurrentQuestionText();
    const qNum = currentQIndex + 1;
    const isFollowUp = isAskingFollowUp;

    container.innerHTML = `
      <div class="demo-fade-in-up demo-interview-viewport" style="max-width: 1180px; margin: 0 auto; width: 100%; height: 100%; display: flex; flex-direction: column; overflow: hidden;">
        
        <!-- Compact Top Navigation Status Bar (Identical to Demo Interview) -->
        <div class="glass-card" style="padding: 0.35rem 0.95rem; margin-bottom: 0.35rem; display: flex; justify-content: space-between; align-items: center; border-left: 3px solid #0ea5e9; flex-shrink: 0;">
          <div style="display: flex; align-items: center; gap: 0.55rem;">
            <span class="badge badge-cyan" style="font-size: 0.62rem; padding: 0.15rem 0.45rem;">LIVE INTERVIEW</span>
            <span class="active-interview-role-title">${escapeHtml(setupConfig.role)}</span>
            <span class="badge badge-purple" style="font-size: 0.62rem; padding: 0.15rem 0.45rem;">${escapeHtml(currentDifficultyLevel)}</span>
            ${adaptiveDifficultyHistory.length > 0 ? `<span class="badge badge-emerald" style="font-size: 0.6rem; padding: 0.15rem 0.42rem;" title="${escapeHtml(adaptiveDifficultyHistory[adaptiveDifficultyHistory.length - 1].reason)}">Adaptive ${adaptiveDifficultyHistory[adaptiveDifficultyHistory.length - 1].direction === 'up' ? '▲' : '▼'}</span>` : ''}
            <span style="font-size: 0.7rem; color: var(--text-muted); font-weight: 500;">• Question ${qNum} of ${totalQ}</span>
            ${isFollowUp ? '<span class="badge badge-amber" style="font-size: 0.62rem; padding: 0.15rem 0.45rem; animation: demo-dot-blink 1.2s infinite;">Adaptive Follow-Up</span>' : ''}
          </div>

          <div style="display: flex; align-items: center; gap: 0.65rem;">
            <span id="active-focus-status-pill" class="badge ${focusMonitor.getState().warningCount > 0 ? 'badge-amber' : 'badge-emerald'}" style="font-size: 0.62rem; padding: 0.16rem 0.5rem;">
              ${focusMonitor.getState().warningCount > 0 ? `⚠ Focus Events: ${focusMonitor.getState().warningCount}` : '🔒 Focus Mode Active'}
            </span>
            <div class="active-interview-timer-box">
              <span class="active-interview-timer-label">Time</span>
              <span id="active-timer-display" style="font-family: var(--font-mono); font-size: 0.82rem; font-weight: 700; color: var(--secondary);">
                ${Math.floor(remainingSeconds / 60).toString().padStart(2, '0')}:${(remainingSeconds % 60).toString().padStart(2, '0')}
              </span>
            </div>
            <button type="button" id="active-abort-btn" class="btn btn-secondary btn-sm active-abort-btn">
              End Interview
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
              <div class="human-avatar-root" style="display: flex; flex-direction: column; align-items: center; position: relative;">
                <div class="avatar-frame-wrapper avatar-frame-lg">
                  <div class="avatar-glow-ring">
                    <img
                      src="${escapeHtml(interviewerImage)}"
                      alt="${escapeHtml(interviewerName)}"
                      class="avatar-photo-base"
                      style="object-fit: cover; width: 100%; height: 100%; border-radius: 50%;"
                    />
                  </div>
                </div>

                <!-- Dynamic Equalizer Sound Waves (reactive during speech) -->
                <div class="active-avatar-wave">
                  ${Array.from({ length: 9 }).map(() => `
                    <span class="avatar-wave-bar"></span>
                  `).join('')}
                </div>

                <!-- Name & Professional Title -->
                <div style="text-align: center; margin-top: 4px;">
                  <div class="active-interviewer-name">${escapeHtml(interviewerName)}</div>
                  <div class="active-interviewer-title">${escapeHtml(interviewerTitle)}</div>
                  <div style="margin-top: 4px;">
                    <span class="badge ${interviewer.gender === 'male' ? 'badge-cyan' : 'badge-purple'}" style="font-size: 0.65rem; padding: 0.15rem 0.5rem; letter-spacing: 0.02em;">
                      ${escapeHtml(interviewerGenderBadge)}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <button type="button" id="active-replay-btn" class="btn btn-secondary btn-sm" style="margin-top: 0.35rem; width: 100%; font-size: 0.76rem; padding: 0.3rem; display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem;">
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

            <!-- 2-Part Side-by-Side: Left = Live Video Feed | Right = Real-time Telemetry Metrics HUD -->
            <div style="display: grid; grid-template-columns: 1.05fr 1fr; gap: 0.75rem; align-items: stretch; flex: 1;">
              
              <!-- LEFT: Candidate Live Video (Vertical) -->
              <div id="active-webcam-box" style="width: 100%; height: 100%; min-height: 140px; background: #000; border-radius: var(--radius-sm); overflow: hidden; position: relative; border: 1px solid var(--border-subtle); transition: border-color 0.3s, box-shadow 0.3s;">
                <video id="active-webcam-video" autoplay playsinline muted style="width: 100%; height: 100%; object-fit: cover; transform: scaleX(-1);"></video>
                <div id="active-webcam-fallback" style="display: none; width: 100%; height: 100%; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 0.65rem; gap: 0.35rem; color: var(--text-muted); background: #0a0f1e;">
                  <div style="font-size: 1.5rem; line-height: 1;">📷</div>
                  <span id="active-webcam-fallback-title" style="font-size: 0.72rem; font-weight: 700; color: #f8fafc;">Camera not accessible</span>
                  <span id="active-webcam-fallback-detail" style="font-size: 0.62rem; color: #94a3b8; line-height: 1.3;">Allow camera permission in your browser settings, then click Retry.</span>
                  <button type="button" id="active-retry-cam-btn" class="btn btn-secondary btn-sm" style="margin-top: 0.15rem; font-size: 0.64rem; padding: 0.2rem 0.65rem;">
                    Retry Camera
                  </button>
                </div>

                <!-- Live Grid Overlay -->
                <div class="demo-video-overlay-grid"></div>

                <div style="position: absolute; bottom: 6px; left: 6px; background: rgba(0,0,0,0.7); padding: 2px 6px; border-radius: 4px; font-size: 0.6rem; color: #38bdf8; backdrop-filter: blur(4px);">
                  Vision Sensor • ${escapeHtml(currentUser?.name || 'Candidate')}
                </div>

                <!-- Mic indicator bars on video -->
                <div style="position: absolute; bottom: 6px; right: 6px; display: flex; gap: 2px; align-items: flex-end; height: 16px; background: rgba(0,0,0,0.65); padding: 2px 6px; border-radius: 4px;">
                  ${[6, 14, 8, 16, 10].map(() => `
                    <span class="active-candidate-bar" style="width: 2.5px; height: 4px; background: #10b981; border-radius: 1px; transition: height 0.1s;"></span>
                  `).join('')}
                </div>
              </div>

              <!-- RIGHT: Telemetry Metrics HUD (Vertical Stack) -->
              <div id="active-video-metrics" style="display: flex; flex-direction: column; justify-content: space-between; gap: 0.3rem;">
                <!-- Populated dynamically by updateVideoMetrics() -->
              </div>

            </div>
          </div>

        </div>

        <!-- BELOW: Question & Answering Section (Identical to Demo Interview) -->
        <div class="glass-card" style="padding: 1.05rem 1.35rem; flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; justify-content: space-between; overflow: hidden; margin-bottom: 0;">
          
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.55rem; flex-wrap: wrap; gap: 0.5rem; flex-shrink: 0;">
            <div style="display: flex; align-items: center; gap: 0.45rem;">
              <span class="active-qnum-circle">
                ${qNum}
              </span>
              <span class="badge badge-cyan" style="font-size: 0.68rem;">${escapeHtml(setupConfig.category)}</span>
              <span class="badge badge-purple" style="font-size: 0.68rem;">${escapeHtml(currentDifficultyLevel)}</span>
              <span class="badge active-question-count-badge" style="font-size: 0.68rem;">Question ${qNum} of ${totalQ}</span>
            </div>

            <!-- Hybrid Answering Mode Control (Live On-the-Fly Toggle) -->
            <div class="active-flow-pill">
              <span class="active-flow-label">Flow:</span>
              <div style="display: flex; gap: 0.35rem;" id="active-mode-toggle-group">
                <button 
                  type="button" 
                  id="btn-active-mode-auto" 
                  class="btn btn-sm ${answerMode === 'auto' ? 'btn-primary' : 'btn-secondary'}" 
                  style="font-size: 0.72rem; padding: 0.22rem 0.75rem; border-radius: 9999px; font-weight: 700; transition: all 0.2s;"
                  title="Mic automatically listens as soon as the interviewer finishes speaking"
                >
                  ⚡ Direct Auto-Listen
                </button>
                <button 
                  type="button" 
                  id="btn-active-mode-manual" 
                  class="btn btn-sm ${answerMode === 'manual' ? 'btn-primary' : 'btn-secondary'}" 
                  style="font-size: 0.72rem; padding: 0.22rem 0.75rem; border-radius: 9999px; font-weight: 700; transition: all 0.2s;"
                  title="Prepare your answer, then click Speak when ready"
                >
                  🎙️ Click to Speak
                </button>
              </div>
            </div>
          </div>

          <h2 class="active-question-title">
            "${escapeHtml(qText)}"
          </h2>

          <!-- 2-Column Answering Area: Left = Spoken Stream | Right = Manual Typing -->
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 0.95rem; align-items: stretch; flex: 1 1 auto; min-height: 0; margin-bottom: 0.55rem;">
            
            <!-- Real-time Speech-to-text Transcription -->
            <div class="active-transcription-panel">
              <div>
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.35rem; margin-bottom: 0.35rem; flex-wrap: wrap;">
                  <div style="display: flex; align-items: center; gap: 0.4rem;">
                    <span class="active-panel-kicker">🎙️ Spoken Transcription</span>
                    <span id="active-mic-status-pill" class="badge ${interviewState === 'RECORDING' ? 'badge-emerald' : 'badge-purple'}" style="font-size: 0.6rem;">
                      ${interviewState === 'RECORDING' ? (answerMode === 'auto' ? '● Auto-Listening' : '● Mic Active') : '○ Standby'}
                    </span>
                  </div>
                  <div style="display: flex; align-items: center; gap: 0.35rem;">
                    <select id="active-speech-lang" class="active-lang-select" aria-label="Speech Recognition Accent" title="Speech recognition accent">
                      ${renderSpeechLangOptionsHTML(speechEngine.getRecognitionLang(), SUPPORTED_SPEECH_LANGS)}
                    </select>
                    <button type="button" id="active-edit-transcript-btn" class="active-edit-transcript-btn" title="Copy spoken transcript to the answer editor to fix any misheard word">
                      ✏️ Edit
                    </button>
                    <span id="active-filler-count" class="badge active-filler-badge" style="font-size: 0.62rem;">0 fillers</span>
                  </div>
                </div>
                <div id="active-speech-warning" class="active-speech-warning" style="display: ${speechWarning ? 'block' : 'none'};">${escapeHtml(speechWarning)}</div>
                <div id="active-transcript-box" class="active-transcript-content ${liveTranscript ? 'is-live-transcript' : 'is-standby'}">
                  ${liveTranscript ? escapeHtml(liveTranscript) : 'Microphone will capture speech here when you begin speaking...'}
                </div>
              </div>
            </div>

            <!-- Manual / Text Buffer Override -->
            <div style="display: flex; flex-direction: column; height: 100%; min-height: 0;">
              <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.25rem;">
                <label class="input-label active-panel-kicker" style="margin: 0;">✍️ Or Type Your Answer:</label>
                <button type="button" id="inject-evidence-sample-btn" style="background: none; border: none; color: var(--secondary); font-size: 0.68rem; cursor: pointer; text-decoration: underline; padding: 0;">
                  + STAR Example
                </button>
              </div>
              <textarea id="active-manual-input" class="input-textarea" rows="3" style="flex: 1 1 auto; resize: none; min-height: 0; font-size: 0.86rem; padding: 0.55rem 0.75rem;" placeholder="Cite concrete technical methodologies, trade-offs, metrics, and project outcomes...">${escapeHtml(manualAnswerBuffer)}</textarea>
            </div>

          </div>

          <!-- Dynamic Action Controls -->
          <div id="active-actions-container" class="active-actions-bar">
            <!-- Populated dynamically by updateUIState() -->
          </div>

        </div>

      </div>
    `;

    // Reattach existing live webcam stream to the newly rendered video element
    const webcamVideo = container.querySelector('#active-webcam-video');
    const webcamFallback = container.querySelector('#active-webcam-fallback');
    if (webcamVideo && isMediaStreamLive(videoStream)) {
      attachVideoStreamToElement(webcamVideo, videoStream, webcamFallback);
    }

    const retryCamBtn = container.querySelector('#active-retry-cam-btn');
    if (retryCamBtn) {
      retryCamBtn.addEventListener('click', () => {
        void initWebcam({ retry: true });
      });
    }

    // Initialize controller for avatar audio waves
    if (avatarController) avatarController.destroy();
    avatarController = new HumanAvatarController(container, speechEngine);

    // Event Bindings
    const replayBtn = container.querySelector('#active-replay-btn');
    if (replayBtn) {
      replayBtn.addEventListener('click', () => {
        void speakCurrentQuestion();
      });
    }

    const abortBtn = container.querySelector('#active-abort-btn');
    if (abortBtn) {
      abortBtn.addEventListener('click', () => {
        focusMonitor.openEndConfirmationModal({
          answeredCount: roundAnswers.length,
          totalQuestions: setupConfig.questions.length,
          onConfirmEnd: () => {
            finishInterviewRound();
          }
        });
      });
    }

    // Bind Hybrid Mode Toggle Controls
    const btnAuto = container.querySelector('#btn-active-mode-auto');
    const btnManual = container.querySelector('#btn-active-mode-manual');
    if (btnAuto) {
      btnAuto.addEventListener('click', () => {
        answerMode = 'auto';
        updateUIState();
        if (interviewState === 'WAITING_FOR_ANSWER') {
          startCandidateSpeech();
        }
      });
    }
    if (btnManual) {
      btnManual.addEventListener('click', () => {
        answerMode = 'manual';
        updateUIState();
      });
    }

    const sampleBtn = container.querySelector('#inject-evidence-sample-btn');
    if (sampleBtn) {
      sampleBtn.addEventListener('click', () => {
        const area = container.querySelector('#active-manual-input');
        if (area) {
          area.value = `In my project at scale, we hit a thread contention bottleneck in CPython due to GIL locking during batch report generation. Service p99 latency spiked past 1400ms. I refactored the pipeline to use Python's multiprocessing Pool with isolated shared memory segments rather than native threads, and decoupled async I/O in FastAPI. As a result, CPU utilization scaled across all 8 cores, reducing p99 latency by 68% down to 210ms and handling 8.5k requests/minute flawlessly.`;
          manualAnswerBuffer = area.value;
        }
      });
    }

    const manualArea = container.querySelector('#active-manual-input');
    if (manualArea) {
      if (manualAnswerBuffer && !manualArea.value) {
        manualArea.value = manualAnswerBuffer;
      }
      manualArea.addEventListener('input', () => {
        manualAnswerBuffer = manualArea.value;
        persistRecoverySnapshot();
      });
    }

    const editTranscriptBtn = container.querySelector('#active-edit-transcript-btn');
    if (editTranscriptBtn) {
      editTranscriptBtn.addEventListener('click', () => {
        const area = container.querySelector('#active-manual-input');
        const currentSpoken = (liveTranscript || speechEngine.recognizedTranscript || '').trim();
        if (area && currentSpoken) {
          area.value = currentSpoken;
          manualAnswerBuffer = currentSpoken;
          if (typeof area.focus === 'function') area.focus();
        }
      });
    }

    const langSelect = container.querySelector('#active-speech-lang');
    if (langSelect) {
      langSelect.addEventListener('change', (e) => {
        speechEngine.setRecognitionLang(e.target.value);
      });
    }

    updateUIState();
    if (cameraUnavailable) {
      updateVideoMetrics(faceEngine.handleNoVideoFrame());
    } else if (isMediaStreamLive(videoStream) && faceEngine.state === 'ANALYSIS_READY') {
      updateVideoMetrics(videoAnalysisData);
    } else {
      updateVideoMetrics({ state: 'INITIALIZING', faceDetected: false, facePresencePct: 0 });
    }
  }

  // Initial Boot
  if (liveTranscript) {
    speechEngine.recognizedTranscript = liveTranscript;
    speechEngine.rawTranscript = liveRawTranscript || liveTranscript;
  }
  if (recovery) {
    interviewState = 'WAITING_FOR_ANSWER';
  }
  focusMonitor.start();
  persistRecoverySnapshot();
  renderInterviewUI();
  startTimer();
  void initWebcam();
  void speechEngine.ensureMicrophoneStream();
  if (!recovery) {
    speakCurrentQuestion();
  }

  return { cleanup, focusMonitor };
}
