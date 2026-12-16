/**
 * Shared UI helpers for Live Voice & Video Interview screens
 * (used by both activeInterview.js and demoInterview.js).
 */

/**
 * Maps a raw hex semantic color to a theme-aware tone suffix.
 * @param {string} hex
 * @returns {'emerald'|'amber'|'cyan'|'rose'|'muted'}
 */
export function resolveMetricTone(hex) {
  if (hex === '#10b981' || hex === '#34d399') return 'emerald';
  if (hex === '#f59e0b') return 'amber';
  if (hex === '#38bdf8') return 'cyan';
  if (hex === '#ef4444') return 'rose';
  return 'muted';
}

/**
 * Renders the 4 vision telemetry metric cards using semantic CSS classes
 * so Dark Mode and Light Mode stay high-contrast without inline dark fills.
 * @param {object} faceResult
 * @returns {string}
 */
export function renderTelemetryMetricsHTML(faceResult = {}) {
  const isDetected = Boolean(faceResult.faceDetected);

  let presenceLabel = 'No Face Detected';
  let presenceTone = 'rose';
  let presenceIcon = '⚠️';

  if (isDetected) {
    const confPct = Math.round((faceResult.detectionConfidence || 0.95) * 100);
    presenceLabel = `Face Verified (${confPct}%)`;
    presenceTone = 'emerald';
    presenceIcon = '👤';
  } else if (faceResult.state === 'MULTIPLE_FACES') {
    presenceLabel = 'Multiple Faces Detected';
    presenceTone = 'amber';
    presenceIcon = '👥';
  } else if (faceResult.state === 'LOW_CONFIDENCE') {
    presenceLabel = 'Detection Uncertain';
    presenceTone = 'amber';
    presenceIcon = '⚠️';
  } else if (faceResult.state === 'CAMERA_UNAVAILABLE') {
    presenceLabel = 'Camera Offline';
    presenceTone = 'muted';
    presenceIcon = '📷';
  } else if (faceResult.state === 'DETECTOR_UNAVAILABLE') {
    presenceLabel = 'Detector Unavailable';
    presenceTone = 'amber';
    presenceIcon = '⚠️';
  } else if (faceResult.state === 'INITIALIZING') {
    presenceLabel = 'Initializing Model...';
    presenceTone = 'cyan';
    presenceIcon = '🔄';
  }

  const composureVal = isDetected && faceResult.composureScore !== null ? `${faceResult.composureScore}%` : '—';
  const composureWidth = isDetected && faceResult.composureScore !== null ? `${faceResult.composureScore}%` : '0%';
  const demeanorLabel = isDetected ? (faceResult.dominantState || 'Confident & Composed') : 'Unavailable';
  const demeanorTone = isDetected ? resolveMetricTone(faceResult.dominantColor || '#10b981') : 'muted';

  const eyeContactVal = isDetected && faceResult.eyeContactScore !== null ? `${faceResult.eyeContactScore}%` : '—';
  const eyeContactWidth = isDetected && faceResult.eyeContactScore !== null ? `${faceResult.eyeContactScore}%` : '0%';
  const eyeContactTone = isDetected ? 'cyan' : 'muted';

  const stabilityVal = isDetected && faceResult.stabilityScore !== null ? `${faceResult.stabilityScore}%` : '—';
  const stabilityWidth = isDetected && faceResult.stabilityScore !== null ? `${faceResult.stabilityScore}%` : '0%';
  const stabilityTone = isDetected ? 'purple' : 'muted';

  const presencePct = faceResult.facePresencePct ?? 0;

  return `
    <!-- Face Presence & Proctoring Status -->
    <div class="active-metric-card">
      <div class="active-metric-header">
        <span class="active-metric-label">
          <span>${presenceIcon}</span> Face Presence
        </span>
        <span class="active-metric-value is-tone-${presenceTone}">
          ${presenceLabel}
        </span>
      </div>
      <div class="active-metric-track">
        <div class="active-metric-fill is-tone-${presenceTone}" style="width: ${presencePct}%;"></div>
      </div>
    </div>

    <!-- Facial Composure & Demeanor -->
    <div class="active-metric-card">
      <div class="active-metric-header">
        <span class="active-metric-label active-metric-label-truncate">
          <span>${isDetected ? (faceResult.dominantIcon || '👔') : '—'}</span> Composure: <span class="active-metric-state is-tone-${demeanorTone}">${demeanorLabel}</span>
        </span>
        <span class="active-metric-value is-tone-${demeanorTone}">${composureVal}</span>
      </div>
      <div class="active-metric-track">
        <div class="active-metric-fill is-tone-${demeanorTone}" style="width: ${composureWidth};"></div>
      </div>
    </div>

    <!-- Eye Contact Alignment -->
    <div class="active-metric-card">
      <div class="active-metric-header">
        <span class="active-metric-label">
          <span>👁️</span> Eye Contact Poise
        </span>
        <span class="active-metric-value is-tone-${eyeContactTone}">${eyeContactVal}</span>
      </div>
      <div class="active-metric-track">
        <div class="active-metric-fill is-tone-cyan" style="width: ${eyeContactWidth};"></div>
      </div>
    </div>

    <!-- Head & Posture Stability -->
    <div class="active-metric-card">
      <div class="active-metric-header">
        <span class="active-metric-label">
          <span>🎥</span> Posture Stability
        </span>
        <span class="active-metric-value is-tone-${stabilityTone}">${stabilityVal}</span>
      </div>
      <div class="active-metric-track">
        <div class="active-metric-fill is-tone-purple" style="width: ${stabilityWidth};"></div>
      </div>
    </div>

    <div class="active-metric-footer">
      <span>Real-time Vision Proctoring</span>
      <span>${presencePct}% active presence</span>
    </div>
  `;
}

