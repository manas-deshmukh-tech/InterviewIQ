import { API_BASE, getAuthHeaders } from './auth.js';

export const STORAGE_ACTIVE_RECOVERY_PREFIX = 'ai_interview_active_recovery_v1_';
export const STORAGE_ACTIVE_DEMO_RECOVERY_KEY = 'ai_interview_active_demo_recovery_v1';
export const STORAGE_FOCUS_QUEUE_PREFIX = 'ai_interview_focus_queue_v1_';

function defaultGetStorage(kind = 'sessionStorage') {
  try {
    return globalThis?.[kind] || null;
  } catch {
    return null;
  }
}

export function escapeFocusHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function generateInterviewSessionId() {
  const rand = Math.random().toString(36).slice(2, 8);
  return `inv_${Date.now()}_${rand}`;
}

export function getFullscreenElement(doc = globalThis?.document) {
  if (!doc) return null;
  return doc.fullscreenElement || doc.webkitFullscreenElement || null;
}

export function isFullscreenSupported(el) {
  return Boolean(el && (typeof el.requestFullscreen === 'function' || typeof el.webkitRequestFullscreen === 'function'));
}

/**
 * Requests browser fullscreen strictly from a user-initiated action (e.g. Launch button
 * or Re-enter Fullscreen button). Handles rejection or unsupported APIs gracefully without
 * breaking or blocking the interview round.
 */
export async function requestInterviewFullscreen(targetEl, doc = globalThis?.document) {
  const el = targetEl || doc?.documentElement;
  if (!el || !isFullscreenSupported(el)) {
    return { supported: false, entered: false, error: 'Fullscreen mode is unavailable in this browser environment.' };
  }
  if (getFullscreenElement(doc)) {
    return { supported: true, entered: true, error: null };
  }
  try {
    if (typeof el.requestFullscreen === 'function') {
      await el.requestFullscreen();
    } else if (typeof el.webkitRequestFullscreen === 'function') {
      await el.webkitRequestFullscreen();
    }
    return { supported: true, entered: true, error: null };
  } catch (err) {
    return {
      supported: true,
      entered: false,
      error: err?.message || 'Fullscreen permission was declined.'
    };
  }
}

export async function exitInterviewFullscreen(doc = globalThis?.document) {
  if (!doc || !getFullscreenElement(doc)) return false;
  try {
    if (typeof doc.exitFullscreen === 'function') {
      await doc.exitFullscreen();
      return true;
    }
    if (typeof doc.webkitExitFullscreen === 'function') {
      await doc.webkitExitFullscreen();
      return true;
    }
  } catch {
    // Ignore browser rejection on programmatic exit
  }
  return false;
}

// ==================== Active Session Recovery Persistence ====================

