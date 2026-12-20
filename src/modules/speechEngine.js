// Speech Synthesis (Interviewer voice), Speech Recognition (Candidate voice),
// Audio recording, and Delivery telemetry (Response delay, Pace WPM, Filler words, Pauses)
import { getInterviewer } from '../data/questionBank.js';
import {
  INTERVIEW_VOCAB_TERMS,
  mergeTranscriptChunks,
  normalizeSpeechTranscript,
  resolveRecognitionLang,
  selectBestRecognitionAlternative,
  writeSpeechLangPref
} from './speechTranscriptNormalizer.js';

const AUDIO_MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4;codecs=mp4a.40.2',
  'audio/mp4',
  'audio/aac',
  'audio/ogg;codecs=opus'
];

export function selectSupportedAudioMimeType(MediaRecorderCtor = typeof MediaRecorder !== 'undefined' ? MediaRecorder : null) {
  if (!MediaRecorderCtor || typeof MediaRecorderCtor.isTypeSupported !== 'function') {
    return '';
  }
  for (const candidate of AUDIO_MIME_CANDIDATES) {
    try {
      if (MediaRecorderCtor.isTypeSupported(candidate)) {
        return candidate;
      }
    } catch {}
  }
  return '';
}

export function getAudioFileExtension(mimeType = '') {
  const normalized = String(mimeType || '').toLowerCase();
  if (normalized.includes('mp4') || normalized.includes('m4a')) return 'mp4';
  if (normalized.includes('aac')) return 'aac';
  if (normalized.includes('ogg')) return 'ogg';
  return 'webm';
}

export class SpeechEngine {
  constructor() {
    this.synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
    this.cachedVoices = [];
    if (this.synth) {
      this.cachedVoices = this.synth.getVoices();
      if (typeof this.synth.addEventListener === 'function') {
        this.synth.addEventListener('voiceschanged', () => {
          this.cachedVoices = this.synth.getVoices();
        });
      } else {
        this.synth.onvoiceschanged = () => {
          this.cachedVoices = this.synth.getVoices();
        };
      }
    }
    this.recognition = null;
    this.recognitionLang = resolveRecognitionLang();
    this.sessionContext = {};
    this.mediaRecorder = null;
    this.mediaStream = null;
    this.audioContext = null;
    this.volumeRafId = null;
    this.audioChunks = [];
    this.recordedAudioBlob = null;
    this.recordedAudioUrl = null;
    this.recordedAudioMimeType = '';
    this._createdObjectUrls = new Set();
    this._mediaRecorderStopPromise = null;
    this._mediaRecorderStopResolve = null;

    // Delivery Telemetry Variables
    this.questionStartTime = 0;
    this.firstWordTime = 0;
    this.answerStartTime = 0;
    this.answerEndTime = 0;
    this.rawTranscript = '';
    this._silenceStartAt = 0;
    this._hasDetectedVoice = false;
    this._audioSilenceMonitoring = false;
    this._silenceThreshold = 8;
    this._pauseGapMs = 1600;
    this.recognizedTranscript = '';
    this.latestInterimRaw = '';
    this.latestInterimNormalized = '';
    this.fillerWordsLog = [];
    this.pauseEvents = 0;
    this.lastSpeechTimestamp = 0;
    this.isListening = false;
    this.shouldKeepListening = false;
    this.isStopping = false;
    this.restartAttempts = 0;
    this.restartTimer = null;
    this._pendingStartTimer = null;
    this._speakToken = 0;
    this._sessionEpoch = 0;
    this._recognitionActive = false;
    this._consecutiveErrorRestarts = 0;
    this._langFallbackTried = false;
    this._lastRestartAt = 0;
    this._rapidRestartCount = 0;
    this._onStopResolve = null;

    this._onTranscriptUpdate = null;
    this._onStateChange = null;
    this._onError = null;

    this.initRecognition();
  }

