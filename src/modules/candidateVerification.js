import { API_BASE, getAuthHeaders } from './auth.js';

export const VerificationEventType = {
  FACE_NOT_DETECTED: 'FACE_NOT_DETECTED',
  MULTIPLE_FACES_DETECTED: 'MULTIPLE_FACES_DETECTED',
  VOICE_ACTIVITY_DETECTED: 'VOICE_ACTIVITY_DETECTED',
  PROLONGED_SILENCE: 'PROLONGED_SILENCE',
  POTENTIAL_SPEAKER_MISMATCH: 'POTENTIAL_SPEAKER_MISMATCH',
  VERIFICATION_INCONCLUSIVE: 'VERIFICATION_INCONCLUSIVE'
};

export const VerificationStatus = {
  CONSISTENT: 'Consistent',
  POTENTIAL_MISMATCH: 'Potential Mismatch',
  INCONCLUSIVE: 'Inconclusive',
  NOT_AVAILABLE: 'Not Available'
};

const STORAGE_VERIFICATION_QUEUE_PREFIX = 'ai_interview_ver_queue_v1_';
const STORAGE_VERIFICATION_RECOVERY_PREFIX = 'ai_interview_ver_rec_v1_';

export function saveVerificationRecovery(scopeKey, events = [], storage = defaultGetStorage('localStorage')) {
  try {
    if (!storage || typeof storage.setItem !== 'function' || !scopeKey) return false;
    storage.setItem(`${STORAGE_VERIFICATION_RECOVERY_PREFIX}${scopeKey}`, JSON.stringify(events));
    return true;
  } catch {
    return false;
  }
}

