export const STORAGE_ACTIVE_REPORT_REF = 'ai_interview_active_report_v1';

/**
 * Persist a minimal reference to the currently open authenticated feedback report
 * in sessionStorage so a page refresh can restore it safely.
 * Unauthenticated Free Demo reports are intentionally excluded.
 */
export function saveActiveReportRef(reportId, userId, storage = globalThis?.sessionStorage) {
  if (!reportId || !userId || !storage || typeof storage.setItem !== 'function') {
    return false;
  }
  try {
    storage.setItem(
      STORAGE_ACTIVE_REPORT_REF,
      JSON.stringify({
        interviewId: String(reportId),
        userId: String(userId)
      })
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Load the persisted feedback report reference only when it belongs to userId.
 */
export function loadActiveReportRef(userId, storage = globalThis?.sessionStorage) {
  if (!userId || !storage || typeof storage.getItem !== 'function') {
    return null;
  }
  try {
    const raw = storage.getItem(STORAGE_ACTIVE_REPORT_REF);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      clearActiveReportRef(storage);
      return null;
    }
    const interviewId = typeof parsed.interviewId === 'string' ? parsed.interviewId.trim() : '';
    const storedUserId = parsed.userId !== undefined && parsed.userId !== null ? String(parsed.userId) : '';
    if (!interviewId || storedUserId !== String(userId)) {
      return null;
    }
    return { interviewId, userId: storedUserId };
  } catch {
    clearActiveReportRef(storage);
    return null;
  }
}

export function clearActiveReportRef(storage = globalThis?.sessionStorage) {
  try {
    if (storage && typeof storage.removeItem === 'function') {
      storage.removeItem(STORAGE_ACTIVE_REPORT_REF);
    }
  } catch {
    // ignore unavailable storage
  }
}

/**
 * Manage idempotent cleanup callbacks across top-level views.
 */
export function createViewCleanupController() {
  let activeCleanup = null;

  return {
    set(cleanupOrHandle) {
      const fn = typeof cleanupOrHandle === 'function'
        ? cleanupOrHandle
        : (typeof cleanupOrHandle?.cleanup === 'function' ? cleanupOrHandle.cleanup : null);
      activeCleanup = fn;
    },
    run() {
      const fn = activeCleanup;
      activeCleanup = null;
      if (typeof fn === 'function') {
        fn();
      }
    },
    hasActive() {
      return typeof activeCleanup === 'function';
    }
  };
}

/**
 * Reconcile client auth/session state after backend /api/auth/me check on startup.
 * Ensures an invalidated/expired JWT (401) clears stale in-memory user & report state
 * and routes cleanly back to the landing view.
 */
export async function reconcileStartupAuthState({
  state,
  syncFn,
  authState,
  hadAuthSession = false,
  storage = globalThis?.sessionStorage,
  onExpired = null,
  onAuthenticated = null
}) {
  if (!state || typeof syncFn !== 'function' || !authState) {
    return { status: 'skipped' };
  }

  const syncResult = await syncFn();
  const refreshed = authState.getCurrentUser();
  const sessionInvalidated = Boolean(syncResult?.expired) || ((hadAuthSession || Boolean(state.currentUser)) && !refreshed);

  if (sessionInvalidated) {
    state.currentUser = null;
    state.activeReport = null;
    state.activeSetupConfig = null;
    state.activeNavTab = 'dashboard';
    clearActiveReportRef(storage);
    if (state.currentView !== 'demo') {
      state.currentView = 'landing';
    }
    if (typeof onExpired === 'function') {
      onExpired();
    }
    return { status: 'expired' };
  }

  if (refreshed) {
    state.currentUser = refreshed;
    if (typeof onAuthenticated === 'function') {
      onAuthenticated(refreshed);
    }
    return { status: 'authenticated', user: refreshed };
  }

  return { status: 'anonymous' };
}