export function getActiveRecoveryKey(userId) {
  const safeId = String(userId || 'anonymous').replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${STORAGE_ACTIVE_RECOVERY_PREFIX}${safeId}`;
}

export function saveActiveInterviewState(userId, snapshot, storage = defaultGetStorage('localStorage')) {
  try {
    if (!storage || typeof storage.setItem !== 'function' || !snapshot || !snapshot.interviewId) {
      return false;
    }
    const payload = {
      version: 1,
      userId: String(userId || snapshot.userId || 'anonymous'),
      interviewId: String(snapshot.interviewId),
      setupConfig: snapshot.setupConfig || null,
      currentQIndex: Math.max(0, Number(snapshot.currentQIndex) || 0),
      roundAnswers: Array.isArray(snapshot.roundAnswers) ? snapshot.roundAnswers : [],
      isAskingFollowUp: Boolean(snapshot.isAskingFollowUp),
      activeFollowUpText: String(snapshot.activeFollowUpText || ''),
      remainingSeconds: Math.max(0, Number(snapshot.remainingSeconds) || 0),
      liveTranscript: String(snapshot.liveTranscript || ''),
      liveRawTranscript: String(snapshot.liveRawTranscript || ''),
      manualAnswerBuffer: String(snapshot.manualAnswerBuffer || ''),
      focusWarningCount: Math.max(0, Number(snapshot.focusWarningCount) || 0),
      focusEvents: Array.isArray(snapshot.focusEvents) ? snapshot.focusEvents : [],
      savedAt: new Date().toISOString()
    };
    storage.setItem(getActiveRecoveryKey(userId), JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function clearActiveInterviewState(userId, storage = defaultGetStorage('localStorage')) {
  try {
    if (!storage || typeof storage.removeItem !== 'function') return false;
    storage.removeItem(getActiveRecoveryKey(userId));
    return true;
  } catch {
    return false;
  }
}

export function loadActiveInterviewState(userId, storage = defaultGetStorage('localStorage')) {
  if (!storage || typeof storage.getItem !== 'function') {
    return { found: false, corrupt: false, state: null, error: null };
  }
  const key = getActiveRecoveryKey(userId);
  let raw = null;
  try {
    raw = storage.getItem(key);
  } catch (err) {
    return { found: false, corrupt: true, state: null, error: err?.message || 'Storage read failure.' };
  }
  if (!raw) {
    return { found: false, corrupt: false, state: null, error: null };
  }
  try {
    const parsed = JSON.parse(raw);
    const hasValidConfig = parsed
      && typeof parsed === 'object'
      && typeof parsed.interviewId === 'string'
      && parsed.interviewId.trim().length > 0
      && parsed.setupConfig
      && typeof parsed.setupConfig === 'object'
      && Array.isArray(parsed.setupConfig.questions)
      && parsed.setupConfig.questions.length > 0;

    if (!hasValidConfig) {
      clearActiveInterviewState(userId, storage);
      return {
        found: false,
        corrupt: true,
        state: null,
        error: 'Saved active interview state could not be verified or was incomplete.'
      };
    }

    if (userId && parsed.userId && String(parsed.userId) !== String(userId)) {
      return { found: false, corrupt: false, state: null, error: null };
    }

    return { found: true, corrupt: false, state: parsed, error: null };
  } catch {
    clearActiveInterviewState(userId, storage);
    return {
      found: false,
      corrupt: true,
      state: null,
      error: 'Saved active interview state was corrupted and could not be restored.'
    };
  }
}

// ==================== Free Demo Session & Recovery Persistence ====================

export function saveActiveDemoState(snapshot, storage = defaultGetStorage('localStorage')) {
  try {
    if (!storage || typeof storage.setItem !== 'function' || !snapshot || !snapshot.demoSessionId) {
      return false;
    }
    const payload = {
      version: 1,
      phase: 'interview',
      demoSessionId: String(snapshot.demoSessionId),
      demoToken: snapshot.demoToken ? String(snapshot.demoToken) : null,
      interviewer: snapshot.interviewer || null,
      currentQIndex: Math.max(0, Number(snapshot.currentQIndex) || 0),
      roundAnswers: Array.isArray(snapshot.roundAnswers) ? snapshot.roundAnswers : [],
      answerMode: snapshot.answerMode || 'auto',
      remainingSeconds: Math.max(0, Number(snapshot.remainingSeconds) || 0),
      liveTranscript: String(snapshot.liveTranscript || ''),
      liveRawTranscript: String(snapshot.liveRawTranscript || ''),
      manualAnswerBuffer: String(snapshot.manualAnswerBuffer || ''),
      focusWarningCount: Math.max(0, Number(snapshot.focusWarningCount) || 0),
      focusEvents: Array.isArray(snapshot.focusEvents) ? snapshot.focusEvents : [],
      pendingWarningEvent: snapshot.pendingWarningEvent || null,
      savedAt: new Date().toISOString()
    };
    storage.setItem(STORAGE_ACTIVE_DEMO_RECOVERY_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function clearActiveDemoState(storage = defaultGetStorage('localStorage')) {
  try {
    if (!storage || typeof storage.removeItem !== 'function') return false;
    storage.removeItem(STORAGE_ACTIVE_DEMO_RECOVERY_KEY);
    return true;
  } catch {
    return false;
  }
}

export function loadActiveDemoState(storage = defaultGetStorage('localStorage')) {
  if (!storage || typeof storage.getItem !== 'function') {
    return { found: false, corrupt: false, state: null, error: null };
  }
  let raw = null;
  try {
    raw = storage.getItem(STORAGE_ACTIVE_DEMO_RECOVERY_KEY);
  } catch (err) {
    return { found: false, corrupt: true, state: null, error: err?.message || 'Demo recovery read failed.' };
  }
  if (!raw) {
    return { found: false, corrupt: false, state: null, error: null };
  }
  try {
    const parsed = JSON.parse(raw);
    const isValid = parsed
      && typeof parsed === 'object'
      && parsed.phase === 'interview'
      && typeof parsed.demoSessionId === 'string'
      && parsed.demoSessionId.trim().length > 0;
    if (!isValid) {
      clearActiveDemoState(storage);
      return {
        found: false,
        corrupt: true,
        state: null,
        error: 'Saved active demo session was incomplete or could not be verified.'
      };
    }
    return { found: true, corrupt: false, state: parsed, error: null };
  } catch {
    clearActiveDemoState(storage);
    return {
      found: false,
      corrupt: true,
      state: null,
      error: 'Saved active demo session was corrupted and could not be restored.'
    };
  }
}

export async function createDemoSessionBackend({
  interviewerId = null,
  attemptNumber = 1,
  apiBase = API_BASE,
  fetchFn = globalThis?.fetch,
  getHeaders = null
} = {}) {
  const fallbackId = `demo_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  if (typeof fetchFn !== 'function') {
    return { persisted: false, demoSessionId: fallbackId, demoToken: null };
  }
  try {
    const res = await fetchFn(`${apiBase}/demo/sessions`, {
      method: 'POST',
      headers: resolveHeaders(getHeaders),
      body: JSON.stringify({
        interviewerId: interviewerId || null,
        attemptNumber: Math.max(1, Number(attemptNumber) || 1)
      })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data?.success && data?.demoSessionId && data?.demoToken) {
      return {
        persisted: true,
        demoSessionId: data.demoSessionId,
        demoToken: data.demoToken
      };
    }
  } catch {
    // Offline/guest resilience fallback
  }
  return { persisted: false, demoSessionId: fallbackId, demoToken: null };
}

export async function completeDemoSessionBackend(demoSessionId, demoToken, {
  status = 'completed',
  apiBase = API_BASE,
  fetchFn = globalThis?.fetch
} = {}) {
  if (!demoSessionId || !demoToken || typeof fetchFn !== 'function') {
    return { success: false, events: [], summary: null };
  }
  try {
    const res = await fetchFn(`${apiBase}/demo/sessions/${encodeURIComponent(demoSessionId)}/complete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Demo-Session-Token': demoToken
      },
      body: JSON.stringify({ status })
    });
    if (!res.ok) {
      const terminal = res.status === 403 || res.status === 404 || res.status === 410;
      return { success: false, terminal, status: res.status, events: [], summary: null };
    }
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

export async function fetchDemoFocusEvents(demoSessionId, demoToken, {
  apiBase = API_BASE,
  fetchFn = globalThis?.fetch
} = {}) {
  if (!demoSessionId || !demoToken || typeof fetchFn !== 'function') {
    return { success: false, events: [], summary: null };
  }
  try {
    const res = await fetchFn(`${apiBase}/demo/sessions/${encodeURIComponent(demoSessionId)}/focus-events`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'X-Demo-Session-Token': demoToken
      }
    });
    if (!res.ok) {
      const terminal = res.status === 403 || res.status === 404 || res.status === 410;
      return { success: false, terminal, status: res.status, events: [], summary: null };
    }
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

// ==================== Pending Focus Sync Queue ====================

function getQueueKey(userId) {
  const safeId = String(userId || 'anonymous').replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${STORAGE_FOCUS_QUEUE_PREFIX}${safeId}`;
}

export function readPendingQueue(userId, storage = defaultGetStorage('localStorage')) {
  try {
    if (!storage || typeof storage.getItem !== 'function') return [];
    const raw = storage.getItem(getQueueKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function loadPendingFocusQueue({ userId = 'anonymous', sessionMode = 'interview', interviewId = 'guest' } = {}, storage = defaultGetStorage('localStorage')) {
  const ownerKey = sessionMode === 'demo' ? `demo_${String(interviewId || 'guest')}` : userId;
  return readPendingQueue(ownerKey, storage);
}

function writePendingQueue(userId, queue, storage = defaultGetStorage('localStorage')) {
  try {
    if (!storage || typeof storage.setItem !== 'function') return;
    if (!Array.isArray(queue) || queue.length === 0) {
      if (typeof storage.removeItem === 'function') {
        storage.removeItem(getQueueKey(userId));
        return;
      }
    }
    storage.setItem(getQueueKey(userId), JSON.stringify(Array.isArray(queue) ? queue : []));
  } catch {
    // ignore storage write failures
  }
}

function isTerminalHttpStatus(status) {
  return status === 403 || status === 404 || status === 410;
}

export function clearPendingFocusQueue({ userId = 'anonymous', sessionMode = 'interview', interviewId = 'guest' } = {}, storage = defaultGetStorage('localStorage')) {
  const ownerKey = sessionMode === 'demo' ? `demo_${String(interviewId || 'guest')}` : userId;
  writePendingQueue(ownerKey, [], storage);
}

function resolveHeaders(headersProvider) {
  try {
    if (typeof headersProvider === 'function') return headersProvider();
    if (defaultGetStorage('localStorage')) return getAuthHeaders();
  } catch {
    // fallback below
  }
  return { 'Content-Type': 'application/json' };
}

export async function fetchInterviewFocusEvents(interviewId, {
  apiBase = API_BASE,
  fetchFn = globalThis?.fetch,
  getHeaders = null
} = {}) {
  if (!interviewId || typeof fetchFn !== 'function') {
    return { success: false, events: [], summary: null };
  }
  try {
    const res = await fetchFn(`${apiBase}/interviews/${encodeURIComponent(interviewId)}/focus-events`, {
      method: 'GET',
      headers: resolveHeaders(getHeaders)
    });
    if (!res.ok) {
      const terminal = res.status === 403 || res.status === 404 || res.status === 410;
      return { success: false, terminal, status: res.status, events: [], summary: null };
    }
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

// ==================== Blocking Warning & Confirmation Modals ====================

export function formatFocusEventTypeLabel(eventType) {
  switch (String(eventType || '').toUpperCase()) {
    case 'FULLSCREEN_EXIT':
      return 'Fullscreen Exited';
    case 'PAGE_VISIBLE':
      return 'Returned to Screen';
    case 'PAGE_HIDDEN':
    default:
      return 'Tab Switch / Screen Hidden';
  }
}

export function formatFocusDuration(seconds) {
  if (seconds === null || seconds === undefined || Number.isNaN(Number(seconds))) {
    return 'No return recorded';
  }
  const total = Math.max(0, Math.round(Number(seconds)));
  if (total < 60) return `${total}s`;
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

export function summarizeFocusEventsLocal(events = []) {
  const list = Array.isArray(events) ? events : [];
  const focusLossEvents = list.filter(
    (e) => e?.event_type === 'PAGE_HIDDEN' || e?.event_type === 'FULLSCREEN_EXIT'
  );
  const pageHiddenCount = list.filter((e) => e?.event_type === 'PAGE_HIDDEN').length;
  const fullscreenExitCount = list.filter((e) => e?.event_type === 'FULLSCREEN_EXIT').length;
  const acknowledgedCount = focusLossEvents.filter((e) => Boolean(e?.acknowledged)).length;

  // Exclude incomplete events (missing return_timestamp) from duration calculations.
  const completedDurations = focusLossEvents
    .filter((e) => Boolean(e?.return_timestamp) && typeof e?.duration_away_sec === 'number' && Number.isFinite(e.duration_away_sec) && e.duration_away_sec >= 0)
    .map((e) => e.duration_away_sec);

  const totalDurationAwaySec = completedDurations.reduce((sum, dur) => sum + dur, 0);
  const completedCount = completedDurations.length;
  const incompleteCount = focusLossEvents.length - completedCount;

  return {
    totalFocusEvents: focusLossEvents.length,
    pageHiddenCount,
    fullscreenExitCount,
    acknowledgedCount,
    completedCount,
    incompleteCount,
    totalDurationAwaySec,
    averageDurationAwaySec: completedCount > 0 ? Math.round(totalDurationAwaySec / completedCount) : null,
    longestDurationAwaySec: completedCount > 0 ? Math.max(...completedDurations) : null,
    shortestDurationAwaySec: completedCount > 0 ? Math.min(...completedDurations) : null
  };
}

export function renderFocusMonitoringSectionHtml(report, fetchedFocus = null) {
  const events = Array.isArray(fetchedFocus?.events) && fetchedFocus.events.length > 0
    ? fetchedFocus.events
    : (Array.isArray(report?.focusEvents) ? report.focusEvents : []);
  const localSummary = summarizeFocusEventsLocal(events);
  const summary = fetchedFocus?.summary
    ? { ...localSummary, ...fetchedFocus.summary }
    : (report?.focusSummary ? { ...localSummary, ...report.focusSummary } : localSummary);
  const lossEvents = events.filter(
    (e) => e?.event_type === 'PAGE_HIDDEN' || e?.event_type === 'FULLSCREEN_EXIT'
  );
  const totalCount = summary?.totalFocusEvents ?? lossEvents.length;
  const completedCount = summary?.completedCount ?? localSummary.completedCount;
  const incompleteCount = summary?.incompleteCount ?? localSummary.incompleteCount;
  const totalAwaySec = summary?.totalDurationAwaySec ?? 0;
  const avgAwaySec = summary?.averageDurationAwaySec ?? localSummary.averageDurationAwaySec;
  const longestAwaySec = summary?.longestDurationAwaySec ?? localSummary.longestDurationAwaySec;
  const shortestAwaySec = summary?.shortestDurationAwaySec ?? localSummary.shortestDurationAwaySec;
  const isClean = totalCount === 0;

  const interpretationParts = [];
  if (isClean) {
    interpretationParts.push('No tab switches recorded.');
  } else {
    interpretationParts.push(`The candidate switched away from the interview page ${totalCount} time${totalCount === 1 ? '' : 's'}.`);
    if (completedCount > 0) {
      interpretationParts.push(`The total recorded time away from the interview page was ${formatFocusDuration(totalAwaySec)}, with the longest recorded absence of ${formatFocusDuration(longestAwaySec)}.`);
    }
    if (incompleteCount > 0) {
      interpretationParts.push(`${incompleteCount} incomplete event${incompleteCount === 1 ? ' has' : 's have'} no recorded return timestamp and ${incompleteCount === 1 ? 'is' : 'are'} excluded from duration calculations.`);
    }
  }

  return `
    <section class="glass-card iq-focus-report-card" id="focus-monitoring-report-section" aria-labelledby="focus-monitoring-heading">
      <div class="iq-focus-report-header">
        <div>
          <span class="badge ${isClean ? 'badge-emerald' : 'badge-amber'} iq-focus-report-badge">
            Tab-Switch Analysis
          </span>
          <h3 id="focus-monitoring-heading" class="iq-focus-report-title">
            Tab-Switch Analysis &amp; Absence Timeline
          </h3>
        </div>
        <div class="iq-focus-report-pill-row">
          <span class="badge iq-focus-stat-pill ${isClean ? 'is-clean' : 'is-warn'}" id="focus-total-events-badge">
            ${isClean ? '✓ 0 Tab Switches' : `⚠️ ${totalCount} Tab Switch${totalCount === 1 ? '' : 'es'}`}
          </span>
        </div>
      </div>

      <div class="iq-focus-metrics-grid">
        <div class="iq-focus-metric-box">
          <div class="iq-focus-metric-value" id="focus-summary-total">${totalCount}</div>
          <div class="iq-focus-metric-label">Total Tab Switches</div>
        </div>
        <div class="iq-focus-metric-box">
          <div class="iq-focus-metric-value">${completedCount > 0 ? formatFocusDuration(totalAwaySec) : 'Insufficient data'}</div>
          <div class="iq-focus-metric-label">Total Time Away</div>
        </div>
        <div class="iq-focus-metric-box">
          <div class="iq-focus-metric-value">${avgAwaySec !== null ? formatFocusDuration(avgAwaySec) : 'Insufficient data'}</div>
          <div class="iq-focus-metric-label">Average Time Away</div>
        </div>
        <div class="iq-focus-metric-box">
          <div class="iq-focus-metric-value">${longestAwaySec !== null ? formatFocusDuration(longestAwaySec) : 'Insufficient data'}</div>
          <div class="iq-focus-metric-label">Longest Time Away</div>
        </div>
        <div class="iq-focus-metric-box">
          <div class="iq-focus-metric-value">${shortestAwaySec !== null ? formatFocusDuration(shortestAwaySec) : 'Insufficient data'}</div>
          <div class="iq-focus-metric-label">Shortest Time Away</div>
        </div>
      </div>

      <div class="iq-focus-interpretation" style="margin: 0.65rem 0; font-size: 0.85rem; color: var(--text-secondary);">
        ${escapeFocusHtml(interpretationParts.join(' '))}
      </div>

      ${lossEvents.length === 0 ? `
        <div class="iq-focus-empty-note" id="focus-empty-note">
          <span>✓ No tab switches recorded. Continuous InterviewIQ focus was maintained throughout this round.</span>
        </div>
      ` : `
        <div class="iq-focus-table-wrap">
          <table class="iq-focus-events-table" aria-label="Recorded tab-switch events">
            <thead>
              <tr>
                <th>#</th>
                <th>Event Type</th>
                <th>Page Hidden At</th>
                <th>Candidate Returned At</th>
                <th>Time Away</th>
                <th>Acknowledgement</th>
              </tr>
            </thead>
            <tbody>
              ${lossEvents.map((ev, idx) => {
                const ts = ev.event_timestamp ? new Date(ev.event_timestamp).toLocaleString() : 'Recorded';
                const retTs = ev.return_timestamp ? new Date(ev.return_timestamp).toLocaleString() : 'Return not recorded.';
                const durText = ev.return_timestamp
                  ? formatFocusDuration(ev.duration_away_sec)
                  : 'Incomplete';
                const ackText = ev.acknowledged ? 'Acknowledged' : 'Pending';
                const ackTime = ev.acknowledged && ev.acknowledged_at
                  ? new Date(ev.acknowledged_at).toLocaleTimeString()
                  : '';
                return `
                  <tr>
                    <td>${escapeFocusHtml(ev.event_sequence ?? idx + 1)}</td>
                    <td>${escapeFocusHtml(formatFocusEventTypeLabel(ev.event_type))}</td>
                    <td>${escapeFocusHtml(ts)}</td>
                    <td>${escapeFocusHtml(retTs)}</td>
                    <td>${escapeFocusHtml(durText)}</td>
                    <td>
                      <span class="iq-focus-ack-pill ${ev.acknowledged ? 'is-ack' : 'is-pending'}">
                        ${ackText}${ackTime ? ` • ${escapeFocusHtml(ackTime)}` : ''}
                      </span>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      `}

      <div class="iq-focus-report-footnote">
        <span>ℹ️ Tab-switch analysis records page-hidden and return timestamps only. Events appear here for transparency and are not factored into your technical answer score.</span>
      </div>
    </section>
  `;
}

// ==================== Main Focus Monitor Controller ====================

export function createFocusMonitor({
  interviewId,
  attemptNumber = 1,
  userId = 'anonymous',
  sessionMode = 'interview', // 'interview' | 'demo'
  demoToken = null,
  initialCount = 0,
  initialEvents = [],
  initialPendingEvent = null,
  apiBase = API_BASE,
  fetchFn = globalThis?.fetch,
  getHeaders = null,
  documentRef = globalThis?.document,
  windowRef = globalThis?.window,
  storage = defaultGetStorage('localStorage'),
  hostContainer = null,
  onFocusLost = null,
  onFocusRestored = null,
  onWarningCountChange = null,
  onSessionInvalid = null,
  setTimeoutFn = globalThis?.setTimeout?.bind(globalThis),
  clearTimeoutFn = globalThis?.clearTimeout?.bind(globalThis),
  nowFn = () => Date.now()
} = {}) {
  let active = false;
  let destroyed = false;
  let awayIncident = null;
  let pendingBlurTimer = null;
  let suppressUntil = 0;
  let lastEventMs = 0;
  let warningCount = Math.max(0, Number(initialCount) || 0);
  let focusEvents = Array.isArray(initialEvents) ? [...initialEvents] : [];
  let wasFullscreen = Boolean(getFullscreenElement(documentRef));
  let warningModalEl = null;
  let endConfirmModalEl = null;
  let currentWarningEvent = initialPendingEvent ? { ...initialPendingEvent } : null;
  let ackInProgress = false;

  const isDemoMode = sessionMode === 'demo';
  const queueOwnerKey = isDemoMode ? `demo_${String(interviewId || 'guest')}` : userId;

  function setSessionCredentials({ nextInterviewId, nextDemoToken } = {}) {
    if (nextInterviewId) interviewId = nextInterviewId;
    if (nextDemoToken !== undefined) demoToken = nextDemoToken;
    if (active && (!isDemoMode || demoToken)) {
      void flushPendingOperations();
    }
  }

  function getPostEndpoint() {
    return isDemoMode
      ? `${apiBase}/demo/sessions/${encodeURIComponent(interviewId)}/focus-events`
      : `${apiBase}/interviews/focus-events`;
  }

  function getReturnEndpoint(idPart) {
    return isDemoMode
      ? `${apiBase}/demo/sessions/${encodeURIComponent(interviewId)}/focus-events/${encodeURIComponent(idPart)}/return`
      : `${apiBase}/interviews/focus-events/${encodeURIComponent(idPart)}/return`;
  }

  function getAckEndpoint(idPart) {
    return isDemoMode
      ? `${apiBase}/demo/sessions/${encodeURIComponent(interviewId)}/focus-events/${encodeURIComponent(idPart)}/acknowledge`
      : `${apiBase}/interviews/focus-events/${encodeURIComponent(idPart)}/acknowledge`;
  }

  function getScopedHeaders() {
    const base = isDemoMode
      ? { 'Content-Type': 'application/json' }
      : resolveHeaders(getHeaders);
    if (isDemoMode && demoToken) {
      return { ...base, 'X-Demo-Session-Token': demoToken };
    }
    return base;
  }

  const DEBOUNCE_WINDOW_MS = 350;
  const BLUR_GRACE_MS = 120;

  function suppressTemporarily(durationMs = 1200) {
    suppressUntil = Math.max(suppressUntil, nowFn() + Math.max(0, Number(durationMs) || 0));
  }

  function isSuppressed() {
    return nowFn() < suppressUntil;
  }

  function enqueuePendingOp(op) {
    const queue = readPendingQueue(queueOwnerKey, storage);
    queue.push({ ...op, queuedAt: nowFn() });
    writePendingQueue(queueOwnerKey, queue, storage);
  }

  async function syncPostEvent(payload) {
    if (typeof fetchFn !== 'function') return null;
    if (isDemoMode && !demoToken) {
      enqueuePendingOp({ kind: 'create', payload });
      return null;
    }
    try {
      const res = await fetchFn(getPostEndpoint(), {
        method: 'POST',
        headers: getScopedHeaders(),
        body: JSON.stringify({ ...payload, interviewId: String(interviewId) })
      });
      if (!res.ok) {
        if (isTerminalHttpStatus(res.status)) {
          if (typeof onSessionInvalid === 'function') onSessionInvalid({ status: res.status, kind: 'create' });
          return null;
        }
        throw new Error(`HTTP ${res.status}`);
      }
      const data = await res.json();
      return data?.event || null;
    } catch {
      enqueuePendingOp({ kind: 'create', payload });
      return null;
    }
  }

  async function syncReturnEvent(eventRecord) {
    if (typeof fetchFn !== 'function' || !eventRecord) return null;
    if (isDemoMode && !demoToken) {
      enqueuePendingOp({
        kind: 'return',
        eventId: eventRecord.event_id || eventRecord.id || null,
        interviewId: String(interviewId),
        clientEventKey: eventRecord.client_event_key
      });
      return null;
    }
    const idPart = eventRecord.event_id || eventRecord.id || 'pending';
    try {
      const res = await fetchFn(getReturnEndpoint(idPart), {
        method: 'PUT',
        headers: getScopedHeaders(),
        body: JSON.stringify({
          interviewId: String(interviewId),
          clientEventKey: eventRecord.client_event_key
        })
      });
      if (!res.ok) {
        if (isTerminalHttpStatus(res.status)) {
          if (typeof onSessionInvalid === 'function') onSessionInvalid({ status: res.status, kind: 'return' });
          return null;
        }
        throw new Error(`HTTP ${res.status}`);
      }
      const data = await res.json();
      return data?.event || null;
    } catch {
      enqueuePendingOp({
        kind: 'return',
        eventId: eventRecord.event_id || eventRecord.id || null,
        interviewId: String(interviewId),
        clientEventKey: eventRecord.client_event_key
      });
      return null;
    }
  }

  async function syncAcknowledgeEvent(eventRecord) {
    if (typeof fetchFn !== 'function' || !eventRecord) return null;
    if (isDemoMode && !demoToken) {
      enqueuePendingOp({
        kind: 'acknowledge_by_key',
        interviewId: String(interviewId),
        clientEventKey: eventRecord.client_event_key
      });
      return null;
    }
    const idPart = eventRecord.event_id || eventRecord.id;
    if (!idPart) {
      enqueuePendingOp({
        kind: 'acknowledge_by_key',
        interviewId: String(interviewId),
        clientEventKey: eventRecord.client_event_key
      });
      return null;
    }
    try {
      const res = await fetchFn(getAckEndpoint(idPart), {
        method: 'PUT',
        headers: getScopedHeaders(),
        body: JSON.stringify({ interviewId: String(interviewId) })
      });
      if (!res.ok) {
        if (isTerminalHttpStatus(res.status)) {
          if (typeof onSessionInvalid === 'function') onSessionInvalid({ status: res.status, kind: 'acknowledge' });
          return null;
        }
        throw new Error(`HTTP ${res.status}`);
      }
      const data = await res.json();
      return data?.event || null;
    } catch {
      enqueuePendingOp({ kind: 'acknowledge', eventId: idPart, interviewId: String(interviewId) });
      return null;
    }
  }

  async function flushPendingOperations() {
    if (typeof fetchFn !== 'function') return;
    if (isDemoMode && !demoToken) return;
    const queue = readPendingQueue(queueOwnerKey, storage);
    if (!queue.length) return;
    const remaining = [];
    const resolvedIdsByKey = new Map();

    for (const item of queue) {
      try {
        if (item.kind === 'create') {
          const payloadToSend = { ...item.payload, interviewId: String(interviewId) };
          const res = await fetchFn(getPostEndpoint(), {
            method: 'POST',
            headers: getScopedHeaders(),
            body: JSON.stringify(payloadToSend)
          });
          if (!res.ok) {
            if (isTerminalHttpStatus(res.status)) {
              if (typeof onSessionInvalid === 'function') onSessionInvalid({ status: res.status, kind: item.kind });
              continue;
            }
            remaining.push(item);
            continue;
          }
          const data = await res.json();
          if (data?.event?.client_event_key && data?.event?.event_id) {
            resolvedIdsByKey.set(data.event.client_event_key, data.event.event_id);
          }
        } else if (item.kind === 'return') {
          const id = item.eventId || resolvedIdsByKey.get(item.clientEventKey) || 'pending';
          const res = await fetchFn(getReturnEndpoint(id), {
            method: 'PUT',
            headers: getScopedHeaders(),
            body: JSON.stringify({
              interviewId: String(interviewId),
              clientEventKey: item.clientEventKey
            })
          });
          if (!res.ok) {
            if (isTerminalHttpStatus(res.status)) {
              if (typeof onSessionInvalid === 'function') onSessionInvalid({ status: res.status, kind: item.kind });
              continue;
            }
            remaining.push(item);
          }
        } else if (item.kind === 'acknowledge' || item.kind === 'acknowledge_by_key') {
          const id = item.eventId || resolvedIdsByKey.get(item.clientEventKey);
          if (!id) {
            remaining.push(item);
            continue;
          }
          const res = await fetchFn(getAckEndpoint(id), {
            method: 'PUT',
            headers: getScopedHeaders(),
            body: JSON.stringify({ interviewId: String(interviewId) })
          });
          if (!res.ok) {
            if (isTerminalHttpStatus(res.status)) {
              if (typeof onSessionInvalid === 'function') onSessionInvalid({ status: res.status, kind: item.kind });
              continue;
            }
            remaining.push(item);
          }
        }
      } catch {
        remaining.push(item);
      }
    }

    writePendingQueue(queueOwnerKey, remaining, storage);
  }

  function mergeEventIntoHistory(eventObj) {
    if (!eventObj) return;
    const idx = focusEvents.findIndex(
      (e) => e.client_event_key === eventObj.client_event_key || (eventObj.event_id && e.event_id === eventObj.event_id)
    );
    if (idx >= 0) {
      focusEvents[idx] = { ...focusEvents[idx], ...eventObj };
    } else {
      focusEvents.push(eventObj);
    }
  }

  function closeWarningModal() {
    if (warningModalEl && warningModalEl.parentNode) {
      warningModalEl.parentNode.removeChild(warningModalEl);
    }
    warningModalEl = null;
  }

  function renderWarningModal(eventRecord) {
    if (!documentRef || !documentRef.createElement || !active || destroyed) return;
    const mountParent = hostContainer || documentRef.body;
    if (!mountParent) return;

    closeWarningModal();

    const isRepeated = warningCount >= 2;
    const isFullscreenExit = eventRecord?.event_type === 'FULLSCREEN_EXIT';
    const headingText = isRepeated
      ? `Repeated Interview Focus Warning (${warningCount} Events Recorded)`
      : 'Interview Focus Warning';

    const bodyText = isRepeated
      ? `You have left the active interview screen ${warningCount} times. Please remain on InterviewIQ until you complete or explicitly end your interview. Frequent departures are recorded in your Interview Focus Monitoring report.`
      : (isFullscreenExit
        ? 'You exited fullscreen mode during an active interview. Please remain on InterviewIQ in focus mode until you complete your interview. This event has been recorded.'
        : 'You left the active interview screen. Please remain on InterviewIQ until you complete your interview. This event has been recorded.');

    const overlay = documentRef.createElement('div');
    overlay.className = 'iq-focus-overlay';
    overlay.id = 'iq-focus-warning-overlay';
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'iq-focus-warning-title');
    overlay.setAttribute('aria-describedby', 'iq-focus-warning-desc');

    overlay.innerHTML = `
      <div class="iq-focus-modal ${isRepeated ? 'is-repeated' : ''}">
        <div class="iq-focus-modal-badge-row">
          <span class="iq-focus-modal-icon" aria-hidden="true">${isRepeated ? '🚨' : '⚠️'}</span>
          <span class="iq-focus-modal-pill ${isRepeated ? 'is-repeated' : ''}">
            ${isRepeated ? `Focus Event #${warningCount}` : 'Focus Event Recorded'}
          </span>
        </div>
        <h2 id="iq-focus-warning-title" class="iq-focus-modal-title">${escapeFocusHtml(headingText)}</h2>
        <p id="iq-focus-warning-desc" class="iq-focus-modal-desc">${escapeFocusHtml(bodyText)}</p>
        <div class="iq-focus-modal-actions">
          ${(isFullscreenExit || (!getFullscreenElement(documentRef) && isFullscreenSupported(documentRef?.documentElement))) ? `
            <button type="button" class="btn btn-secondary iq-focus-reenter-fs-btn" id="iq-focus-reenter-fs-btn">
              Re-enter Fullscreen
            </button>
          ` : ''}
          <button type="button" class="btn btn-primary iq-focus-ack-btn" id="iq-focus-ack-continue-btn">
            Acknowledge &amp; Continue
          </button>
        </div>
      </div>
    `;

    const ackBtn = overlay.querySelector('#iq-focus-ack-continue-btn');
    if (ackBtn) {
      ackBtn.addEventListener('click', async () => {
        if (ackInProgress) return;
        ackInProgress = true;
        try {
          if (currentWarningEvent) {
            currentWarningEvent.acknowledged = true;
            currentWarningEvent.acknowledged_at = new Date().toISOString();
            mergeEventIntoHistory(currentWarningEvent);
            const serverAck = await syncAcknowledgeEvent(currentWarningEvent);
            if (serverAck) mergeEventIntoHistory(serverAck);
          }
          currentWarningEvent = null;
          awayIncident = null;
          closeWarningModal();
          if (typeof onFocusRestored === 'function') {
            onFocusRestored({ warningCount, focusEvents: [...focusEvents] });
          }
        } finally {
          ackInProgress = false;
        }
      });
    }

    const fsBtn = overlay.querySelector('#iq-focus-reenter-fs-btn');
    if (fsBtn) {
      fsBtn.addEventListener('click', async () => {
        suppressTemporarily(1000);
        const fsRes = await requestInterviewFullscreen(documentRef?.documentElement, documentRef);
        if (fsRes.entered) {
          wasFullscreen = true;
          fsBtn.disabled = true;
          fsBtn.textContent = 'Fullscreen Active ✓';
        }
      });
    }

    mountParent.appendChild(overlay);
    warningModalEl = overlay;
    if (ackBtn && typeof ackBtn.focus === 'function') {
      try { ackBtn.focus(); } catch { /* ignore in mock DOM */ }
    }
  }

  function triggerFocusIncident(eventType) {
    if (!active || destroyed) return null;
    if (eventType === 'PAGE_HIDDEN' && awayIncident) return awayIncident;

    const currentMs = nowFn();
    if (currentMs - lastEventMs < DEBOUNCE_WINDOW_MS && currentWarningEvent?.event_type === eventType) {
      return currentWarningEvent;
    }
    lastEventMs = currentMs;
    warningCount += 1;

    const key = `fev_${String(interviewId).slice(-12)}_${warningCount}_${currentMs}_${Math.random().toString(36).slice(2, 6)}`;
    const localRecord = {
      event_id: null,
      id: null,
      interview_id: String(interviewId),
      attempt_number: attemptNumber,
      event_type: eventType,
      client_event_key: key,
      event_timestamp: new Date(currentMs).toISOString(),
      return_timestamp: null,
      duration_away_sec: null,
      event_sequence: warningCount,
      acknowledged: false,
      acknowledged_at: null,
      _detectedAtMs: currentMs
    };

    mergeEventIntoHistory(localRecord);
    if (eventType === 'PAGE_HIDDEN') {
      awayIncident = localRecord;
    }
    currentWarningEvent = localRecord;

    if (typeof onWarningCountChange === 'function') {
      onWarningCountChange(warningCount, [...focusEvents]);
    }
    if (typeof onFocusLost === 'function') {
      onFocusLost(localRecord);
    }

    // Persist asynchronously with idempotency key (updates localRecord when server replies)
    void syncPostEvent({
      interviewId: String(interviewId),
      eventType,
      clientEventKey: key,
      attemptNumber: Math.max(1, Number(attemptNumber) || 1)
    }).then((serverEv) => {
      if (serverEv) {
        localRecord.event_id = serverEv.event_id || serverEv.id;
        localRecord.id = localRecord.event_id;
        localRecord.event_sequence = serverEv.event_sequence;
        mergeEventIntoHistory(serverEv);
      }
    });

    if (eventType === 'FULLSCREEN_EXIT') {
      // Candidate is still on the screen immediately when exiting fullscreen; show warning right away
      localRecord.return_timestamp = new Date(currentMs).toISOString();
      localRecord.duration_away_sec = 0;
      renderWarningModal(localRecord);
    }

    return localRecord;
  }

  function handleReturnFromAway() {
    if (!active || destroyed) return;
    if (!awayIncident) {
      if (currentWarningEvent && !currentWarningEvent.acknowledged && !warningModalEl) {
        renderWarningModal(currentWarningEvent);
      }
      return;
    }

    const incident = awayIncident;
    if (!incident.return_timestamp) {
      const elapsedSec = Math.max(0, Math.round((nowFn() - incident._detectedAtMs) / 1000));
      incident.return_timestamp = new Date().toISOString();
      incident.duration_away_sec = elapsedSec;
      mergeEventIntoHistory(incident);
      void syncReturnEvent(incident).then((updated) => {
        if (updated) mergeEventIntoHistory(updated);
      });
    }
    currentWarningEvent = incident;
    renderWarningModal(incident);
  }

  function handleVisibilityChange() {
    if (!active || destroyed || !documentRef) return;
    const isHidden = Boolean(documentRef.hidden || documentRef.visibilityState === 'hidden');
    if (isHidden) {
      triggerFocusIncident('PAGE_HIDDEN');
    } else {
      handleReturnFromAway();
    }
  }

  function handleWindowBlur() {
    // Window blur tab-switch detection removed.
  }

  function handleWindowFocus() {
    // Window focus return handler removed.
  }

  function handleFullscreenChange() {
    // Fullscreen-exit monitoring removed.
  }

  function handleBeforeUnload(event) {
    if (!active || destroyed) return undefined;
    event.preventDefault();
    event.returnValue = '';
    return '';
  }

  function start() {
    if (active || destroyed) return;
    active = true;
    wasFullscreen = Boolean(getFullscreenElement(documentRef));

    if (documentRef?.addEventListener) {
      documentRef.addEventListener('visibilitychange', handleVisibilityChange);
    }
    if (windowRef?.addEventListener) {
      windowRef.addEventListener('beforeunload', handleBeforeUnload);
      windowRef.addEventListener('online', flushPendingOperations);
    }
    if (currentWarningEvent && !currentWarningEvent.acknowledged) {
      renderWarningModal(currentWarningEvent);
    }
    void flushPendingOperations();
  }

  function stop() {
    if (destroyed) return;
    active = false;
    destroyed = true;
    if (pendingBlurTimer && clearTimeoutFn) {
      clearTimeoutFn(pendingBlurTimer);
      pendingBlurTimer = null;
    }
    if (documentRef?.removeEventListener) {
      documentRef.removeEventListener('visibilitychange', handleVisibilityChange);
    }
    if (windowRef?.removeEventListener) {
      windowRef.removeEventListener('beforeunload', handleBeforeUnload);
      windowRef.removeEventListener('online', flushPendingOperations);
    }
    closeWarningModal();
    closeEndConfirmationModal();
  }

  function closeEndConfirmationModal() {
    if (endConfirmModalEl && endConfirmModalEl.parentNode) {
      endConfirmModalEl.parentNode.removeChild(endConfirmModalEl);
    }
    endConfirmModalEl = null;
  }

  function openEndConfirmationModal({
    answeredCount = 0,
    totalQuestions = 1,
    badgeLabel = 'End Active Interview?',
    titleLabel = 'End Interview Session Early?',
    confirmLabel = 'Confirm End Interview',
    onConfirmEnd,
    onCancelEnd
  } = {}) {
    if (!documentRef || !documentRef.createElement || !active || destroyed) return;
    if (warningModalEl) {
      const ackBtn = warningModalEl.querySelector('#iq-focus-ack-continue-btn');
      if (ackBtn && typeof ackBtn.focus === 'function') {
        try { ackBtn.focus(); } catch { /* ignore */ }
      }
      return;
    }
    if (endConfirmModalEl) return;
    const mountParent = hostContainer || documentRef.body;
    if (!mountParent) return;

    const overlay = documentRef.createElement('div');
    overlay.className = 'iq-focus-overlay';
    overlay.id = 'iq-end-confirm-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'iq-end-confirm-title');

    overlay.innerHTML = `
      <div class="iq-focus-modal iq-focus-end-modal">
        <div class="iq-focus-modal-badge-row">
          <span class="iq-focus-modal-icon" aria-hidden="true">🛑</span>
          <span class="iq-focus-modal-pill">${escapeFocusHtml(badgeLabel)}</span>
        </div>
        <h2 id="iq-end-confirm-title" class="iq-focus-modal-title">${escapeFocusHtml(titleLabel)}</h2>
        <p class="iq-focus-modal-desc">
          You have answered <strong>${answeredCount}</strong> of <strong>${totalQuestions}</strong> question${totalQuestions === 1 ? '' : 's'}.
          ${answeredCount > 0
            ? 'Ending now will evaluate and save your completed answers and generate your final report.'
            : 'Ending now will exit this session cleanly and return your partial report.'}
        </p>
        <div class="iq-focus-modal-actions">
          <button type="button" class="btn btn-secondary" id="iq-end-cancel-btn">Cancel</button>
          <button type="button" class="btn btn-danger" id="iq-end-confirm-btn">${escapeFocusHtml(confirmLabel)}</button>
        </div>
      </div>
    `;

    let confirmed = false;
    const cancelBtn = overlay.querySelector('#iq-end-cancel-btn');
    const confirmBtn = overlay.querySelector('#iq-end-confirm-btn');

    if (cancelBtn) {
      cancelBtn.addEventListener('click', () => {
        closeEndConfirmationModal();
        if (typeof onCancelEnd === 'function') onCancelEnd();
      });
    }
    if (confirmBtn) {
      confirmBtn.addEventListener('click', () => {
        if (confirmed) return;
        confirmed = true;
        confirmBtn.disabled = true;
        closeEndConfirmationModal();
        if (typeof onConfirmEnd === 'function') onConfirmEnd();
      });
    }

    mountParent.appendChild(overlay);
    endConfirmModalEl = overlay;
    if (cancelBtn && typeof cancelBtn.focus === 'function') {
      try { cancelBtn.focus(); } catch { /* ignore */ }
    }
  }

  return {
    start,
    stop,
    setSessionCredentials,
    suppressTemporarily,
    flushPendingOperations,
    openEndConfirmationModal,
    closeEndConfirmationModal,
    handleVisibilityChange,
    handleWindowBlur,
    handleWindowFocus,
    handleFullscreenChange,
    handleBeforeUnload,
    getState: () => ({
      active,
      destroyed,
      warningCount,
      hasOpenWarning: Boolean(warningModalEl),
      hasOpenEndConfirm: Boolean(endConfirmModalEl),
      wasFullscreen,
      awayIncident: awayIncident ? { ...awayIncident } : null,
      pendingWarningEvent: currentWarningEvent && !currentWarningEvent.acknowledged ? { ...currentWarningEvent } : null,
      focusEvents: [...focusEvents]
    })
  };
}