export function loadVerificationRecovery(scopeKey, storage = defaultGetStorage('localStorage')) {
  try {
    if (!storage || typeof storage.getItem !== 'function' || !scopeKey) return [];
    const raw = storage.getItem(`${STORAGE_VERIFICATION_RECOVERY_PREFIX}${scopeKey}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function clearVerificationRecovery(scopeKey, storage = defaultGetStorage('localStorage')) {
  try {
    if (!storage || typeof storage.removeItem !== 'function' || !scopeKey) return false;
    storage.removeItem(`${STORAGE_VERIFICATION_RECOVERY_PREFIX}${scopeKey}`);
    return true;
  } catch {
    return false;
  }
}

function escapeVerHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function defaultGetStorage(kind = 'localStorage') {
  try {
    return globalThis?.[kind] || null;
  } catch {
    return null;
  }
}

function resolveAuthHeaders(headersProvider) {
  try {
    if (typeof headersProvider === 'function') return headersProvider();
    if (defaultGetStorage('localStorage')) return getAuthHeaders();
  } catch {
    // Fallback below
  }
  return { 'Content-Type': 'application/json' };
}

// ==================== Mouth ROI Motion & Quality Analysis ====================

/**
 * Extracts illumination-normalized luminance samples strictly from the lower-face
 * mouth ROI bounding box. Stores no raw image frames or biometric face descriptors.
 */
export function extractMouthRoiMetrics(pixels, width, height, normBox) {
  if (!pixels || !pixels.length || !width || !height || !normBox) {
    return { valid: false, normalized: null, meanLuma: 0, illumOk: false };
  }
  const bx = Number(normBox.x) || 0;
  const by = Number(normBox.y) || 0;
  const bw = Number(normBox.width) || 0;
  const bh = Number(normBox.height) || 0;
  if (bw <= 0.04 || bh <= 0.04) {
    return { valid: false, normalized: null, meanLuma: 0, illumOk: false };
  }

  const cx = bx + bw * 0.5;
  const x1 = Math.max(0, Math.floor((cx - bw * 0.22) * width));
  const x2 = Math.min(width, Math.ceil((cx + bw * 0.22) * width));
  const y1 = Math.max(0, Math.floor((by + bh * 0.58) * height));
  const y2 = Math.min(height, Math.ceil((by + bh * 0.88) * height));

  const roiW = x2 - x1;
  const roiH = y2 - y1;
  if (roiW < 2 || roiH < 2) {
    return { valid: false, normalized: null, meanLuma: 0, illumOk: false };
  }

  const rawLumas = [];
  let sum = 0;
  for (let y = y1; y < y2; y++) {
    for (let x = x1; x < x2; x++) {
      const idx = (y * width + x) * 4;
      const lum = 0.299 * (pixels[idx] || 0) + 0.587 * (pixels[idx + 1] || 0) + 0.114 * (pixels[idx + 2] || 0);
      rawLumas.push(lum);
      sum += lum;
    }
  }

  const meanLuma = sum / Math.max(1, rawLumas.length);
  const illumOk = meanLuma >= 24 && meanLuma <= 240;
  const normalized = rawLumas.map((v) => v - meanLuma);

  return {
    valid: true,
    normalized,
    roiW,
    roiH,
    meanLuma,
    illumOk
  };
}

/**
 * Estimates normalized mouth-region movement intensity [0..1] between consecutive
 * stabilized ROI vectors while compensating for rigid head shift and lighting changes.
 */
export function computeMouthMotionScore(prevRoi, currRoi, headShiftPx = 0) {
  if (!prevRoi?.valid || !currRoi?.valid || !prevRoi.normalized || !currRoi.normalized) {
    return { valid: false, mouthMotion: 0, illumOk: Boolean(currRoi?.illumOk) };
  }
  if (!prevRoi.illumOk || !currRoi.illumOk) {
    return { valid: false, mouthMotion: 0, illumOk: false };
  }

  const n = Math.min(prevRoi.normalized.length, currRoi.normalized.length);
  if (n < 4) {
    return { valid: false, mouthMotion: 0, illumOk: true };
  }

  let absDiffSum = 0;
  for (let i = 0; i < n; i++) {
    absDiffSum += Math.abs(currRoi.normalized[i] - prevRoi.normalized[i]);
  }
  const mad = absDiffSum / n;
  // Normalize 0..18 luma delta into [0..1] and subtract slight head motion noise
  const rawScore = Math.min(1, mad / 14.0);
  const headNoiseCompensation = Math.min(0.35, Math.max(0, Number(headShiftPx) || 0) * 0.015);
  const mouthMotion = parseFloat(Math.max(0, rawScore - headNoiseCompensation).toFixed(3));

  return { valid: true, mouthMotion, illumOk: true };
}

// ==================== API Fetch & Report Helpers ====================

export async function fetchInterviewVerificationEvents(interviewId, {
  apiBase = API_BASE,
  fetchFn = globalThis?.fetch,
  getHeaders = null
} = {}) {
  if (!interviewId || typeof fetchFn !== 'function') {
    return { success: false, events: [], summary: null };
  }
  try {
    const res = await fetchFn(`${apiBase}/interviews/${encodeURIComponent(interviewId)}/verification-events`, {
      method: 'GET',
      headers: resolveAuthHeaders(getHeaders)
    });
    if (!res.ok) return { success: false, events: [], summary: null };
    const data = await res.json();
    return {
      success: Boolean(data?.success),
      events: Array.isArray(data?.events) ? data.events : [],
      summary: data?.summary || null
    };
  } catch {
    return { success: false, events: [], summary: null };
  }
}

export async function fetchDemoVerificationEvents(demoSessionId, demoToken, {
  apiBase = API_BASE,
  fetchFn = globalThis?.fetch
} = {}) {
  if (!demoSessionId || !demoToken || typeof fetchFn !== 'function') {
    return { success: false, events: [], summary: null };
  }
  try {
    const res = await fetchFn(`${apiBase}/demo/sessions/${encodeURIComponent(demoSessionId)}/verification-events`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'X-Demo-Session-Token': demoToken
      }
    });
    if (!res.ok) return { success: false, events: [], summary: null };
    const data = await res.json();
    return {
      success: Boolean(data?.success),
      events: Array.isArray(data?.events) ? data.events : [],
      summary: data?.summary || null
    };
  } catch {
    return { success: false, events: [], summary: null };
  }
}

export function formatVerificationEventLabel(eventType) {
  switch (String(eventType || '').toUpperCase()) {
    case VerificationEventType.FACE_NOT_DETECTED:
      return 'Face Not Detected';
    case VerificationEventType.MULTIPLE_FACES_DETECTED:
      return 'Multiple Faces Observed';
    case VerificationEventType.VOICE_ACTIVITY_DETECTED:
      return 'Voice Activity Detected';
    case VerificationEventType.PROLONGED_SILENCE:
      return 'Prolonged Silence During Answer';
    case VerificationEventType.POTENTIAL_SPEAKER_MISMATCH:
      return 'Potential Face–Voice Mismatch';
    case VerificationEventType.VERIFICATION_INCONCLUSIVE:
    default:
      return 'Inconclusive Signal';
  }
}

export function formatReviewStatusLabel(reviewStatus) {
  switch (String(reviewStatus || '').toLowerCase()) {
    case 'pending_review':
      return 'Pending Review';
    case 'inconclusive':
      return 'Inconclusive';
    case 'not_applicable':
      return 'Not Available';
    case 'observed':
    default:
      return 'Observed';
  }
}

export function summarizeVerificationEventsLocal(events = [], meta = {}) {
  const list = Array.isArray(events) ? events : [];
  const counts = {
    [VerificationEventType.FACE_NOT_DETECTED]: 0,
    [VerificationEventType.MULTIPLE_FACES_DETECTED]: 0,
    [VerificationEventType.VOICE_ACTIVITY_DETECTED]: 0,
    [VerificationEventType.PROLONGED_SILENCE]: 0,
    [VerificationEventType.POTENTIAL_SPEAKER_MISMATCH]: 0,
    [VerificationEventType.VERIFICATION_INCONCLUSIVE]: 0
  };
  let totalSilenceSec = 0;
  let totalMismatchSec = 0;
  const confidences = [];

  for (const ev of list) {
    if (ev?.event_type in counts) counts[ev.event_type] += 1;
    if (typeof ev?.confidence === 'number') confidences.push(ev.confidence);
    if (typeof ev?.duration_sec === 'number' && ev.duration_sec >= 0) {
      if (ev.event_type === VerificationEventType.PROLONGED_SILENCE) totalSilenceSec += ev.duration_sec;
      if (ev.event_type === VerificationEventType.POTENTIAL_SPEAKER_MISMATCH) totalMismatchSec += ev.duration_sec;
    }
  }

  let associationStatus = meta.associationStatus || null;
  if (!associationStatus) {
    if (meta.consentGranted === false) {
      associationStatus = VerificationStatus.NOT_AVAILABLE;
    } else if (counts[VerificationEventType.POTENTIAL_SPEAKER_MISMATCH] > 0) {
      associationStatus = VerificationStatus.POTENTIAL_MISMATCH;
    } else if (meta.consistentWindows > 0 || (counts[VerificationEventType.VOICE_ACTIVITY_DETECTED] > 0 && counts[VerificationEventType.VERIFICATION_INCONCLUSIVE] === 0)) {
      associationStatus = VerificationStatus.CONSISTENT;
    } else if (counts[VerificationEventType.VERIFICATION_INCONCLUSIVE] > 0) {
      associationStatus = VerificationStatus.INCONCLUSIVE;
    } else if (meta.cameraAvailable === false || meta.microphoneAvailable === false || list.length === 0) {
      associationStatus = VerificationStatus.NOT_AVAILABLE;
    } else {
      associationStatus = VerificationStatus.INCONCLUSIVE;
    }
  }

  let facePresenceStatus = meta.facePresenceStatus || null;
  if (!facePresenceStatus) {
    if (meta.consentGranted === false || meta.cameraAvailable === false) {
      facePresenceStatus = VerificationStatus.NOT_AVAILABLE;
    } else if (counts[VerificationEventType.FACE_NOT_DETECTED] === 0) {
      facePresenceStatus = 'Present';
    } else {
      facePresenceStatus = 'Intermittent';
    }
  }

  return {
    totalVerificationEvents: list.length,
    faceNotDetectedCount: counts[VerificationEventType.FACE_NOT_DETECTED],
    multipleFacesCount: counts[VerificationEventType.MULTIPLE_FACES_DETECTED],
    voiceActivityCount: counts[VerificationEventType.VOICE_ACTIVITY_DETECTED],
    prolongedSilenceCount: counts[VerificationEventType.PROLONGED_SILENCE],
    potentialMismatchCount: counts[VerificationEventType.POTENTIAL_SPEAKER_MISMATCH],
    inconclusiveCount: counts[VerificationEventType.VERIFICATION_INCONCLUSIVE],
    totalSilenceDurationSec: totalSilenceSec,
    totalMismatchDurationSec: totalMismatchSec,
    averageConfidence: confidences.length
      ? parseFloat((confidences.reduce((a, b) => a + b, 0) / confidences.length).toFixed(3))
      : null,
    associationStatus,
    facePresenceStatus
  };
}

export function renderCandidateVerificationSectionHtml(report, fetchedVerification = null) {
  const events = Array.isArray(fetchedVerification?.events) && fetchedVerification.events.length > 0
    ? fetchedVerification.events
    : (Array.isArray(report?.verificationEvents) ? report.verificationEvents : []);
  const summary = fetchedVerification?.summary
    || report?.verificationSummary
    || summarizeVerificationEventsLocal(events);

  const assocStatus = summary?.associationStatus || VerificationStatus.NOT_AVAILABLE;
  const pillClass = assocStatus === VerificationStatus.CONSISTENT
    ? 'is-clean'
    : (assocStatus === VerificationStatus.POTENTIAL_MISMATCH ? 'is-warn' : 'is-info');

  const faceStatus = summary?.facePresenceStatus
    || (report?.proctoring?.presencePct > 0 ? 'Present' : (summary?.totalVerificationEvents ? 'Observed' : VerificationStatus.NOT_AVAILABLE));

  return `
    <section class="glass-card iq-focus-report-card iq-ver-report-card" id="candidate-verification-report-section" aria-labelledby="candidate-verification-heading">
      <div class="iq-focus-report-header">
        <div>
          <span class="badge badge-cyan iq-focus-report-badge">
            Candidate Presence &amp; Speaker Verification
          </span>
          <h3 id="candidate-verification-heading" class="iq-focus-report-title">
            Face Presence, Voice Activity &amp; Audiovisual Sync Summary
          </h3>
        </div>
        <div class="iq-focus-report-pill-row">
          <span class="badge iq-focus-stat-pill ${pillClass}" id="verification-association-badge">
            Association: ${escapeVerHtml(assocStatus)}
          </span>
          ${typeof summary?.averageConfidence === 'number' ? `
            <span class="badge iq-focus-stat-pill is-info" id="verification-confidence-badge">
              Avg Confidence: ${Math.round(summary.averageConfidence * 100)}%
            </span>
          ` : ''}
        </div>
      </div>

      <div class="iq-focus-metrics-grid iq-ver-metrics-grid">
        <div class="iq-focus-metric-box">
          <div class="iq-focus-metric-value" id="ver-face-presence-val">${escapeVerHtml(faceStatus)}</div>
          <div class="iq-focus-metric-label">Face Presence (${summary?.faceNotDetectedCount ?? 0} absence)</div>
        </div>
        <div class="iq-focus-metric-box">
          <div class="iq-focus-metric-value" id="ver-multi-face-val">${summary?.multipleFacesCount ?? 0}</div>
          <div class="iq-focus-metric-label">Multiple-Face Observations</div>
        </div>
        <div class="iq-focus-metric-box">
          <div class="iq-focus-metric-value" id="ver-voice-val">${summary?.voiceActivityCount ?? 0}</div>
          <div class="iq-focus-metric-label">Voice Activity (${summary?.prolongedSilenceCount ?? 0} prolonged silence)</div>
        </div>
        <div class="iq-focus-metric-box">
          <div class="iq-focus-metric-value" id="ver-mismatch-val">${summary?.potentialMismatchCount ?? 0}</div>
          <div class="iq-focus-metric-label">Potential Mismatches (${summary?.inconclusiveCount ?? 0} inconclusive)</div>
        </div>
      </div>

      ${events.length === 0 ? `
        <div class="iq-focus-empty-note iq-ver-empty-note" id="verification-empty-note">
          <span>${assocStatus === VerificationStatus.NOT_AVAILABLE
            ? 'ℹ️ Audiovisual verification was unavailable or skipped (camera/microphone permission denied or verification disabled). Interview evaluation remained uninterrupted.'
            : '✓ No anomalous verification incidents were recorded during this session.'}</span>
        </div>
      ` : `
        <div class="iq-focus-table-wrap">
          <table class="iq-focus-events-table" aria-label="Candidate presence and verification observations">
            <thead>
              <tr>
                <th>#</th>
                <th>Observation</th>
                <th>Recorded At</th>
                <th>Duration</th>
                <th>Confidence</th>
                <th>Review Status</th>
              </tr>
            </thead>
            <tbody>
              ${events.map((ev, idx) => {
                const ts = ev.event_timestamp ? new Date(ev.event_timestamp).toLocaleString() : 'Recorded';
                const durText = typeof ev.duration_sec === 'number' ? `${ev.duration_sec}s` : '—';
                const confText = typeof ev.confidence === 'number' ? `${Math.round(ev.confidence * 100)}%` : '—';
                const revStatus = formatReviewStatusLabel(ev.review_status);
                const pillTone = ev.review_status === 'pending_review' ? 'is-pending' : (ev.review_status === 'observed' ? 'is-ack' : '');
                return `
                  <tr>
                    <td>${escapeVerHtml(ev.event_sequence ?? idx + 1)}</td>
                    <td>
                      <div>${escapeVerHtml(formatVerificationEventLabel(ev.event_type))}</div>
                      ${ev.signal_summary ? `<div class="iq-ver-signal-note">${escapeVerHtml(ev.signal_summary)}</div>` : ''}
                    </td>
                    <td>${escapeVerHtml(ts)}</td>
                    <td>${escapeVerHtml(durText)}</td>
                    <td>${escapeVerHtml(confText)}</td>
                    <td>
                      <span class="iq-focus-ack-pill ${pillTone}">${escapeVerHtml(revStatus)}</span>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      `}

      <div class="iq-focus-report-footnote">
        <span>ℹ️ Candidate verification observes face presence and voice-lip alignment during active answers. Potential mismatches or inconclusive signals indicate conditions requiring human review—never automatic proof of misconduct—and do not alter interview scores. Raw video, audio, and facial templates are never stored.</span>
      </div>
    </section>
  `;
}

// ==================== Main Candidate Verification Controller ====================

export function createCandidateVerificationController({
  interviewId,
  attemptNumber = 1,
  userId = 'anonymous',
  sessionMode = 'interview', // 'interview' | 'demo'
  demoToken = null,
  consentGranted = true,
  initialEvents = [],
  apiBase = API_BASE,
  fetchFn = globalThis?.fetch,
  getHeaders = null,
  storage = defaultGetStorage('localStorage'),
  onStatusChange = null,
  nowFn = () => Date.now(),
  // Tunable thresholds
  sustainedNoFaceMs = 4500,
  sustainedMultiFaceMs = 2500,
  thinkingGraceMs = 4000,
  prolongedSilenceMs = 12000,
  syncWindowMs = 3500,
  sustainedMismatchMs = 3000,
  speechLevelThreshold = 16,
  speechDeltaAboveFloor = 9,
  minFaceConfidence = 0.65,
  minMismatchFaceConfidence = 0.72,
  mouthMotionSpeakingMin = 0.14,
  mouthMotionStaticMax = 0.06
} = {}) {
  const isDemoMode = sessionMode === 'demo';
  const queueOwnerKey = isDemoMode
    ? `demo_${String(interviewId || 'guest')}`
    : `${String(userId || 'anonymous')}_${String(interviewId || 'active')}`;

  let active = false;
  let stopped = false;
  let phase = 'INTERVIEWER_SPEAKING'; // 'INTERVIEWER_SPEAKING' | 'THINKING_GRACE' | 'CANDIDATE_ANSWER' | 'PAUSED' | 'EVALUATING'
  let answerPhaseStartMs = 0;
  let manualTypingActive = false;
  let cameraAvailable = Boolean(consentGranted);
  let microphoneAvailable = Boolean(consentGranted);

  let noFaceStartMs = 0;
  let openNoFaceEvent = null;
  let multiFaceStartMs = 0;
  let openMultiFaceEvent = null;
  let silenceStartMs = 0;
  let openSilenceEvent = null;
  let voiceBurstStartMs = 0;
  let openVoiceEvent = null;
  let lastVoiceActivityAtMs = 0;
  let mismatchStartMs = 0;
  let openMismatchEvent = null;
  let lastInconclusiveAtMs = -Infinity;

  let consistentWindows = 0;
  let inconclusiveWindows = 0;
  let noiseFloor = 6;
  let prevRoi = null;
  let lastFaceCentroid = null;
  let lastSyncEvalMs = 0;

  let visualBuffer = []; // bounded rolling window of { t, faceDetected, faceCount, confidence, mouthMotion, illumOk }
  let audioBuffer = [];  // bounded rolling window of { t, level, isSpeech, phase }
  const recovered = (Array.isArray(initialEvents) && initialEvents.length > 0)
    ? initialEvents
    : loadVerificationRecovery(queueOwnerKey, storage);
  let events = [...recovered];
  let seqCounter = events.length;

  function getPostEndpoint() {
    return isDemoMode
      ? `${apiBase}/demo/sessions/${encodeURIComponent(interviewId)}/verification-events`
      : `${apiBase}/interviews/verification-events`;
  }

  function getCompleteEndpoint(eventId) {
    return isDemoMode
      ? `${apiBase}/demo/sessions/${encodeURIComponent(interviewId)}/verification-events/${encodeURIComponent(eventId)}/complete`
      : `${apiBase}/interviews/verification-events/${encodeURIComponent(eventId)}/complete`;
  }

  function getScopedHeaders() {
    const base = isDemoMode
      ? { 'Content-Type': 'application/json' }
      : resolveAuthHeaders(getHeaders);
    if (isDemoMode && demoToken) {
      return { ...base, 'X-Demo-Session-Token': demoToken };
    }
    return base;
  }

  function readQueue() {
    try {
      if (!storage || typeof storage.getItem !== 'function') return [];
      const raw = storage.getItem(`${STORAGE_VERIFICATION_QUEUE_PREFIX}${queueOwnerKey}`);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function writeQueue(items) {
    try {
      if (!storage || typeof storage.setItem !== 'function') return;
      if (!items || items.length === 0) {
        storage.removeItem?.(`${STORAGE_VERIFICATION_QUEUE_PREFIX}${queueOwnerKey}`);
        return;
      }
      storage.setItem(`${STORAGE_VERIFICATION_QUEUE_PREFIX}${queueOwnerKey}`, JSON.stringify(items.slice(-50)));
    } catch {
      // ignore storage errors
    }
  }

  function mergeEvent(ev) {
    if (!ev) return;
    const idx = events.findIndex(
      (x) => x.client_event_key === ev.client_event_key || (ev.event_id && x.event_id === ev.event_id)
    );
    if (idx >= 0) {
      events[idx] = { ...events[idx], ...ev };
    } else {
      events.push(ev);
    }
  }

  async function syncCreateEvent(localRecord) {
    if (typeof fetchFn !== 'function') return null;
    const payload = {
      interviewId: String(interviewId),
      eventType: localRecord.event_type,
      clientEventKey: localRecord.client_event_key,
      attemptNumber: Math.max(1, Number(attemptNumber) || 1),
      confidence: localRecord.confidence,
      durationSec: localRecord.duration_sec,
      signalSummary: localRecord.signal_summary
    };
    if (isDemoMode && !demoToken) {
      const q = readQueue();
      q.push({ kind: 'create', payload });
      writeQueue(q);
      return null;
    }
    try {
      const res = await fetchFn(getPostEndpoint(), {
        method: 'POST',
        headers: getScopedHeaders(),
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data?.event) {
        localRecord.event_id = data.event.event_id || data.event.id;
        localRecord.id = localRecord.event_id;
        mergeEvent(data.event);
        return data.event;
      }
    } catch {
      const q = readQueue();
      q.push({ kind: 'create', payload });
      writeQueue(q);
    }
    return null;
  }

  async function syncCompleteEvent(localRecord) {
    if (typeof fetchFn !== 'function' || !localRecord) return null;
    const id = localRecord.event_id || localRecord.id;
    if (!id || (isDemoMode && !demoToken)) return null;
    try {
      const res = await fetchFn(getCompleteEndpoint(id), {
        method: 'PUT',
        headers: getScopedHeaders(),
        body: JSON.stringify({ confidence: localRecord.confidence })
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (data?.event) mergeEvent(data.event);
      return data?.event || null;
    } catch {
      return null;
    }
  }

  async function flushPendingOperations() {
    if (typeof fetchFn !== 'function') return;
    if (isDemoMode && !demoToken) return;
    const queue = readQueue();
    if (!queue.length) return;
    const remaining = [];
    for (const item of queue) {
      try {
        if (item.kind === 'create') {
          const res = await fetchFn(getPostEndpoint(), {
            method: 'POST',
            headers: getScopedHeaders(),
            body: JSON.stringify({ ...item.payload, interviewId: String(interviewId) })
          });
          if (!res.ok) remaining.push(item);
          else {
            const data = await res.json();
            if (data?.event) mergeEvent(data.event);
          }
        }
      } catch {
        remaining.push(item);
      }
    }
    writeQueue(remaining);
  }

  function emitEvent(eventType, { confidence = null, durationSec = null, signalSummary = '' } = {}, now = nowFn()) {
    if (!active || stopped || !consentGranted) return null;
    seqCounter += 1;
    const key = `ver_${String(interviewId).slice(-10)}_${seqCounter}_${now}_${Math.random().toString(36).slice(2, 6)}`;
    const reviewStatus = eventType === VerificationEventType.POTENTIAL_SPEAKER_MISMATCH || eventType === VerificationEventType.MULTIPLE_FACES_DETECTED
      ? 'pending_review'
      : (eventType === VerificationEventType.VERIFICATION_INCONCLUSIVE ? 'inconclusive' : 'observed');

    const record = {
      event_id: null,
      id: null,
      interview_id: String(interviewId),
      attempt_number: attemptNumber,
      event_type: eventType,
      client_event_key: key,
      event_timestamp: new Date(now).toISOString(),
      end_timestamp: null,
      duration_sec: durationSec,
      confidence: typeof confidence === 'number' ? roundConf(confidence) : null,
      review_status: reviewStatus,
      signal_summary: String(signalSummary || '').slice(0, 240),
      event_sequence: seqCounter,
      _startedAtMs: now
    };
    mergeEvent(record);
    saveVerificationRecovery(queueOwnerKey, events, storage);
    notifyStatus();
    void syncCreateEvent(record);
    return record;
  }

  function closeOngoingEvent(record, now = nowFn()) {
    if (!record || record.end_timestamp) return;
    record.end_timestamp = new Date(now).toISOString();
    record.duration_sec = Math.max(0, Math.round((now - (record._startedAtMs || now)) / 1000));
    mergeEvent(record);
    saveVerificationRecovery(queueOwnerKey, events, storage);
    notifyStatus();
    void syncCompleteEvent(record);
  }

  function roundConf(v) {
    return parseFloat(Math.max(0, Math.min(1, Number(v) || 0)).toFixed(3));
  }

  function notifyStatus() {
    if (typeof onStatusChange === 'function') {
      onStatusChange(getSummary());
    }
  }

  function pruneBuffers(now) {
    const cutoff = now - syncWindowMs;
    visualBuffer = visualBuffer.filter((v) => v.t >= cutoff);
    audioBuffer = audioBuffer.filter((a) => a.t >= cutoff);
  }

  function evaluateSynchronization(now = nowFn()) {
    if (!active || stopped || !consentGranted) return VerificationStatus.NOT_AVAILABLE;
    if (phase === 'INTERVIEWER_SPEAKING' || phase === 'PAUSED' || phase === 'EVALUATING' || manualTypingActive) {
      mismatchStartMs = 0;
      if (openMismatchEvent) {
        closeOngoingEvent(openMismatchEvent, now);
        openMismatchEvent = null;
      }
      return null;
    }

    if (now - lastSyncEvalMs < 350) return null;
    lastSyncEvalMs = now;
    pruneBuffers(now);

    if (!cameraAvailable || !microphoneAvailable) {
      mismatchStartMs = 0;
      return VerificationStatus.NOT_AVAILABLE;
    }

    const recentAudio = audioBuffer.filter((a) => a.isSpeech);
    if (recentAudio.length < 2) {
      if (openMismatchEvent) {
        closeOngoingEvent(openMismatchEvent, now);
        openMismatchEvent = null;
      }
      mismatchStartMs = 0;
      return null;
    }

    const speechSpanMs = recentAudio[recentAudio.length - 1].t - recentAudio[0].t;
    if (speechSpanMs < 1500) {
      return null;
    }

    // Require sufficient high-quality single-face visual samples inside window before making association judgement
    const validVisuals = visualBuffer.filter(
      (v) => v.faceDetected && v.faceCount === 1 && v.confidence >= minFaceConfidence && v.illumOk
    );
    if (visualBuffer.length < 3 || validVisuals.length < 2) {
      inconclusiveWindows += 1;
      if (now - lastInconclusiveAtMs >= 15000) {
        lastInconclusiveAtMs = now;
        emitEvent(
          VerificationEventType.VERIFICATION_INCONCLUSIVE,
          {
            confidence: 0.35,
            signalSummary: 'Insufficient visual confidence or low frame rate during speech; face-voice sync marked Inconclusive.'
          },
          now
        );
      }
      mismatchStartMs = 0;
      return VerificationStatus.INCONCLUSIVE;
    }

    const avgFaceConf = validVisuals.reduce((s, v) => s + v.confidence, 0) / validVisuals.length;
    const maxMouthMotion = validVisuals.reduce((m, v) => Math.max(m, v.mouthMotion), 0);

    if (maxMouthMotion >= mouthMotionSpeakingMin) {
      consistentWindows += 1;
      mismatchStartMs = 0;
      if (openMismatchEvent) {
        closeOngoingEvent(openMismatchEvent, now);
        openMismatchEvent = null;
      }
      return VerificationStatus.CONSISTENT;
    }

    if (avgFaceConf >= minMismatchFaceConfidence && maxMouthMotion < mouthMotionStaticMax && validVisuals.length >= 3) {
      if (!mismatchStartMs) mismatchStartMs = now;
      if (now - mismatchStartMs >= sustainedMismatchMs && !openMismatchEvent) {
        const conf = Math.min(0.88, 0.58 + (avgFaceConf - minMismatchFaceConfidence) * 0.8 + (1 - maxMouthMotion / mouthMotionStaticMax) * 0.15);
        openMismatchEvent = emitEvent(
          VerificationEventType.POTENTIAL_SPEAKER_MISMATCH,
          {
            confidence: conf,
            signalSummary: 'Sustained voice activity observed with minimal visible lip movement; flagged for human review.'
          },
          mismatchStartMs
        );
      }
      return VerificationStatus.POTENTIAL_MISMATCH;
    }

    // Ambiguous mid-band motion -> cautious Inconclusive
    inconclusiveWindows += 1;
    mismatchStartMs = 0;
    if (now - lastInconclusiveAtMs >= 15000) {
      lastInconclusiveAtMs = now;
      emitEvent(
        VerificationEventType.VERIFICATION_INCONCLUSIVE,
        {
          confidence: 0.45,
          signalSummary: 'Borderline mouth movement visibility under current camera/lighting conditions; marked Inconclusive.'
        },
        now
      );
    }
    return VerificationStatus.INCONCLUSIVE;
  }

  function setConsentGranted(granted) {
    if (active || stopped) return;
    consentGranted = Boolean(granted);
    cameraAvailable = consentGranted;
    microphoneAvailable = consentGranted;
    notifyStatus();
  }

  function start() {
    if (active || stopped) return;
    active = true;
    notifyStatus();
    void flushPendingOperations();
  }

  function stop(now = nowFn()) {
    if (stopped) return;
    stopped = true;
    active = false;
    if (openNoFaceEvent) { closeOngoingEvent(openNoFaceEvent, now); openNoFaceEvent = null; }
    if (openMultiFaceEvent) { closeOngoingEvent(openMultiFaceEvent, now); openMultiFaceEvent = null; }
    if (openSilenceEvent) { closeOngoingEvent(openSilenceEvent, now); openSilenceEvent = null; }
    if (openVoiceEvent) { closeOngoingEvent(openVoiceEvent, now); openVoiceEvent = null; }
    if (openMismatchEvent) { closeOngoingEvent(openMismatchEvent, now); openMismatchEvent = null; }
    prevRoi = null;
    visualBuffer = [];
    audioBuffer = [];
    clearVerificationRecovery(queueOwnerKey, storage);
    notifyStatus();
  }

  function setSessionCredentials({ nextInterviewId, nextDemoToken } = {}) {
    if (nextInterviewId) interviewId = nextInterviewId;
    if (nextDemoToken !== undefined) demoToken = nextDemoToken;
    if (active && (!isDemoMode || demoToken)) {
      void flushPendingOperations();
    }
  }

  function setPhase(nextPhase, now = nowFn()) {
    const prev = phase;
    phase = nextPhase;
    if (nextPhase === 'CANDIDATE_ANSWER' && prev !== 'CANDIDATE_ANSWER') {
      answerPhaseStartMs = now;
      silenceStartMs = now;
    }
    if (nextPhase !== 'CANDIDATE_ANSWER') {
      silenceStartMs = 0;
      if (openSilenceEvent) { closeOngoingEvent(openSilenceEvent, now); openSilenceEvent = null; }
      if (openVoiceEvent) { closeOngoingEvent(openVoiceEvent, now); openVoiceEvent = null; }
      if (openMismatchEvent) { closeOngoingEvent(openMismatchEvent, now); openMismatchEvent = null; }
      mismatchStartMs = 0;
    }
  }

  function setManualTypingActive(isTyping, now = nowFn()) {
    manualTypingActive = Boolean(isTyping);
    if (manualTypingActive && openSilenceEvent) {
      closeOngoingEvent(openSilenceEvent, now);
      openSilenceEvent = null;
    }
  }

  function markCameraUnavailable(reason = 'Camera permission denied or device unavailable', now = nowFn()) {
    cameraAvailable = false;
    noFaceStartMs = 0;
    multiFaceStartMs = 0;
    prevRoi = null;
    if (active && consentGranted && now - lastInconclusiveAtMs >= 15000) {
      lastInconclusiveAtMs = now;
      emitEvent(
        VerificationEventType.VERIFICATION_INCONCLUSIVE,
        { confidence: 0.25, signalSummary: String(reason).slice(0, 200) },
        now
      );
    }
    notifyStatus();
  }

  function markMicrophoneUnavailable(reason = 'Microphone permission denied or device unavailable', now = nowFn()) {
    microphoneAvailable = false;
    silenceStartMs = 0;
    if (active && consentGranted && now - lastInconclusiveAtMs >= 15000) {
      lastInconclusiveAtMs = now;
      emitEvent(
        VerificationEventType.VERIFICATION_INCONCLUSIVE,
        { confidence: 0.25, signalSummary: String(reason).slice(0, 200) },
        now
      );
    }
    notifyStatus();
  }

  function ingestFaceFrame(faceResult, pixelSample = null, now = nowFn()) {
    if (!active || stopped || !consentGranted || !faceResult) return null;
    const stateName = faceResult.state;

    if (stateName === 'CAMERA_UNAVAILABLE') {
      markCameraUnavailable(faceResult.alertMessage || 'Camera stream unavailable', now);
      return null;
    }
    if (stateName === 'DETECTOR_UNAVAILABLE' || stateName === 'INITIALIZING' || stateName === 'STALE_FRAME') {
      return null;
    }

    cameraAvailable = true;

    if (stateName === 'NO_FACE') {
      multiFaceStartMs = 0;
      if (openMultiFaceEvent) { closeOngoingEvent(openMultiFaceEvent, now); openMultiFaceEvent = null; }
      prevRoi = null;
      lastFaceCentroid = null;

      if (!noFaceStartMs) noFaceStartMs = now;
      if (now - noFaceStartMs >= sustainedNoFaceMs && !openNoFaceEvent) {
        openNoFaceEvent = emitEvent(
          VerificationEventType.FACE_NOT_DETECTED,
          {
            confidence: 0.9,
            signalSummary: 'No visible face detected in camera frame during active round.'
          },
          noFaceStartMs
        );
      }
      visualBuffer.push({ t: now, faceDetected: false, faceCount: 0, confidence: 0, mouthMotion: 0, illumOk: false });
      pruneBuffers(now);
      return evaluateSynchronization(now);
    }

    if (stateName === 'MULTIPLE_FACES') {
      noFaceStartMs = 0;
      if (openNoFaceEvent) { closeOngoingEvent(openNoFaceEvent, now); openNoFaceEvent = null; }
      prevRoi = null;

      if (!multiFaceStartMs) multiFaceStartMs = now;
      const faceCnt = Math.max(2, Number(faceResult.faceCount) || 2);
      if (now - multiFaceStartMs >= sustainedMultiFaceMs && !openMultiFaceEvent) {
        openMultiFaceEvent = emitEvent(
          VerificationEventType.MULTIPLE_FACES_DETECTED,
          {
            confidence: 0.85,
            signalSummary: `${faceCnt} distinct faces observed in camera frame; requires single-candidate confirmation.`
          },
          multiFaceStartMs
        );
      }
      visualBuffer.push({ t: now, faceDetected: true, faceCount: faceCnt, confidence: 0.85, mouthMotion: 0, illumOk: true });
      pruneBuffers(now);
      return evaluateSynchronization(now);
    }

    // One face path (ONE_FACE, LOW_CONFIDENCE, or ANALYSIS_READY)
    noFaceStartMs = 0;
    multiFaceStartMs = 0;
    if (openNoFaceEvent) { closeOngoingEvent(openNoFaceEvent, now); openNoFaceEvent = null; }
    if (openMultiFaceEvent) { closeOngoingEvent(openMultiFaceEvent, now); openMultiFaceEvent = null; }

    const conf = typeof faceResult.detectionConfidence === 'number' ? faceResult.detectionConfidence : 0.0;
    if (stateName === 'LOW_CONFIDENCE' || !faceResult.faceDetected) {
      prevRoi = null;
      visualBuffer.push({ t: now, faceDetected: false, faceCount: 1, confidence: conf, mouthMotion: 0, illumOk: false });
      pruneBuffers(now);
      return evaluateSynchronization(now);
    }

    // Verified single face present
    let mouthMotion = typeof faceResult.mouthMotion === 'number' ? faceResult.mouthMotion : 0;
    let illumOk = typeof faceResult.illumOk === 'boolean' ? faceResult.illumOk : true;
    const box = faceResult.boundingBox || (Array.isArray(faceResult.boxes) && faceResult.boxes[0]) || null;

    if (pixelSample && pixelSample.pixels && box) {
      const cx = (box.x + box.width / 2) * (pixelSample.width || 64);
      const cy = (box.y + box.height / 2) * (pixelSample.height || 48);
      const headShiftPx = lastFaceCentroid
        ? Math.hypot(cx - lastFaceCentroid.cx, cy - lastFaceCentroid.cy)
        : 0;
      lastFaceCentroid = { cx, cy };

      const currRoi = extractMouthRoiMetrics(
        pixelSample.pixels,
        pixelSample.width || 64,
        pixelSample.height || 48,
        box
      );
      illumOk = currRoi.illumOk;
      if (prevRoi && currRoi.valid) {
        const motionRes = computeMouthMotionScore(prevRoi, currRoi, headShiftPx);
        if (motionRes.valid) {
          mouthMotion = motionRes.mouthMotion;
        }
        illumOk = motionRes.illumOk;
      }
      prevRoi = currRoi.valid ? currRoi : null;
    }

    visualBuffer.push({
      t: now,
      faceDetected: true,
      faceCount: 1,
      confidence: conf,
      mouthMotion,
      illumOk
    });
    pruneBuffers(now);
    return evaluateSynchronization(now);
  }

  function ingestAudioSample({ level = 0, hasTranscriptUpdate = false, now = nowFn() } = {}) {
    if (!active || stopped || !consentGranted) return null;
    microphoneAvailable = true;
    const numLevel = Math.max(0, Math.min(100, Number(level) || 0));

    // Ignore AI TTS output and non-answer phases
    if (phase !== 'CANDIDATE_ANSWER') {
      return null;
    }

    const effectiveFloor = noiseFloor;
    const isSpeech = Boolean(
      hasTranscriptUpdate || (numLevel >= Math.max(speechLevelThreshold, effectiveFloor + speechDeltaAboveFloor))
    );

    if (!isSpeech) {
      noiseFloor = parseFloat((noiseFloor * 0.92 + Math.min(18, numLevel) * 0.08).toFixed(2));
    }

    audioBuffer.push({ t: now, level: numLevel, isSpeech, phase });
    pruneBuffers(now);

    if (isSpeech) {
      lastVoiceActivityAtMs = now;
      silenceStartMs = 0;
      if (openSilenceEvent) {
        closeOngoingEvent(openSilenceEvent, now);
        openSilenceEvent = null;
      }
      if (!voiceBurstStartMs) voiceBurstStartMs = now;
      if (!openVoiceEvent && (hasTranscriptUpdate || now - voiceBurstStartMs >= 600)) {
        const voiceConf = Math.min(0.95, 0.65 + (numLevel / 100) * 0.3);
        openVoiceEvent = emitEvent(
          VerificationEventType.VOICE_ACTIVITY_DETECTED,
          {
            confidence: voiceConf,
            signalSummary: 'Speech energy detected during candidate response window.'
          },
          voiceBurstStartMs
        );
      }
    } else {
      // Allow brief natural pauses up to 2.5s before closing a speech burst
      if (openVoiceEvent && lastVoiceActivityAtMs && now - lastVoiceActivityAtMs >= 2500) {
        closeOngoingEvent(openVoiceEvent, lastVoiceActivityAtMs);
        openVoiceEvent = null;
        voiceBurstStartMs = 0;
      }

      if (!manualTypingActive && answerPhaseStartMs && now - answerPhaseStartMs >= thinkingGraceMs) {
        if (!silenceStartMs) silenceStartMs = now;
        if (now - silenceStartMs >= prolongedSilenceMs && !openSilenceEvent) {
          openSilenceEvent = emitEvent(
            VerificationEventType.PROLONGED_SILENCE,
            {
              confidence: 0.75,
              signalSummary: 'Extended silence observed after answer window started.'
            },
            silenceStartMs
          );
        }
      }
    }

    return evaluateSynchronization(now);
  }

  function getSummary() {
    return summarizeVerificationEventsLocal(events, {
      consentGranted,
      cameraAvailable,
      microphoneAvailable,
      consistentWindows,
      inconclusiveWindows
    });
  }

  return {
    setConsentGranted,
    start,
    stop,
    setSessionCredentials,
    setPhase,
    setManualTypingActive,
    markCameraUnavailable,
    markMicrophoneUnavailable,
    ingestFaceFrame,
    ingestAudioSample,
    flushPendingOperations,
    getSummary,
    getEvents: () => events.map((e) => ({ ...e })),
    getState: () => ({
      active,
      stopped,
      phase,
      consentGranted,
      cameraAvailable,
      microphoneAvailable,
      manualTypingActive,
      noiseFloor,
      consistentWindows,
      inconclusiveWindows,
      eventsCount: events.length
    })
  };
}