/**
 * Updates a live transcript element's semantic state class and text
 * without leaving stale inline colors that fight theme CSS rules.
 * @param {HTMLElement|null} transcriptEl
 * @param {'standby'|'listening'|'live'} mode
 * @param {string} text
 */
export function setTranscriptBoxState(transcriptEl, mode, text) {
  if (!transcriptEl) return;
  const stateClass = mode === 'live'
    ? 'is-live-transcript'
    : (mode === 'listening' ? 'is-listening' : 'is-standby');
  transcriptEl.className = `active-transcript-content ${stateClass}`;
  transcriptEl.style.color = '';
  transcriptEl.style.fontStyle = '';
  if (typeof text === 'string') {
    transcriptEl.textContent = text;
  }
}

export function renderSpeechLangOptionsHTML(selectedLang = 'en-IN', langs = []) {
  return (langs || [])
    .map((item) => {
      const sel = item.code === selectedLang ? ' selected' : '';
      return `<option value="${item.code}"${sel}>${item.label}</option>`;
    })
    .join('');
}

export function setSpeechWarningState(warningEl, message) {
  if (!warningEl) return;
  const clean = String(message || '').trim();
  if (clean) {
    warningEl.textContent = clean;
    warningEl.style.display = 'block';
  } else {
    warningEl.textContent = '';
    warningEl.style.display = 'none';
  }
}

/**
 * Checks whether a MediaStream still has at least one live (non-ended) track.
 * @param {MediaStream|null|undefined} stream
 * @returns {boolean}
 */
export function isMediaStreamLive(stream) {
  if (!stream) return false;
  if (stream.active === false) return false;
  const tracks = typeof stream.getVideoTracks === 'function'
    ? stream.getVideoTracks()
    : (typeof stream.getTracks === 'function' ? stream.getTracks() : null);
  if (!Array.isArray(tracks) || tracks.length === 0) {
    return Boolean(stream.active);
  }
  return tracks.some((t) => t && t.readyState !== 'ended');
}

/**
 * Produces user-actionable diagnostic copy for getUserMedia camera failures.
 * @param {any} err
 * @param {object|undefined} navigatorObj
 * @returns {{ title: string, detail: string }}
 */