  initRecognition() {
    if (typeof window === 'undefined') return;
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SpeechRecognition) {
      try {
        this.recognition = new SpeechRecognition();
        this.recognition.continuous = true;
        this.recognition.interimResults = true;
        this.recognition.lang = this.recognitionLang;
        this.recognition.maxAlternatives = 5;
        this.attachGrammarHints();
      } catch (err) {
        console.warn('Error initializing SpeechRecognition:', err);
      }
    } else {
      console.warn('SpeechRecognition API not natively available in this browser.');
    }
  }

  attachGrammarHints() {
    if (!this.recognition || typeof window === 'undefined') return;
    const GrammarList = window.SpeechGrammarList || window.webkitSpeechGrammarList;
    if (!GrammarList) return;
    try {
      const list = new GrammarList();
      const jsgf = `#JSGF V1.0; grammar interviewiq; public <term> = ${INTERVIEW_VOCAB_TERMS.join(' | ')};`;
      if (typeof list.addFromString === 'function') {
        list.addFromString(jsgf, 1);
        this.recognition.grammars = list;
      }
    } catch {
      // Non-Chromium or deprecated SpeechGrammarList implementations may ignore hints
    }
  }

  getRecognitionLang() {
    return this.recognitionLang;
  }

  setRecognitionLang(lang, { persist = true } = {}) {
    const resolved = resolveRecognitionLang({ preferredLang: lang });
    this.recognitionLang = resolved;
    if (persist) {
      writeSpeechLangPref(resolved);
    }
    if (this.recognition) {
      this.recognition.lang = resolved;
      if (this.isListening && this.shouldKeepListening && !this.isStopping) {
        this.commitPendingInterim();
        try {
          this.recognition.stop();
        } catch {
          // Will restart cleanly if active
        }
      }
    }
    return resolved;
  }

  setContext(context = {}) {
    this.sessionContext = { ...(context || {}) };
  }

  findMatchingVoice(gender = 'male', interviewerId = 'vikram') {
    if (!this.synth) return null;
    const voices = (this.cachedVoices && this.cachedVoices.length > 0)
      ? this.cachedVoices
      : this.synth.getVoices();
    if (!voices || voices.length === 0) return null;

    const enVoices = voices.filter(v => v.lang && v.lang.toLowerCase().startsWith('en'));
    const pool = enVoices.length > 0 ? enVoices : voices;

    const femaleDisqualifiers = ['female', 'woman', 'girl', 'samantha', 'victoria', 'karen', 'zira', 'hazel', 'susan', 'linda', 'heather', 'catherine', 'fiona', 'moira', 'tessa', 'stephanie', 'alice', 'helena', 'sarah', 'ava', 'zoe', 'sonia', 'jenny'];
    const maleDisqualifiers = ['male', 'guy', 'david', 'daniel', 'alex', 'fred', 'oliver', 'george', 'james', 'christopher', 'ryan', 'mark', 'rishi', 'tom', 'lee', 'richard'];

    if (gender === 'male') {
      const maleCandidates = pool.filter(v => {
        const n = v.name.toLowerCase();
        return !femaleDisqualifiers.some(d => n.includes(d));
      });

      const priority = interviewerId === 'vikram'
        ? ['daniel', 'google uk english male', 'alex', 'oliver', 'david', 'guy', 'george', 'ryan', 'male']
        : ['alex', 'google us english male', 'fred', 'christopher', 'davis', 'rishi', 'male', 'daniel'];

      for (const token of priority) {
        const found = maleCandidates.find(v => v.name.toLowerCase().includes(token));
        if (found) return found;
      }
      if (maleCandidates.length > 0) return maleCandidates[0];
    } else {
      const femaleCandidates = pool.filter(v => {
        const n = v.name.toLowerCase();
        return !maleDisqualifiers.some(d => n.includes(d));
      });

      const priority = interviewerId === 'priya'
        ? ['google uk english female', 'google us english', 'samantha', 'victoria', 'karen', 'sonia', 'jenny', 'female']
        : interviewerId === 'ananya'
        ? ['fiona', 'moira', 'google uk english female', 'samantha', 'libby', 'maisie', 'victoria', 'female']
        : ['victoria', 'karen', 'google uk english female', 'steffan', 'samantha', 'tessa', 'female'];

      for (const token of priority) {
        const found = femaleCandidates.find(v => v.name.toLowerCase().includes(token));
        if (found) return found;
      }
      if (femaleCandidates.length > 0) return femaleCandidates[0];
    }

    return null;
  }

  speak(text, personaType = 'vikram', onEndCallback = null, onBoundaryCallback = null, onStartCallback = null) {
    const speakToken = ++this._speakToken;
    if (!this.synth) {
      if (onEndCallback) setTimeout(onEndCallback, 0);
      return;
    }
    this.synth.cancel(); // cancel previous utterance

    const interviewer = getInterviewer(personaType);
    const gender = interviewer?.gender || 'male';
    const config = interviewer?.voiceConfig || {};

    const utterance = new SpeechSynthesisUtterance(text);
    const matchedVoice = this.findMatchingVoice(gender, interviewer?.id);
    if (matchedVoice) {
      utterance.voice = matchedVoice;
    }

    // Set gender-calibrated pitch and rate
    if (gender === 'male') {
      utterance.pitch = config.pitch || (interviewer?.id === 'vikram' ? 0.90 : 1.02);
      utterance.rate = config.rate || (interviewer?.id === 'vikram' ? 0.98 : 1.04);
    } else {
      utterance.pitch = config.pitch || (interviewer?.id === 'priya' ? 1.12 : interviewer?.id === 'kavita' ? 0.98 : 1.06);
      utterance.rate = config.rate || (interviewer?.id === 'ananya' ? 0.96 : 1.02);
    }

    utterance.onstart = () => {
      if (speakToken !== this._speakToken) return;
      if (onStartCallback) onStartCallback();
    };

    utterance.onboundary = (event) => {
      if (speakToken !== this._speakToken) return;
      if (onBoundaryCallback) {
        const charIdx = event.charIndex || 0;
        const remaining = text.slice(charIdx);
        const match = remaining.match(/^(\w+)/);
        const word = match ? match[1] : '';
        onBoundaryCallback({ charIndex: charIdx, word, text });
      }
    };

    utterance.onend = () => {
      if (speakToken !== this._speakToken) return;
      if (onEndCallback) onEndCallback();
    };

    utterance.onerror = (ev) => {
      if (speakToken !== this._speakToken) return;
      const errType = String(ev?.error || '').toLowerCase();
      if (errType === 'canceled' || errType === 'interrupted') return;
      if (onEndCallback) onEndCallback();
    };

    this.synth.speak(utterance);
  }

  testVoice(interviewerId = 'vikram', sampleText = null, onEnd = null) {
    const interviewer = getInterviewer(interviewerId);
    const text = sampleText || interviewer?.voiceConfig?.sampleText || `Hello! I am ${interviewer?.name || 'your interviewer'}, ready to evaluate your responses.`;
    this.speak(text, interviewerId, onEnd);
  }

  stopSpeaking() {
    this._speakToken++;
    if (this.synth) {
      this.synth.cancel();
    }
  }

  commitPendingInterim() {
    if (this.latestInterimNormalized) {
      this.recognizedTranscript = mergeTranscriptChunks(
        this.recognizedTranscript,
        this.latestInterimNormalized
      );
      this.detectFillerWords(this.latestInterimNormalized);
      this.latestInterimNormalized = '';
    }
    if (this.latestInterimRaw) {
      this.rawTranscript = mergeTranscriptChunks(
        this.rawTranscript,
        this.latestInterimRaw
      );
      this.latestInterimRaw = '';
    }
  }

  handleRecognitionResult(event) {
    if (!event || !event.results) return;

    const now = Date.now();
    if (!this.firstWordTime) {
      this.firstWordTime = now;
    }
    this.lastSpeechTimestamp = now;

    let interimRaw = '';
    let interimNormalized = '';
    const startIdx = Number.isInteger(event.resultIndex) && event.resultIndex >= 0 ? event.resultIndex : 0;

    for (let i = startIdx; i < event.results.length; ++i) {
      const resultItem = event.results[i];
      if (!resultItem) continue;

      const alternatives = [];
      for (let k = 0; k < resultItem.length; k++) {
        if (resultItem[k]) {
          alternatives.push({
            transcript: resultItem[k].transcript,
            confidence: resultItem[k].confidence
          });
        }
      }

      const best = selectBestRecognitionAlternative(alternatives, {
        priorTranscript: this.recognizedTranscript,
        sessionContext: this.sessionContext
      });
      if (!best.transcript) continue;

      if (resultItem.isFinal) {
        const normalizedSegment = normalizeSpeechTranscript(best.transcript, {
          priorTranscript: this.recognizedTranscript,
          sessionContext: this.sessionContext
        });
        this.rawTranscript = mergeTranscriptChunks(this.rawTranscript, best.rawTranscript);
        this.recognizedTranscript = mergeTranscriptChunks(this.recognizedTranscript, normalizedSegment);
        this.detectFillerWords(normalizedSegment);
        this.restartAttempts = 0;
      } else {
        interimRaw = mergeTranscriptChunks(interimRaw, best.rawTranscript);
        const normalizedInterim = normalizeSpeechTranscript(best.transcript, {
          priorTranscript: mergeTranscriptChunks(this.recognizedTranscript, interimNormalized),
          sessionContext: this.sessionContext
        });
        interimNormalized = mergeTranscriptChunks(interimNormalized, normalizedInterim);
      }
    }

    this.latestInterimRaw = interimRaw;
    this.latestInterimNormalized = interimNormalized;

    const fullDisplay = mergeTranscriptChunks(this.recognizedTranscript, interimNormalized);
    const fullRaw = mergeTranscriptChunks(this.rawTranscript, interimRaw);

    if (this._onTranscriptUpdate) {
      this._onTranscriptUpdate({
        transcript: fullDisplay,
        rawTranscript: fullRaw,
        interim: interimNormalized,
        fillers: this.fillerWordsLog,
        pauses: this.pauseEvents,
        lang: this.recognitionLang
      });
    }
  }

  _trackObjectUrl(url) {
    if (url) this._createdObjectUrls.add(url);
    return url;
  }

  revokeRecordedAudioUrl(url) {
    if (!url || typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
    try {
      URL.revokeObjectURL(url);
    } catch {}
    this._createdObjectUrls.delete(url);
    if (this.recordedAudioUrl === url) {
      this.recordedAudioUrl = null;
    }
  }

  revokeAllObjectUrls() {
    for (const url of Array.from(this._createdObjectUrls)) {
      this.revokeRecordedAudioUrl(url);
    }
  }

  _releaseAudioCapture({ preserveStream = false } = {}) {
    if (this.volumeRafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.volumeRafId);
      this.volumeRafId = null;
    }
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try { this.mediaRecorder.stop(); } catch (e) {}
    }
    this.mediaRecorder = null;
    if (this._mediaRecorderStopResolve) {
      const resolveStop = this._mediaRecorderStopResolve;
      this._mediaRecorderStopResolve = null;
      this._mediaRecorderStopPromise = null;
      resolveStop();
    }
    if (!preserveStream && this.mediaStream) {
      try { this.mediaStream.getTracks().forEach(t => t.stop()); } catch (e) {}
      this.mediaStream = null;
    }
    if (this.audioContext && typeof this.audioContext.close === 'function') {
      this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }
  }

  _failListening(message, state = 'ERROR') {
    this.shouldKeepListening = false;
    this.isListening = false;
    this._recognitionActive = false;
    if (this._onStateChange) this._onStateChange(state);
    if (this._onError && message) this._onError(message);
  }

  hasLiveAudioStream() {
    return Boolean(
      this.mediaStream
      && typeof this.mediaStream.getAudioTracks === 'function'
      && this.mediaStream.getAudioTracks().some((t) => t && t.readyState === 'live')
    );
  }

  async ensureMicrophoneStream() {
    if (this.hasLiveAudioStream()) return this.mediaStream;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      return null;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1
        }
      });
      this.mediaStream = stream;
      return stream;
    } catch {
      return null;
    }
  }

  async startCandidateRecording({
    onTranscriptUpdate,
    onVolumeUpdate,
    onStateChange,
    onError,
    preserveTranscript = false,
    saveRecording = true
  } = {}) {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this._pendingStartTimer) {
      clearTimeout(this._pendingStartTimer);
      this._pendingStartTimer = null;
    }

    const epoch = ++this._sessionEpoch;
    const hasPrewarmedStream = this.hasLiveAudioStream();
    this._releaseAudioCapture({ preserveStream: hasPrewarmedStream });

    if (!preserveTranscript) {
      this.rawTranscript = '';
      this.recognizedTranscript = '';
      this.fillerWordsLog = [];
      this.pauseEvents = 0;
      this.questionStartTime = Date.now();
      this.firstWordTime = 0;
      this.answerStartTime = 0;
      this.lastSpeechTimestamp = 0;
      this._silenceStartAt = 0;
      this._hasDetectedVoice = false;
      this._audioSilenceMonitoring = false;
      this.audioChunks = [];
      this.recordedAudioBlob = null;
      if (this.recordedAudioUrl) {
        this.revokeRecordedAudioUrl(this.recordedAudioUrl);
      }
      this.recordedAudioUrl = null;
      this.recordedAudioMimeType = '';
    }

    this.latestInterimRaw = '';
    this.latestInterimNormalized = '';
    this.restartAttempts = 0;
    this._consecutiveErrorRestarts = 0;
    this._langFallbackTried = false;
    this._lastRestartAt = 0;
    this._rapidRestartCount = 0;
    this.isStopping = false;
    this.isListening = true;
    this.shouldKeepListening = true;

    this._onTranscriptUpdate = onTranscriptUpdate || null;
    this._onStateChange = onStateChange || null;
    this._onError = onError || null;

    // 1. Microphone Audio Stream for recording & visualizer (reuse live stream if already active)
    let stream = (this.mediaStream && typeof this.mediaStream.getAudioTracks === 'function' && this.mediaStream.getAudioTracks().some((t) => t.readyState === 'live'))
      ? this.mediaStream
      : null;
    if (!stream && typeof navigator !== 'undefined' && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
      try {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
              channelCount: 1
            }
          });
        } catch (constraintErr) {
          const cname = String(constraintErr?.name || '');
          if (cname === 'OverconstrainedError' || cname === 'ConstraintNotSatisfiedError' || cname === 'TypeError') {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          } else {
            throw constraintErr;
          }
        }

        if (!this.isListening || !this.shouldKeepListening || this.isStopping || epoch !== this._sessionEpoch) {
          if (stream) stream.getTracks().forEach(t => t.stop());
          return;
        }
        this.mediaStream = stream;
      } catch (e) {
        console.warn('Microphone access denied or unavailable:', e);
        const errName = String(e?.name || '');
        if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError' || errName === 'SecurityError') {
          this._failListening(
            'Microphone access was denied. Allow mic permission in browser settings or type your answer below.',
            'ERROR'
          );
          return;
        }
        if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
          this._failListening(
            'No microphone was detected. Connect a microphone or type your answer below.',
            'ERROR'
          );
          return;
        }
        // For NotReadableError / AbortError on MediaRecorder stream, still allow SpeechRecognition
        // to attempt native speech capture if available; if unavailable, fail cleanly.
        if (!this.recognition) {
          this._failListening(
            'Microphone is busy or unavailable in this browser. Check other apps or type your answer below.',
            'ERROR'
          );
          return;
        }
      }
    }

    if (stream && this.isListening && this.shouldKeepListening && !this.isStopping && epoch === this._sessionEpoch) {
      if (saveRecording !== false && typeof MediaRecorder !== 'undefined' && (!this.mediaRecorder || this.mediaRecorder.state === 'inactive')) {
        try {
          const selectedMime = selectSupportedAudioMimeType(MediaRecorder);
          const recorder = selectedMime
            ? new MediaRecorder(stream, { mimeType: selectedMime })
            : new MediaRecorder(stream);
          this.mediaRecorder = recorder;
          this.recordedAudioMimeType = recorder.mimeType || selectedMime || 'audio/webm';
          this._mediaRecorderStopPromise = new Promise((resolve) => {
            this._mediaRecorderStopResolve = resolve;
          });
          recorder.ondataavailable = (e) => {
            if (e.data && e.data.size > 0) this.audioChunks.push(e.data);
          };
          recorder.onerror = () => {
            if (this._mediaRecorderStopResolve) {
              const resolveStop = this._mediaRecorderStopResolve;
              this._mediaRecorderStopResolve = null;
              resolveStop();
            }
          };
          recorder.onstop = () => {
            try {
              if (this.audioChunks.length > 0 && typeof Blob !== 'undefined') {
                const resolvedMime = recorder.mimeType || selectedMime || this.recordedAudioMimeType || 'audio/webm';
                this.recordedAudioMimeType = resolvedMime;
                this.recordedAudioBlob = new Blob(this.audioChunks, { type: resolvedMime });
                if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
                  this.recordedAudioUrl = this._trackObjectUrl(URL.createObjectURL(this.recordedAudioBlob));
                }
              }
            } finally {
              if (this.mediaStream === stream) {
                this.mediaStream = null;
              }
              if (stream) {
                try { stream.getTracks().forEach(t => t.stop()); } catch {}
              }
              if (this._mediaRecorderStopResolve) {
                const resolveStop = this._mediaRecorderStopResolve;
                this._mediaRecorderStopResolve = null;
                resolveStop();
              }
            }
          };
          recorder.start();
        } catch (recErr) {
          console.warn('MediaRecorder initialization skipped:', recErr);
          this.mediaRecorder = null;
          this._mediaRecorderStopPromise = null;
          this._mediaRecorderStopResolve = null;
        }
      }

      // Audio analysis for volume levels (initializes for both newly acquired and pre-warmed streams)
      this.setupAudioAnalysis(stream, onVolumeUpdate);
    }

    // 2. Speech-to-text recognition
    if (!this.isListening || !this.shouldKeepListening || this.isStopping || epoch !== this._sessionEpoch) {
      return;
    }
    if (!this.recognition) {
      this._failListening(
        'Live speech-to-text is unavailable in this browser. Use Google Chrome on localhost/HTTPS or type your answer below.',
        'UNSUPPORTED'
      );
      return;
    }

    this.recognition.lang = this.recognitionLang;
    this.recognition.continuous = true;
    this.recognition.interimResults = true;
    this.recognition.maxAlternatives = 5;

    this.recognition.onstart = () => {
      if (epoch !== this._sessionEpoch) return;
      this._recognitionActive = true;
      this._consecutiveErrorRestarts = 0;
      if (this._onStateChange) this._onStateChange('LISTENING');
    };

    this.recognition.onaudiostart = () => {
      if (epoch !== this._sessionEpoch) return;
      this._consecutiveErrorRestarts = 0;
    };

    this.recognition.onspeechstart = () => {
      if (epoch !== this._sessionEpoch) return;
      this._consecutiveErrorRestarts = 0;
    };

    this.recognition.onresult = (event) => {
      this.handleRecognitionResult(event);
    };

    this.recognition.onerror = (e) => {
      const code = String(e?.error || 'unknown').toLowerCase();
      console.warn('Speech recognition error event:', e);

      if (code === 'aborted' && !this.shouldKeepListening) {
        return;
      }
      if (code === 'no-speech') {
        if (this._onStateChange) this._onStateChange('NO_SPEECH');
        return;
      }
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        this._failListening(
          'Speech microphone permission was denied. Enable mic permission or type your answer below.',
          'ERROR'
        );
        return;
      }
      if (code === 'audio-capture') {
        this._failListening(
          'No microphone input was detected for speech recognition. Check your mic or type your answer below.',
          'ERROR'
        );
        return;
      }
      if (code === 'language-not-supported') {
        if (!this._langFallbackTried && this.recognitionLang !== 'en-US') {
          this._langFallbackTried = true;
          this.recognitionLang = 'en-US';
          this.recognition.lang = 'en-US';
          if (this._onError) {
            this._onError('Selected speech accent is unsupported in this browser; switched to English (US).');
          }
          return;
        }
        this._failListening(
          'Selected speech language is not supported by this browser speech service. Type your answer below.',
          'ERROR'
        );
        return;
      }
      if (code === 'aborted') {
        this._consecutiveErrorRestarts++;
        if (this._consecutiveErrorRestarts >= 3) {
          this._failListening(
            'Speech recognition was interrupted before capturing speech. Click "Speak Your Answer" to retry or type below.',
            'ERROR'
          );
        }
        return;
      }
      if (code === 'network') {
        this._consecutiveErrorRestarts++;
        if (this._consecutiveErrorRestarts >= 2) {
          this._failListening(
            'Speech recognition network service is unavailable. Live transcription requires Chrome speech connectivity; you can type your answer below.',
            'ERROR'
          );
          return;
        }
        if (this._onError) {
          this._onError('Speech recognition network issue detected. Retaining transcript — retrying speech connection...');
        }
        return;
      }

      this._consecutiveErrorRestarts++;
      if (this._consecutiveErrorRestarts >= 3) {
        this._failListening(
          `Speech recognition encountered an error (${code}). Click "Speak Your Answer" to retry or type below.`,
          'ERROR'
        );
      }
    };

    this.recognition.onend = () => {
      this._recognitionActive = false;
      if (this.isStopping || !this.shouldKeepListening || !this.isListening || epoch !== this._sessionEpoch) {
        if (this._onStopResolve) {
          const resolve = this._onStopResolve;
          this._onStopResolve = null;
          resolve();
        }
        return;
      }

      // Preserve any trailing spoken interim before browser session auto-restarts
      this.commitPendingInterim();
      if (this._onTranscriptUpdate && this.recognizedTranscript) {
        this._onTranscriptUpdate({
          transcript: this.recognizedTranscript,
          rawTranscript: this.rawTranscript,
          interim: '',
          fillers: this.fillerWordsLog,
          pauses: this.pauseEvents,
          lang: this.recognitionLang
        });
      }

      const now = Date.now();
      if (this._lastRestartAt && now - this._lastRestartAt < 600) {
        this._rapidRestartCount++;
      } else {
        this._rapidRestartCount = 0;
      }
      this._lastRestartAt = now;

      if (this._consecutiveErrorRestarts < 4 && this._rapidRestartCount < 5 && this.restartAttempts < 30) {
        this.restartAttempts++;
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null;
          if (!this.shouldKeepListening || !this.isListening || this.isStopping || epoch !== this._sessionEpoch) return;
          try {
            this.recognition.lang = this.recognitionLang;
            this.recognition.start();
          } catch (restartErr) {
            if (restartErr?.name !== 'InvalidStateError') {
              this._failListening(
                'Speech recognition stopped unexpectedly. Click "Speak Your Answer" to retry or type below.',
                'ERROR'
              );
            }
          }
        }, 150);
      } else {
        this._failListening(
          'Speech recognition stopped automatically. Click "Speak Your Answer" to continue speaking or type below.',
          'PAUSED'
        );
      }
    };

    try {
      this.recognition.start();
    } catch (err) {
      if (err?.name === 'InvalidStateError' && !this._recognitionActive) {
        try {
          if (typeof this.recognition.abort === 'function') this.recognition.abort();
          else this.recognition.stop();
        } catch {}
        this._pendingStartTimer = setTimeout(() => {
          this._pendingStartTimer = null;
          if (!this.shouldKeepListening || !this.isListening || this.isStopping || epoch !== this._sessionEpoch) return;
          try {
            this.recognition.lang = this.recognitionLang;
            this.recognition.start();
          } catch (retryErr) {
            console.warn('Recognition retry start failed:', retryErr);
            this._failListening(
              'Could not start speech recognition. Click "Speak Your Answer" to retry or type below.',
              'ERROR'
            );
          }
        }, 180);
      } else if (err?.name !== 'InvalidStateError') {
        console.warn('Error starting SpeechRecognition:', err);
        this._failListening(
          'Could not start speech recognition. Check microphone permissions or type your answer below.',
          'ERROR'
        );
      }
    }
  }

  setupAudioAnalysis(stream, onVolumeUpdate) {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (this.volumeRafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.volumeRafId);
        this.volumeRafId = null;
      }
      if (this.audioContext && typeof this.audioContext.close === 'function') {
        this.audioContext.close().catch(() => {});
      }
      const audioCtx = new AudioCtx();
      this.audioContext = audioCtx;
      if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
        audioCtx.resume().catch(() => {});
      }
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 64;
      source.connect(analyser);

      const bufferLength = analyser.frequencyBinCount;
      const dataArray = new Uint8Array(bufferLength);
      this._audioSilenceMonitoring = audioCtx.state !== 'suspended' && audioCtx.state !== 'closed';

      const updateVolume = () => {
        if (!this.isListening || this.audioContext !== audioCtx) {
          this.volumeRafId = null;
          audioCtx.close().catch(() => {});
          return;
        }
        if (audioCtx.state === 'suspended' || audioCtx.state === 'closed') {
          this._audioSilenceMonitoring = false;
          if (audioCtx.state === 'suspended' && typeof requestAnimationFrame === 'function') {
            this.volumeRafId = requestAnimationFrame(updateVolume);
          } else {
            this.volumeRafId = null;
          }
          return;
        }
        this._audioSilenceMonitoring = true;
        analyser.getByteFrequencyData(dataArray);
        let sum = 0;
        for (let i = 0; i < bufferLength; i++) {
          sum += dataArray[i];
        }
        const average = sum / bufferLength;
        const normalized = Math.min(100, Math.round((average / 128) * 100));

        // Actual vocal silence tracking via Web Audio RMS/energy threshold
        const sampleNow = Date.now();
        if (normalized >= this._silenceThreshold) {
          this._hasDetectedVoice = true;
          if (this._silenceStartAt > 0 && (sampleNow - this._silenceStartAt) > this._pauseGapMs) {
            this.pauseEvents++;
          }
          this._silenceStartAt = 0;
        } else if (this._hasDetectedVoice && this._silenceStartAt === 0) {
          this._silenceStartAt = sampleNow;
        }

        if (onVolumeUpdate) onVolumeUpdate(normalized);
        if (typeof requestAnimationFrame === 'function') {
          this.volumeRafId = requestAnimationFrame(updateVolume);
        }
      };
      updateVolume();
    } catch (e) {
      this._audioSilenceMonitoring = false;
      console.warn('Web Audio volume meter unsupported:', e);
    }
  }

  detectFillerWords(textChunk) {
    if (!textChunk) return;
    const fillerPatterns = [
      /\b(um|uh|er|ah)\b/gi,
      /\b(like)\b(?=\s+[a-z])/gi,
      /\b(you know)\b/gi,
      /\b(basically)\b/gi,
      /\b(actually)\b/gi,
      /\b(sort of|kind of)\b/gi,
      /\b(i mean)\b/gi
    ];

    fillerPatterns.forEach(pattern => {
      const matches = textChunk.match(pattern);
      if (matches) {
        matches.forEach(word => {
          this.fillerWordsLog.push(word.toLowerCase());
        });
      }
    });
  }

  reset() {
    this._sessionEpoch++;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this._pendingStartTimer) {
      clearTimeout(this._pendingStartTimer);
      this._pendingStartTimer = null;
    }
    this.shouldKeepListening = false;
    this.isListening = false;
    this.isStopping = false;
    this._recognitionActive = false;
    this.rawTranscript = '';
    this.recognizedTranscript = '';
    this.latestInterimRaw = '';
    this.latestInterimNormalized = '';
    this.fillerWordsLog = [];
    this.pauseEvents = 0;
    this.audioChunks = [];
    this.recordedAudioBlob = null;
    this.recordedAudioUrl = null;
    this.recordedAudioMimeType = '';
    this.firstWordTime = 0;
    this.answerStartTime = 0;
    this.lastSpeechTimestamp = 0;
    this._silenceStartAt = 0;
    this._hasDetectedVoice = false;
    this._audioSilenceMonitoring = false;
    if (this.recognition) {
      try { this.recognition.stop(); } catch (e) {}
    }
    this._releaseAudioCapture({ preserveStream: false });
  }

  async _finishRecording({ preserveTranscript = false } = {}) {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this._pendingStartTimer) {
      clearTimeout(this._pendingStartTimer);
      this._pendingStartTimer = null;
    }

    const wasListening = this.isListening;
    this.shouldKeepListening = false;
    this.isListening = false;
    this.isStopping = true;
    this.answerEndTime = Date.now();

    if (this.recognition && wasListening) {
      let flushTimer = null;
      const waitEndPromise = new Promise((resolve) => {
        const done = () => {
          if (flushTimer) {
            clearTimeout(flushTimer);
            flushTimer = null;
          }
          resolve();
        };
        this._onStopResolve = done;
        flushTimer = setTimeout(() => {
          flushTimer = null;
          if (this._onStopResolve === done) {
            this._onStopResolve = null;
            resolve();
          }
        }, 180);
      });
      try {
        this.recognition.stop();
        await waitEndPromise;
      } catch {
        if (flushTimer) clearTimeout(flushTimer);
        this._onStopResolve = null;
      }
    }
    this.isStopping = false;

    // Commit any trailing unfinalized interim speech so fast Submit/Pause doesn't drop final words
    this.commitPendingInterim();

    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      const stopWait = this._mediaRecorderStopPromise;
      let stopTimeoutId = null;
      const timeoutPromise = new Promise((resolve) => {
        stopTimeoutId = setTimeout(resolve, 350);
      });
      try {
        this.mediaRecorder.stop();
        if (stopWait) {
          await Promise.race([stopWait, timeoutPromise]);
        }
      } catch (e) {} finally {
        if (stopTimeoutId) clearTimeout(stopTimeoutId);
      }
    } else if (!preserveTranscript && this.mediaStream) {
      try {
        this.mediaStream.getTracks().forEach(t => t.stop());
      } catch (e) {}
      this.mediaStream = null;
    }

    // Trailing silence measurement up to stop/pause timestamp when Web Audio monitoring is active
    if (this._audioSilenceMonitoring && this._hasDetectedVoice && this._silenceStartAt > 0) {
      if ((this.answerEndTime - this._silenceStartAt) > this._pauseGapMs) {
        this.pauseEvents++;
      }
    }
    this._silenceStartAt = 0;
    this._audioSilenceMonitoring = false;
    this.lastSpeechTimestamp = 0;

    const currentTranscript = (this.recognizedTranscript || '').trim();
    const currentRawTranscript = (this.rawTranscript || '').trim();
    const durationSec = Math.max(1, ((this.answerEndTime - (this.firstWordTime || this.questionStartTime || this.answerEndTime)) / 1000));
    const responseDelaySec = (this.firstWordTime && this.questionStartTime)
      ? parseFloat(((this.firstWordTime - this.questionStartTime) / 1000).toFixed(1))
      : null;

    const words = currentTranscript.split(/\s+/).filter(Boolean);
    const wordCount = words.length;
    const avgPaceWpm = Math.round((wordCount / (durationSec / 60))) || 0;
    const fillerWords = [...this.fillerWordsLog];
    const pausesCount = this.pauseEvents;
    const audioUrl = this.recordedAudioUrl;
    const audioMimeType = this.recordedAudioMimeType || '';

    this._releaseAudioCapture({ preserveStream: preserveTranscript });

    if (!preserveTranscript) {
      // CRITICAL RESET: Wipe transcript buffer immediately so previous answers NEVER leak to the next question
      this.rawTranscript = '';
      this.recognizedTranscript = '';
      this.latestInterimRaw = '';
      this.latestInterimNormalized = '';
      this.fillerWordsLog = [];
      this.pauseEvents = 0;
      this._hasDetectedVoice = false;
      this.audioChunks = [];
      this.firstWordTime = 0;
      this.recordedAudioUrl = null;
    }

    return {
      transcript: currentTranscript,
      rawTranscript: currentRawTranscript,
      wordCount,
      durationSec: Math.round(durationSec),
      responseDelaySec,
      avgPaceWpm,
      fillerWordsCount: fillerWords.length,
      fillerWordsList: Array.from(new Set(fillerWords)),
      pausesCount,
      audioUrl,
      audioMimeType,
      lang: this.recognitionLang
    };
  }

  async pauseCandidateRecording() {
    return this._finishRecording({ preserveTranscript: true });
  }

  async stopCandidateRecording() {
    return this._finishRecording({ preserveTranscript: false });
  }
}
