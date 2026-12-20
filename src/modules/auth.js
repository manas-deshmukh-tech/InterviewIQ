import { clearDashboardAnalyticsCache } from './dashboardData.js';
import { clearPreparationCache } from './preparationCache.js';

export async function sha256(message) {
  const msgBuffer = new TextEncoder().encode(message);
  const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

export const API_BASE = (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_API_BASE)
  ? import.meta.env.VITE_API_BASE
  : '/api';
const STORAGE_USERS = 'ai_interview_users';
const STORAGE_CURRENT_USER = 'ai_interview_current_user';
const STORAGE_INTERVIEWS = 'ai_interview_sessions';
const STORAGE_DEMO_INTERVIEWS = 'ai_interview_demo_sessions';
const STORAGE_CUSTOM_QUESTIONS = 'ai_interview_custom_questions';
export const STORAGE_AUTH_TOKEN = 'ai_interview_token';

function normalizeOptionalProfileValue(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function normalizeUserProfile(user) {
  if (!user || typeof user !== 'object') return user;
  const rawTrack = user.targetRole !== undefined ? user.targetRole : user.target_role;
  const normalizedTrack = normalizeOptionalProfileValue(rawTrack);
  user.targetRole = normalizedTrack;
  user.target_role = normalizedTrack;
  user.level = normalizeOptionalProfileValue(user.level);
  return user;
}

function normalizeNetworkError(e) {
  if (e && (e.name === 'TypeError' || e.message === 'Load failed' || (e.message && e.message.includes('fetch')) || (e.message && e.message.includes('NetworkError')))) {
    return new Error('Could not connect to backend server. Please verify the API is running.');
  }
  return e;
}

export function getAuthHeaders() {
  const token = localStorage.getItem(STORAGE_AUTH_TOKEN);
  const headers = { 'Content-Type': 'application/json' };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

let pendingBackendSyncPromise = null;

// Sync local cache with Python database
export async function syncWithPythonBackend() {
  if (pendingBackendSyncPromise) {
    return pendingBackendSyncPromise;
  }

  pendingBackendSyncPromise = (async () => {
    let authenticated = false;
    let expired = false;
    try {
      const controller = new AbortController();
      const tId = setTimeout(() => controller.abort(), 2500);

      const headers = getAuthHeaders();
      const token = localStorage.getItem(STORAGE_AUTH_TOKEN);

      // If logged in, fetch authoritative user profile from MySQL /me endpoint
      let tokenCleared = false;
      if (token) {
        try {
          const meRes = await fetch(`${API_BASE}/auth/me`, { headers, signal: controller.signal });
          if (meRes.ok) {
            const meJson = await meRes.json();
            if (meJson.success && meJson.user) {
              authState.setCurrentUser(meJson.user);
              authenticated = true;
            }
          } else if (meRes.status === 401) {
            authState.logout();
            tokenCleared = true;
            expired = true;
          }
        } catch (err) {
          // silent on transient network issues
        }
      }

      // Only fetch interviews if the user is authenticated (has a token).
      // The /api/interviews endpoint requires authentication; calling it
      // without a token produces a 401 Unauthorized console error.
      if (token && !tokenCleared) {
        const iRes = await fetch(`${API_BASE}/interviews`, { headers, signal: controller.signal }).catch(() => null);
        clearTimeout(tId);

        if (iRes && iRes.ok) {
          const iJson = await iRes.json();
          if (iJson.success && Array.isArray(iJson.interviews)) {
            localStorage.setItem(STORAGE_INTERVIEWS, JSON.stringify(iJson.interviews));
          }
        }
      } else {
        clearTimeout(tId);
      }
    } catch (err) {
      console.info('Database offline fallback active:', err?.message);
    }
    return { authenticated, expired };
  })();

  try {
    return await pendingBackendSyncPromise;
  } finally {
    pendingBackendSyncPromise = null;
  }
}

// Initial mock users fallback
function initStorage() {
  if (!localStorage.getItem(STORAGE_USERS)) {
    const defaultUsers = [
      {
        id: 'usr_cand_1',
        name: 'Candidate',
        email: 'candidate@interviewiq.io',
        passwordHash: 'ef92b778bafe771e89245b89ecbc08a44a4e166c06659911881f383d4473e94f',
        role: 'Candidate',
        verified: true,
        consentDate: new Date().toISOString(),
        targetRole: 'Full Stack Engineer',
        level: 'Mid Level',
        avatar: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80'
      },
      {
        id: 'usr_mentor_1',
        name: 'Dr. Sarah Chen',
        email: 'sarah.chen@tech.org',
        passwordHash: 'ef92b778bafe771e89245b89ecbc08a44a4e166c06659911881f383d4473e94f',
        role: 'Mentor',
        verified: true,
        consentDate: new Date().toISOString(),
        organization: 'Silicon Valley Mentorship Circle',
        avatar: 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?w=150&auto=format&fit=crop&q=80'
      },
      {
        id: 'usr_admin_1',
        name: 'Marcus Vance',
        email: 'admin@interviewiq.internal',
        passwordHash: 'ef92b778bafe771e89245b89ecbc08a44a4e166c06659911881f383d4473e94f',
        role: 'Administrator',
        verified: true,
        consentDate: new Date().toISOString(),
        avatar: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=150&auto=format&fit=crop&q=80'
      }
    ];
    localStorage.setItem(STORAGE_USERS, JSON.stringify(defaultUsers));
  }


  // Initialize real interview storage (empty by default)
  if (!localStorage.getItem(STORAGE_INTERVIEWS)) {
    localStorage.setItem(STORAGE_INTERVIEWS, JSON.stringify([]));
  }

  // Initialize demo interview storage with sample interview
  if (!localStorage.getItem(STORAGE_DEMO_INTERVIEWS)) {
    const demoInterviews = [
      {
        id: 'inv_101',
        userId: 'usr_cand_1',
        title: 'Full Stack Simulation: Scalable Microservices',
        category: 'Software & Engineering',
        role: 'Full Stack Engineer',
        level: 'Mid Level',
        mode: 'Technical Simulation',
        persona: 'Vikram Malhotra',
        date: new Date(Date.now() - 86400000 * 2).toISOString(),
        overallScore: 84,
        metrics: {
          correctness: 86,
          depth: 82,
          clarity: 88,
          examples: 80,
          responseDelaySec: 2.1,
          avgPaceWpm: 142,
          fillerWordsCount: 3,
          fillerWordsList: ['like', 'basically'],
          pausesCount: 4
        },
        agreementWithHumanScore: 94,
        questionsCount: 4,
        status: 'Completed',
        feedbackSummary: 'Demonstrated high competence in Redis caching layers and asynchronous task queues. Refine runtime metrics on queue backpressure.',
        isDemo: true
      }
    ];
    localStorage.setItem(STORAGE_DEMO_INTERVIEWS, JSON.stringify(demoInterviews));
  }
}

initStorage();

export const authState = {
  getUsers() {
    return JSON.parse(localStorage.getItem(STORAGE_USERS) || '[]');
  },

  getCurrentUser() {
    const raw = localStorage.getItem(STORAGE_CURRENT_USER);
    if (!raw) return null;
    try {
      const u = JSON.parse(raw);
      if (u && typeof u === 'object') {
        normalizeUserProfile(u);
        if (!u.name && u.email) {
          const prefix = u.email.split('@')[0];
          u.name = prefix.charAt(0).toUpperCase() + prefix.slice(1);
        }
        return u;
      }
      return null;
    } catch {
      return null;
    }
  },

  async register({ name, email, password, role = 'Candidate', consent }) {
    const normalizedRole = typeof role === 'string' ? role.trim().toLowerCase() : '';
    if (normalizedRole === 'administrator' || normalizedRole === 'admin') {
      throw new Error('Administrator accounts cannot be self-registered. Please sign in with existing admin credentials.');
    }
    if (normalizedRole === 'mentor') {
      throw new Error('Mentor accounts cannot be self-registered. New accounts are created as Candidate accounts.');
    }
    const defaultRole = 'Candidate';
    if (!consent) {
      throw new Error('Candidate/User consent is mandatory under privacy regulations.');
    }
    if (!password || !password.trim()) {
      throw new Error('Password cannot be empty or contain only whitespace.');
    }
    if (password.length < 8) {
      throw new Error('Password must be at least 8 characters long.');
    }
    if (password.length > 128) {
      throw new Error('Password cannot exceed 128 characters.');
    }

    // 1. Try Python API
    try {
      const res = await fetch(`${API_BASE}/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, password, role: defaultRole, consent })
      });
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.user) {
          const users = this.getUsers();
          users.push(json.user);
          localStorage.setItem(STORAGE_USERS, JSON.stringify(users));
          return { user: json.user };
        }
      } else {
        const errJson = await res.json().catch(() => ({}));
        if (errJson.detail) throw new Error(errJson.detail);
        throw new Error(
          res.status >= 500
            ? 'Registration service unavailable. Please verify the backend server is running.'
            : 'Registration failed. Please try again.'
        );
      }
    } catch (e) {
      if (e.message && !e.message.includes('fetch') && e.message !== 'Load failed' && !e.message.includes('NetworkError')) {
        throw e;
      }
      throw new Error(e.message || 'Registration service unavailable. Please check your network connection.');
    }

    throw new Error('Registration failed. Please try again.');
  },

  async resendOtp(email) {
    const res = await fetch(`${API_BASE}/auth/resend-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email })
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(json.detail || 'Failed to resend verification code.');
    }
    return json;
  },

  async verifyOtp(email, otp) {
    const res = await fetch(`${API_BASE}/auth/verify-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, otp })
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json.success && json.user) {
      if (json.access_token) {
        localStorage.setItem(STORAGE_AUTH_TOKEN, json.access_token);
      }
      clearDashboardAnalyticsCache();
      clearPreparationCache();
      this.setCurrentUser(json.user);
      return json.user;
    } else {
      throw new Error(json.detail || 'Invalid or expired verification code.');
    }
  },

  async requestPasswordReset(email) {
    try {
      const res = await fetch(`${API_BASE}/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.detail || 'Failed to request password reset code.');
      }
      return json;
    } catch (e) {
      throw normalizeNetworkError(e);
    }
  },

  async verifyPasswordResetOtp(email, otp) {
    try {
      const res = await fetch(`${API_BASE}/auth/verify-reset-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, otp })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.detail || 'Invalid or expired verification code.');
      }
      return json;
    } catch (e) {
      throw normalizeNetworkError(e);
    }
  },

  async resetPassword({ email, resetToken, newPassword }) {
    if (!newPassword || !newPassword.trim()) {
      throw new Error('New password cannot be empty or contain only whitespace.');
    }
    if (newPassword.length < 8) {
      throw new Error('New password must be at least 8 characters long.');
    }
    if (newPassword.length > 128) {
      throw new Error('New password cannot exceed 128 characters.');
    }

    try {
      const res = await fetch(`${API_BASE}/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, resetToken, newPassword })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.detail || 'Failed to reset password.');
      }
      return json;
    } catch (e) {
      throw normalizeNetworkError(e);
    }
  },

  async login(email, password) {
    const cleanEmail = String(email || '').trim();
    if (!cleanEmail) {
      throw new Error('Email address is required.');
    }
    if (!password) {
      throw new Error('Password is required.');
    }

    try {
      const res = await fetch(`${API_BASE}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleanEmail, password })
      });
      if (res.ok) {
        const json = await res.json().catch(() => ({}));
        if (json.success && json.user) {
          if (json.access_token) {
            localStorage.setItem(STORAGE_AUTH_TOKEN, json.access_token);
          }
          clearDashboardAnalyticsCache();
          clearPreparationCache();
          this.setCurrentUser(json.user);
          return json.user;
        }
        throw new Error(json.detail || 'Unexpected authentication response from server.');
      }

      const errJson = await res.json().catch(() => ({}));
      if (errJson.detail === 'EMAIL_UNVERIFIED') throw new Error('EMAIL_UNVERIFIED');
      if (errJson.detail) throw new Error(errJson.detail);
      throw new Error(
        res.status >= 500
          ? 'Could not connect to backend server. Please verify the API is running.'
          : 'Sign in failed. Please check your credentials and try again.'
      );
    } catch (e) {
      throw normalizeNetworkError(e);
    }
  },

  setCurrentUser(user) {
    if (user && typeof user === 'object') {
      if (typeof user.then === 'function') {
        user.then(resolved => this.setCurrentUser(resolved));
        return;
      }
      normalizeUserProfile(user);
      if (!user.name && user.email) {
        const prefix = user.email.split('@')[0];
        user.name = prefix.charAt(0).toUpperCase() + prefix.slice(1);
      }
      localStorage.setItem(STORAGE_CURRENT_USER, JSON.stringify(user));
    } else {
      localStorage.removeItem(STORAGE_CURRENT_USER);
    }
  },

  logout() {
    clearDashboardAnalyticsCache();
    clearPreparationCache();
    localStorage.removeItem(STORAGE_AUTH_TOKEN);
    this.setCurrentUser(null);
  },

  async updateUser(userId, updatedFields) {
    const normalizedUpdates = { ...updatedFields };
    if ('targetRole' in normalizedUpdates || 'target_role' in normalizedUpdates) {
      const cleanTrack = normalizeOptionalProfileValue(
        normalizedUpdates.targetRole !== undefined ? normalizedUpdates.targetRole : normalizedUpdates.target_role
      );
      normalizedUpdates.targetRole = cleanTrack;
      normalizedUpdates.target_role = cleanTrack;
    }
    if ('level' in normalizedUpdates) {
      normalizedUpdates.level = normalizeOptionalProfileValue(normalizedUpdates.level);
    }

    let apiUpdatedUser = null;

    // 1. Try Python SQLite/MySQL API
    try {
      const res = await fetch(`${API_BASE}/auth/user/${userId}`, {
        method: 'PUT',
        headers: getAuthHeaders(),
        body: JSON.stringify(normalizedUpdates)
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.detail || 'Failed to update profile.');
      }
      if (json.success && json.user) {
        apiUpdatedUser = normalizeUserProfile({ ...json.user });
      }
    } catch (e) {
      const isNetworkError = e && (
        e.name === 'TypeError' ||
        e.message === 'Load failed' ||
        (e.message && (e.message.includes('fetch') || e.message.includes('NetworkError')))
      );
      if (!isNetworkError || localStorage.getItem(STORAGE_AUTH_TOKEN)) {
        throw normalizeNetworkError(e);
      }
    }

    // 2. Sync local cache only after API succeeds (or offline fallback without token)
    let users = this.getUsers();
    const index = users.findIndex(u => u.id === userId);
    const mergedUser = normalizeUserProfile(
      apiUpdatedUser
        ? { ...(index !== -1 ? users[index] : {}), ...apiUpdatedUser }
        : { ...(index !== -1 ? users[index] : { id: userId }), ...normalizedUpdates }
    );
    if (index !== -1) {
      users[index] = mergedUser;
    } else if (apiUpdatedUser) {
      users.push(mergedUser);
    }
    localStorage.setItem(STORAGE_USERS, JSON.stringify(users));
    const current = this.getCurrentUser();
    if (current && current.id === userId) {
      this.setCurrentUser(mergedUser);
    }
    clearPreparationCache(userId);
    return mergedUser;
  },

  async changePassword(userId, currentPassword, newPassword) {
    if (!newPassword || !newPassword.trim()) {
      throw new Error('New password cannot be empty or contain only whitespace.');
    }
    if (newPassword.length < 8) {
      throw new Error('New password must be at least 8 characters long.');
    }
    if (newPassword.length > 128) {
      throw new Error('New password cannot exceed 128 characters.');
    }

    try {
      const res = await fetch(`${API_BASE}/auth/change-password`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ userId, currentPassword, newPassword })
      });
      if (res.ok) return true;
      const errJson = await res.json().catch(() => ({}));
      if (errJson.detail) throw new Error(errJson.detail);
    } catch (e) {
      if (e.message && !e.message.includes('fetch') && e.message !== 'Load failed' && !e.message.includes('NetworkError')) throw e;
    }

    const users = this.getUsers();
    const user = users.find(u => u.id === userId);
    if (!user) throw new Error('User not found.');
    const currHash = await sha256(currentPassword);
    if (user.passwordHash !== currentPassword && user.passwordHash !== currHash) {
      throw new Error('Current password is incorrect.');
    }
    user.passwordHash = newPassword;
    localStorage.setItem(STORAGE_USERS, JSON.stringify(users));
    this.setCurrentUser(user);
    return true;
  },

  async requestEmailChange(userIdOrEmail, maybeEmail) {
    const newEmail = (maybeEmail || userIdOrEmail || '').trim();
    if (!newEmail) throw new Error('New email address is required.');

    const res = await fetch(`${API_BASE}/auth/change-email/request`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ newEmail })
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(json.detail || 'Failed to dispatch verification code.');
    }
    return json;
  },

  async verifyNewEmail(userIdOrOtp, maybeOtp) {
    const otp = (maybeOtp || userIdOrOtp || '').trim();
    if (!otp) throw new Error('Verification code is required.');

    const res = await fetch(`${API_BASE}/auth/change-email/verify`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ otp })
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(json.detail || 'Failed to verify verification code.');
    }
    if (json.access_token) {
      localStorage.setItem(STORAGE_AUTH_TOKEN, json.access_token);
    }
    if (json.user) {
      this.setCurrentUser(json.user);
      const users = this.getUsers();
      const idx = users.findIndex(u => u.id === json.user.id);
      if (idx !== -1) {
        users[idx] = { ...users[idx], ...json.user };
        localStorage.setItem(STORAGE_USERS, JSON.stringify(users));
      }
      return json.user;
    }
    return json;
  },

  deleteAccount(userId) {
    try {
      fetch(`${API_BASE}/auth/user/${userId}`, {
        method: 'DELETE',
        headers: getAuthHeaders()
      });
    } catch (e) {
      // silent
    }

    let users = this.getUsers();
    users = users.filter(u => u.id !== userId);
    localStorage.setItem(STORAGE_USERS, JSON.stringify(users));

    let interviews = interviewStore.getAll();
    interviews = interviews.filter(i => i.userId !== userId);
    localStorage.setItem(STORAGE_INTERVIEWS, JSON.stringify(interviews));

    this.logout();
  }
};

const pendingSavePromises = new Set();

export const interviewStore = {
  async waitForPendingSaves() {
    if (pendingSavePromises.size === 0) return;
    await Promise.allSettled(Array.from(pendingSavePromises));
  },

  getAll() {
    return JSON.parse(localStorage.getItem(STORAGE_INTERVIEWS) || '[]');
  },

  // Get demo interviews (sample only)
  getDemoInterviews() {
    return JSON.parse(localStorage.getItem(STORAGE_DEMO_INTERVIEWS) || '[]');
  },
  // Get demo interviews for a specific user
  getDemoUserInterviews(userId) {
    return this.getDemoInterviews().filter(i => i.userId === userId);
  },
  // Return real interviews for a specific user (excluding demo entries)
  getUserInterviews(userId) {
    return this.getAll().filter(i => (i.userId === userId || i.user_id === userId) && !i.isDemo);
  },
  // Return combined real + demo interviews for UI that wants both
  getCombinedUserInterviews(userId) {
    return [...this.getUserInterviews(userId), ...this.getDemoUserInterviews(userId)];
  },
  
  async syncWithBackend(userId) {
    try {
      const headers = getAuthHeaders();
      const url = userId ? `${API_BASE}/interviews?userId=${encodeURIComponent(userId)}` : `${API_BASE}/interviews`;
      const res = await fetch(url, { headers });
      if (res.ok) {
        const json = await res.json();
        if (json.success && Array.isArray(json.interviews)) {
          const currentAll = this.getAll();
          const backendIds = new Set(json.interviews.map(i => i.id));
          // Normalize interviews to ensure both overallScore and overall_score are identical numbers
          const normalizedBackend = json.interviews.map(inv => {
            const nested = (inv.report && typeof inv.report === 'object') ? inv.report : {};
            let score = null;
            if (typeof inv.overallScore === 'number' && Number.isFinite(inv.overallScore)) score = Math.round(inv.overallScore);
            else if (typeof nested.overallScore === 'number' && Number.isFinite(nested.overallScore)) score = Math.round(nested.overallScore);
            else if (typeof inv.overall_score === 'number' && Number.isFinite(inv.overall_score)) score = Math.round(inv.overall_score);
            else if (typeof nested.overall_score === 'number' && Number.isFinite(nested.overall_score)) score = Math.round(nested.overall_score);
            else score = 0;

            return {
              ...nested,
              ...inv,
              overallScore: score,
              overall_score: score
            };
          });

          // Preserve unsynced local records (including active user's pending saves/deletes)
          // and exclude demo entries
          const deletePendingIds = new Set(
            currentAll.filter(i => i && i.deletePending).map(i => i.id)
          );
          const filteredBackend = normalizedBackend.filter(i => !deletePendingIds.has(i.id));
          const remainingLocal = currentAll.filter(i =>
            !i.isDemo &&
            !backendIds.has(i.id) &&
            (i.syncPending === true || i.deletePending === true || !userId || i.userId !== userId)
          );
          const merged = [...filteredBackend, ...remainingLocal];
          localStorage.setItem(STORAGE_INTERVIEWS, JSON.stringify(merged));
          return this.getUserInterviews(userId);
        }
      }
    } catch (e) {
      console.info('Backend interview sync active with local cache:', e.message);
    }
    return this.getUserInterviews(userId);
  },

  async getInterviewById(interviewId) {
    if (!interviewId) return null;
    const all = this.getAll();
    const found = all.find(i => String(i.id) === String(interviewId) && !i.deletePending);
    if (found) return found;
    try {
      const headers = getAuthHeaders();
      const res = await fetch(`${API_BASE}/interviews/${encodeURIComponent(interviewId)}`, { headers });
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.interview) {
          return json.interview;
        }
      } else if (res.status !== 404) {
        console.warn(`Failed to fetch interview ${interviewId}: HTTP ${res.status}`);
      }
    } catch (e) {
      console.warn(`Network error fetching interview ${interviewId}:`, e?.message);
    }
    return null;
  },

  saveInterview(interviewData) {
    const interviews = this.getAll();
    const newEntry = {
      id: 'inv_' + Date.now(),
      date: new Date().toISOString(),
      ...interviewData,
      syncPending: true,
      syncError: null
    };

    // Save to local storage for immediate UI rendering
    interviews.unshift(newEntry);
    localStorage.setItem(STORAGE_INTERVIEWS, JSON.stringify(interviews));
    clearDashboardAnalyticsCache(newEntry.userId);
    clearPreparationCache(newEntry.userId);

    // Authoritative persist to backend
    try {
      const savePromise = fetch(`${API_BASE}/interviews`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify(newEntry)
      })
      .then(async res => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        return res.json();
      })
      .then(json => {
        if (json && json.success && json.interview) {
          const all = this.getAll();
          const idx = all.findIndex(i => i.id === newEntry.id);
          if (idx !== -1) {
            all[idx] = { ...newEntry, ...json.interview, syncPending: false, syncError: null };
            localStorage.setItem(STORAGE_INTERVIEWS, JSON.stringify(all));
            clearDashboardAnalyticsCache(newEntry.userId);
            clearPreparationCache(newEntry.userId);
          }
        }
      })
      .catch(err => {
        console.info('Backend async save deferred:', err.message);
        const all = this.getAll();
        const idx = all.findIndex(i => i.id === newEntry.id);
        if (idx !== -1) {
          all[idx] = { ...all[idx], syncPending: true, syncError: err.message };
          localStorage.setItem(STORAGE_INTERVIEWS, JSON.stringify(all));
        }
      })
      .finally(() => {
        pendingSavePromises.delete(savePromise);
      });
      pendingSavePromises.add(savePromise);
    } catch (e) {
      // silent
    }

    return newEntry;
  },

  deleteInterview(interviewId) {
    // Mark deletePending locally immediately so UI/sync respect intent
    const current = this.getAll();
    const marked = current.map(i =>
      i.id === interviewId ? { ...i, deletePending: true } : i
    );
    localStorage.setItem(STORAGE_INTERVIEWS, JSON.stringify(marked));
    clearDashboardAnalyticsCache();
    clearPreparationCache();

    try {
      fetch(`${API_BASE}/interviews/${encodeURIComponent(interviewId)}`, {
        method: 'DELETE',
        headers: getAuthHeaders()
      })
      .then(res => {
        if (res.ok || res.status === 404) {
          const all = this.getAll().filter(i => i.id !== interviewId);
          localStorage.setItem(STORAGE_INTERVIEWS, JSON.stringify(all));
          clearDashboardAnalyticsCache();
          clearPreparationCache();
        }
      })
      .catch(err => {
        console.info('Backend async delete deferred:', err?.message);
      });
    } catch (e) {
      // silent
    }
  }
};