export function describeCameraError(err, navigatorObj = globalThis?.navigator) {
  if (!navigatorObj?.mediaDevices || typeof navigatorObj.mediaDevices.getUserMedia !== 'function') {
    return {
      title: 'Camera not accessible',
      detail: 'Camera API unavailable. Open InterviewIQ via localhost or HTTPS.'
    };
  }
  const name = String(err?.name || '');
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return {
      title: 'Camera permission blocked',
      detail: 'Allow camera access in browser site settings, then click Retry.'
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      title: 'No camera detected',
      detail: 'Connect a webcam and click Retry.'
    };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return {
      title: 'Camera in use or busy',
      detail: 'Close other apps/tabs using the webcam, then click Retry.'
    };
  }
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return {
      title: 'Camera format unsupported',
      detail: 'Your camera rejected the requested resolution. Click Retry.'
    };
  }
  return {
    title: 'Camera not accessible',
    detail: 'Check camera permission and hardware connection, then click Retry.'
  };
}

/**
 * Acquires a video-only MediaStream, falling back cleanly to `{ video: true, audio: false }`
 * when resolution or facingMode constraints are rejected by the hardware/driver.
 */
export async function acquireWebcamStream({
  navigatorObj = globalThis?.navigator,
  constraints = { video: { width: { ideal: 480 }, height: { ideal: 360 }, facingMode: 'user' }, audio: false }
} = {}) {
  if (!navigatorObj?.mediaDevices || typeof navigatorObj.mediaDevices.getUserMedia !== 'function') {
    const unsupportedErr = new Error('navigator.mediaDevices.getUserMedia is not available in this browser context.');
    unsupportedErr.name = 'MediaDevicesUnsupportedError';
    throw unsupportedErr;
  }

  try {
    return await navigatorObj.mediaDevices.getUserMedia(constraints);
  } catch (err) {
    const name = String(err?.name || '');
    const canFallback =
      name === 'OverconstrainedError' ||
      name === 'ConstraintNotSatisfiedError' ||
      name === 'TypeError' ||
      name === 'AbortError' ||
      name === 'NotFoundError';
    if (!canFallback) {
      throw err;
    }
    return await navigatorObj.mediaDevices.getUserMedia({ video: true, audio: false });
  }
}

/**
 * Attaches a live MediaStream to a `<video>` element, ensures visible playback,
 * and hides any fallback overlay.
 */
export function attachVideoStreamToElement(videoEl, stream, fallbackEl = null, onFrameReady = null) {
  if (fallbackEl && fallbackEl.style) {
    fallbackEl.style.display = 'none';
  }
  if (!videoEl) return;
  if (videoEl.style) {
    videoEl.style.display = 'block';
  }
  videoEl.muted = true;
  videoEl.autoplay = true;
  videoEl.playsInline = true;
  if (typeof videoEl.setAttribute === 'function') {
    videoEl.setAttribute('muted', '');
    videoEl.setAttribute('autoplay', '');
    videoEl.setAttribute('playsinline', '');
  }

  if (videoEl.srcObject !== stream) {
    videoEl.srcObject = stream;
  }

  if (typeof onFrameReady === 'function') {
    if (typeof videoEl.readyState === 'number' && videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
      onFrameReady();
    } else if (typeof videoEl.addEventListener === 'function') {
      const handleReady = () => {
        if (videoEl.videoWidth > 0) {
          onFrameReady();
        }
      };
      videoEl.addEventListener('loadedmetadata', handleReady, { once: true });
      videoEl.addEventListener('canplay', handleReady, { once: true });
      videoEl.addEventListener('playing', handleReady, { once: true });
    }
  }

  if (typeof videoEl.play === 'function') {
    const playPromise = videoEl.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {});
    }
  }
}

/**
 * Stops every track on a MediaStream and detaches it from any bound `<video>` element.
 */
export function stopAndClearMediaStream(stream, videoEl = null) {
  if (stream && typeof stream.getTracks === 'function') {
    try {
      stream.getTracks().forEach((t) => {
        try { t.stop(); } catch {}
      });
    } catch {}
  }
  if (videoEl && 'srcObject' in videoEl) {
    try { videoEl.srcObject = null; } catch {}
  }
}
