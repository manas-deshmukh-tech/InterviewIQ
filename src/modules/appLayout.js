import { interviewStore, authState } from './auth.js';
import { renderInterviewSetup } from './interviewSetup.js';
import { groupInterviewSessions, getSessionScore } from './interviewGrouping.js';
import { renderStudentDashboard, escapeHtml, markOnboardingStep } from './dashboardAnalytics.js';
import { renderMyPreparation } from './preparation.js';
import { mountMyProgress } from './myProgress.js';

export const STORAGE_SIDEBAR_COLLAPSED = 'ai_interview_sidebar_collapsed_v1';

/**
 * Safely read the persisted sidebar collapse state from storage.
 * Falls back to expanded (false) for missing, invalid, or unavailable storage.
 */
export function readSidebarCollapsedPref(storage = globalThis?.localStorage) {
  try {
    if (!storage || typeof storage.getItem !== 'function') return false;
    return storage.getItem(STORAGE_SIDEBAR_COLLAPSED) === 'true';
  } catch {
    return false;
  }
}

/**
 * Safely persist the sidebar collapse state without storing any sensitive info.
 */
export function writeSidebarCollapsedPref(collapsed, storage = globalThis?.localStorage) {
  try {
    if (!storage || typeof storage.setItem !== 'function') return false;
    storage.setItem(STORAGE_SIDEBAR_COLLAPSED, collapsed ? 'true' : 'false');
    return true;
  } catch {
    return false;
  }
}

function setElementCollapsedClass(el, collapsed) {
  if (!el) return;
  if (el.classList && typeof el.classList.toggle === 'function') {
    el.classList.toggle('is-collapsed', Boolean(collapsed));
    return;
  }
  const tokens = String(el.className || '')
    .split(/\s+/)
    .filter((token) => token && token !== 'is-collapsed');
  if (collapsed) tokens.push('is-collapsed');
  el.className = tokens.join(' ');
}

/**
 * InterviewIQ Authenticated App Shell Layout
 * Sidebar on the left:
 * - Dashboard
 * - Start Interview
 * - My Interviews
 * - Practice & Learn
 * - My Preparation
 * - My Progress
 *
 * Top right of the page:
 * - Theme toggle (Light / Dark mode)
 * - User Profile button & dropdown menu (identical to first page)
 *
 * Main content area displays a clean blank page by default on sign in / sign up.
 */
let activeDocumentMenuClickHandler = null;

export function renderAppLayout(container, {
  currentUser,
  activeTab = 'dashboard',
  onTabChange,
  onStartActiveInterview,
  onViewReport,
  onSignOut,
  onEditProfile,
  onToggleTheme,
  currentTheme = 'dark',
  initialSetupConfig = null,
  initialPracticeModuleIdx = null,
  initialPrepTarget = null
}) {
  const user = currentUser || authState.getCurrentUser() || { id: 'default', name: 'Candidate', email: 'candidate@interviewiq.com', role: 'Candidate' };
  let currentActiveTab = activeTab;
  let setupOverrideConfig = initialSetupConfig;
  let activePracticeModuleIdx = Number.isFinite(Number(initialPracticeModuleIdx)) ? Number(initialPracticeModuleIdx) : null;
  let prepTargetConfig = initialPrepTarget;
  let isSidebarCollapsed = readSidebarCollapsedPref();

  function getPageTitle(tab) {
    switch (tab) {
      case 'dashboard':
        return 'Dashboard';
      case 'start_interview':
        return 'Start Interview';
      case 'my_interviews':
        return 'My Interviews';
      case 'practice_learn':
        return 'Practice & Learn';
      case 'my_preparation':
        return 'My Preparation';
      case 'my_progress':
        return 'My Progress';
      default:
        return 'Dashboard';
    }
  }

  function render() {
    const isLight = currentTheme === 'light';
    const themeIcon = isLight 
      ? `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>`
      : `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>`;

    const collapseLabel = isSidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar';
    container.innerHTML = `
      <div class="app-sidebar-layout">

        <!-- ========================================================
             LEFT SIDEBAR FOR INTERVIEWIQ (NO NUMBERING)
             ======================================================== -->
        <aside class="app-sidebar ${isSidebarCollapsed ? 'is-collapsed' : ''}" id="app-sidebar" aria-label="Primary Sidebar">
          
          <!-- Top: Brand Header & Collapse Control -->
          <div class="app-sidebar-top">
            <div class="app-sidebar-header">
              <a href="#" class="app-sidebar-brand" id="sidebar-brand-btn" aria-label="InterviewIQ Dashboard" title="InterviewIQ Dashboard">
                <img
                  src="/interviewiq-sidebar-logo-dark.png"
                  alt="InterviewIQ"
                  width="1024"
                  height="341"
                  class="app-sidebar-brand-logo app-sidebar-brand-logo-dark"
                />
                <img
                  src="/interviewiq-sidebar-logo.png"
                  alt="InterviewIQ"
                  width="1024"
                  height="341"
                  class="app-sidebar-brand-logo app-sidebar-brand-logo-light"
                />
                <span class="app-sidebar-brand-compact" aria-hidden="true">IQ</span>
              </a>
              <button
                type="button"
                class="app-sidebar-collapse-btn"
                id="sidebar-collapse-btn"
                aria-expanded="${isSidebarCollapsed ? 'false' : 'true'}"
                aria-controls="app-sidebar-nav"
                aria-label="${collapseLabel}"
                title="${collapseLabel}"
              >
                <svg class="app-sidebar-collapse-icon" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
                  <line x1="9" y1="3" x2="9" y2="21"></line>
                  <polyline points="16 15 13 12 16 9"></polyline>
                </svg>
              </button>
            </div>

            <!-- Navigation Menu (Clean Icons + Names, No Numbering) -->
            <nav class="app-sidebar-nav" id="app-sidebar-nav" aria-label="Student Navigation">
              
              <!-- Dashboard -->
              <button type="button" class="app-sidebar-nav-item ${currentActiveTab === 'dashboard' ? 'active' : ''}" data-tab="dashboard" aria-label="Dashboard" ${currentActiveTab === 'dashboard' ? 'aria-current="page"' : ''} data-tooltip="Dashboard">
                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="flex-shrink: 0;" aria-hidden="true">
                  <rect x="3" y="3" width="7" height="9"></rect>
                  <rect x="14" y="3" width="7" height="5"></rect>
                  <rect x="14" y="12" width="7" height="9"></rect>
                  <rect x="3" y="16" width="7" height="5"></rect>
                </svg>
                <span class="app-sidebar-nav-label">Dashboard</span>
                <span class="app-sidebar-nav-tooltip" role="tooltip">Dashboard</span>
              </button>

              <!-- Start Interview -->
              <button type="button" class="app-sidebar-nav-item ${currentActiveTab === 'start_interview' ? 'active' : ''}" data-tab="start_interview" aria-label="Start Interview" ${currentActiveTab === 'start_interview' ? 'aria-current="page"' : ''} data-tooltip="Start Interview">
                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="flex-shrink: 0;" aria-hidden="true">
                  <polygon points="5 3 19 12 5 21 5 3"></polygon>
                </svg>
                <span class="app-sidebar-nav-label">Start Interview</span>
                <span class="badge badge-emerald app-sidebar-nav-badge" style="margin-left: auto; font-size: 0.65rem; padding: 0.15rem 0.45rem;">Live</span>
                <span class="app-sidebar-nav-tooltip" role="tooltip">Start Interview</span>
              </button>

              <!-- My Interviews -->
              <button type="button" class="app-sidebar-nav-item ${currentActiveTab === 'my_interviews' ? 'active' : ''}" data-tab="my_interviews" aria-label="My Interviews" ${currentActiveTab === 'my_interviews' ? 'aria-current="page"' : ''} data-tooltip="My Interviews">
                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="flex-shrink: 0;" aria-hidden="true">
                  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
                </svg>
                <span class="app-sidebar-nav-label">My Interviews</span>
                <span class="app-sidebar-nav-tooltip" role="tooltip">My Interviews</span>
              </button>

              <!-- Practice & Learn -->
              <button type="button" class="app-sidebar-nav-item ${currentActiveTab === 'practice_learn' ? 'active' : ''}" data-tab="practice_learn" aria-label="Practice & Learn" ${currentActiveTab === 'practice_learn' ? 'aria-current="page"' : ''} data-tooltip="Practice & Learn">
                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="flex-shrink: 0;" aria-hidden="true">
                  <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path>
                  <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path>
                </svg>
                <span class="app-sidebar-nav-label">Practice &amp; Learn</span>
                <span class="app-sidebar-nav-tooltip" role="tooltip">Practice &amp; Learn</span>
              </button>

              <!-- My Preparation -->
              <button type="button" class="app-sidebar-nav-item ${currentActiveTab === 'my_preparation' ? 'active' : ''}" data-tab="my_preparation" aria-label="My Preparation" ${currentActiveTab === 'my_preparation' ? 'aria-current="page"' : ''} data-tooltip="My Preparation">
                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="flex-shrink: 0;" aria-hidden="true">
                  <path d="M9 11l3 3L22 4"></path>
                  <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path>
                </svg>
                <span class="app-sidebar-nav-label">My Preparation</span>
                <span class="app-sidebar-nav-tooltip" role="tooltip">My Preparation</span>
              </button>

              <!-- My Progress -->
              <button type="button" class="app-sidebar-nav-item ${currentActiveTab === 'my_progress' ? 'active' : ''}" data-tab="my_progress" aria-label="My Progress" ${currentActiveTab === 'my_progress' ? 'aria-current="page"' : ''} data-tooltip="My Progress">
                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="flex-shrink: 0;" aria-hidden="true">
                  <line x1="18" y1="20" x2="18" y2="10"></line>
                  <line x1="12" y1="20" x2="12" y2="4"></line>
                  <line x1="6" y1="20" x2="6" y2="14"></line>
                </svg>
                <span class="app-sidebar-nav-label">My Progress</span>
                <span class="app-sidebar-nav-tooltip" role="tooltip">My Progress</span>
              </button>

            </nav>
          </div>

          <!-- Bottom: Clean Status Footer -->
          <div class="app-sidebar-footer" title="InterviewIQ Platform — Verified">
            <span class="app-sidebar-footer-brand">
              <span class="app-sidebar-status-dot" aria-hidden="true"></span>
              <span class="app-sidebar-footer-text">InterviewIQ Platform</span>
            </span>
            <span class="badge app-sidebar-footer-badge">Verified</span>
          </div>

        </aside>

        <!-- ========================================================
             MAIN CONTENT AREA (WITH TOP RIGHT PROFILE & THEME TOGGLE)
             ======================================================== -->
        <main class="app-main-content" id="app-main-content">
          
          <!-- Persistent Top Header Bar (With Profile & Dark/Light mode on Top Right) -->
          <header class="app-top-header" style="display: flex; justify-content: space-between; align-items: center; padding: 0.85rem 2.25rem; border-bottom: 1px solid var(--border-subtle); background: var(--bg-surface); flex-shrink: 0; min-height: 64px;">
            
            <!-- Left: Active Tab Title -->
            <div style="display: flex; align-items: center; gap: 0.75rem;">
              <h1 style="font-size: 1.35rem; font-weight: 800; color: var(--text-main); margin: 0; letter-spacing: -0.02em;">
                ${getPageTitle(currentActiveTab)}
              </h1>
            </div>

            <!-- Right: Dark/Light Mode & User Profile Dropdown (Same as first page) -->
            <div style="display: flex; align-items: center; gap: 1rem;" id="app-top-user-section">
              
              <!-- Theme Toggle Button -->
              <button type="button" class="btn-theme-toggle" id="app-top-theme-toggle" title="Switch to ${isLight ? 'Dark' : 'Light'} Mode">
                ${themeIcon}
              </button>

              <!-- Profile Badge & Dropdown -->
              <div class="user-menu-wrapper" id="app-top-user-menu-wrapper">
                <button type="button" class="user-badge-btn" id="app-top-user-menu-toggle" aria-expanded="false" aria-haspopup="true">
                  <img src="${escapeHtml(user.avatar || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100')}" alt="${escapeHtml(user.name || 'User')}" class="user-avatar-sm" />
                  <div style="display: flex; flex-direction: column; align-items: flex-start; text-align: left; justify-content: center;">
                    <div style="font-weight: 700; font-size: 0.92rem; color: var(--text-main); line-height: 1.2; white-space: nowrap;">${escapeHtml(user.name || (user.email ? user.email.split('@')[0] : 'Candidate'))}</div>
                    <span class="role-pill ${escapeHtml(user.role || 'Candidate')}" style="font-size: 0.63rem; font-weight: 700; padding: 0.08rem 0.42rem; letter-spacing: 0.05em; margin-top: 2px; line-height: 1.2; border-radius: 9999px;">${escapeHtml(user.role || 'Candidate')}</span>
                  </div>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-left: 0.25rem; color: var(--text-muted);"><polyline points="6 9 12 15 18 9"></polyline></svg>
                </button>

                <!-- Dropdown Menu -->
                <div class="user-dropdown-menu" id="app-top-user-dropdown-menu" style="display: none;">
                  <div class="user-dropdown-header">
                    <div class="user-name">${escapeHtml(user.name || (user.email ? user.email.split('@')[0] : 'Candidate'))}</div>
                    <div class="user-email">${escapeHtml(user.email)}</div>
                  </div>
                  <button type="button" class="dropdown-item" id="app-top-btn-edit-profile">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>
                    My Profile
                  </button>
                  <button type="button" class="dropdown-item dropdown-logout" id="app-top-btn-dropdown-logout">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path><polyline points="16 17 21 12 16 7"></polyline><line x1="21" y1="12" x2="9" y2="12"></line></svg>
                    Sign Out
                  </button>
                </div>
              </div>

            </div>

          </header>

          <!-- Main View Body -->
          <div style="flex: 1 1 auto; overflow-y: auto;">
            ${renderMainView()}
          </div>

        </main>

      </div>
    `;

    bindSidebarEvents();
    bindTopHeaderEvents();
    bindMainViewEvents();
  }

  function renderMainView() {
    switch (currentActiveTab) {
      case 'dashboard':
        return `<div id="subview-dashboard-analytics"></div>`;
      case 'start_interview':
        return `<div id="subview-interview-setup" style="padding: 1.5rem 2.25rem;"></div>`;
      case 'my_interviews':
        return renderMyInterviews();
      case 'practice_learn':
        return renderPracticeLearn();
      case 'my_preparation':
        return `<div id="subview-my-preparation"></div>`;
      case 'my_progress':
        return `<div id="subview-my-progress"></div>`;
      default:
        return `<div id="subview-dashboard-analytics"></div>`;
    }
  }

  /**
   * 3. My Interviews: History and past evaluations (Grouped Series & Attempt Selector)
   */
  function renderMyInterviews() {
    const rawInterviews = interviewStore.getUserInterviews(user.id);
    const seriesList = groupInterviewSessions(rawInterviews, user.id);

    return `
      <div class="fade-in" style="padding: 1.75rem 2.25rem;">
        
        <!-- Header -->
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 1.75rem;">
          <div>
            <h2 style="font-size: 1.45rem; font-weight: 800; color: var(--text-main); margin: 0; letter-spacing: -0.02em;">
              Past Sessions &amp; Dossiers
            </h2>
            <p style="font-size: 0.86rem; color: var(--text-muted); margin: 0.2rem 0 0;">
              Review recorded AI evaluations, rubric evidence dossiers, and spoken telemetry.
            </p>
          </div>

          <button type="button" class="btn btn-primary" id="history-start-btn" style="display: inline-flex; align-items: center; gap: 0.45rem; padding: 0.65rem 1.4rem; border-radius: 9999px;">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
            New Interview
          </button>
        </div>

        ${seriesList.length === 0 ? `
          <div class="glass-card" style="padding: 3.5rem 1.5rem; text-align: center; border-radius: var(--radius-lg);">
            <div style="font-size: 2.2rem; margin-bottom: 0.75rem;">📁</div>
            <h3 style="font-size: 1.15rem; font-weight: 700; color: var(--text-main); margin-bottom: 0.35rem;">No Completed Interviews Yet</h3>
            <p style="font-size: 0.88rem; color: var(--text-muted); max-width: 420px; margin: 0 auto 1.25rem;">
              You have not completed any mock interview sessions yet. Launch your first round to get explainable rubric feedback!
            </p>
            <button type="button" class="btn btn-primary" id="empty-history-start-btn" style="border-radius: 9999px; padding: 0.7rem 1.6rem;">
              Start Your First Interview
            </button>
          </div>
        ` : `
          <div class="glass-card" style="padding: 1.25rem 1.5rem; border-radius: var(--radius-lg); overflow: hidden;">
            <div style="overflow-x: auto;">
              <table style="width: 100%; border-collapse: collapse; text-align: left; font-size: 0.88rem;">
                <thead>
                  <tr style="border-bottom: 1px solid var(--border-subtle); color: var(--text-muted); font-size: 0.74rem; text-transform: uppercase; letter-spacing: 0.04em;">
                    <th style="padding: 0.75rem 0.6rem;">Date &amp; Title</th>
                    <th style="padding: 0.75rem 0.6rem;">Track</th>
                    <th style="padding: 0.75rem 0.6rem;">Role Level</th>
                    <th style="padding: 0.75rem 0.6rem;">Score</th>
                    <th style="padding: 0.75rem 0.6rem;">Pace / Telemetry</th>
                    <th style="padding: 0.75rem 0.6rem; text-align: right;">Action</th>
                  </tr>
                </thead>
                <tbody>
                  ${seriesList.map(series => {
                    const latest = series.latestAttempt;
                    const score = series.latestScore;
                    const scoreColor = score >= 80 ? '#10b981' : (score >= 60 ? '#f59e0b' : '#ef4444');
                    const wpm = series.latestMetrics?.avgPaceWpm ?? null;
                    const wpmLabel = (typeof wpm === 'number' && wpm > 0) ? `${wpm} WPM` : '—';
                    const fillers = series.latestMetrics?.fillerWordsCount || 0;
                    const formattedDate = new Date(series.latestDate).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

                    if (!series.isMultiAttempt) {
                      // Single-attempt session: preserves existing clean single-interview layout
                      return `
                        <tr style="border-bottom: 1px solid rgba(255,255,255,0.05); transition: background 0.15s;" onmouseover="this.style.background='rgba(255,255,255,0.02)'" onmouseout="this.style.background='transparent'">
                          <td style="padding: 0.85rem 0.6rem;">
                            <strong style="color: var(--text-main); display: block; font-size: 0.92rem;">${escapeHtml(series.title)}</strong>
                            <span style="font-size: 0.72rem; color: var(--text-muted);">${escapeHtml(formattedDate)}${series.duration ? ' • ' + escapeHtml(series.duration) + ' Mins' : ''}</span>
                          </td>
                          <td style="padding: 0.85rem 0.6rem;">
                            <span class="badge badge-cyan" style="font-size: 0.72rem;">${escapeHtml(series.category)}</span>
                          </td>
                          <td style="padding: 0.85rem 0.6rem; color: var(--text-secondary); font-size: 0.82rem;">
                            ${escapeHtml(series.level)}
                          </td>
                          <td style="padding: 0.85rem 0.6rem;">
                            <span style="font-weight: 800; font-size: 0.98rem; color: ${scoreColor};">
                              ${score}%
                            </span>
                          </td>
                          <td style="padding: 0.85rem 0.6rem; font-size: 0.78rem; color: var(--text-secondary);">
                            ${wpmLabel} • ${fillers} fillers
                          </td>
                          <td style="padding: 0.85rem 0.6rem; text-align: right;">
                            <button type="button" class="btn btn-secondary btn-sm view-report-btn" data-id="${latest.id}" style="padding: 0.35rem 0.85rem; font-size: 0.78rem; font-weight: 600;">
                              View Report
                            </button>
                          </td>
                        </tr>
                      `;
                    }

                    // Multi-attempt series: Grouped parent entry with expandable attempt selector
                    return `
                      <tr class="grouped-series-row" data-series-id="${escapeHtml(series.id)}" style="border-bottom: 1px solid rgba(255,255,255,0.05); transition: background 0.15s;" onmouseover="this.style.background='rgba(255,255,255,0.02)'" onmouseout="this.style.background='transparent'">
                        <td style="padding: 0.85rem 0.6rem;">
                          <strong style="color: var(--text-main); display: block; font-size: 0.92rem;">${escapeHtml(series.title)}</strong>
                          <div style="display: flex; align-items: center; gap: 0.45rem; margin-top: 0.2rem; flex-wrap: wrap;">
                            <span style="font-size: 0.72rem; color: var(--text-muted);">${escapeHtml(formattedDate)}${series.duration ? ' • ' + escapeHtml(series.duration) + ' Mins' : ''}</span>
                            <span class="badge" style="background: rgba(99, 102, 241, 0.16); color: #818cf8; border: 1px solid rgba(99, 102, 241, 0.35); font-weight: 700; font-size: 0.68rem; padding: 0.12rem 0.5rem;">${series.totalAttempts} Attempts</span>
                          </div>
                        </td>
                        <td style="padding: 0.85rem 0.6rem;">
                          <span class="badge badge-cyan" style="font-size: 0.72rem;">${escapeHtml(series.category)}</span>
                        </td>
                        <td style="padding: 0.85rem 0.6rem; color: var(--text-secondary); font-size: 0.82rem;">
                          ${escapeHtml(series.level)}
                        </td>
                        <td style="padding: 0.85rem 0.6rem;">
                          <span style="font-weight: 800; font-size: 0.98rem; color: ${scoreColor};">
                            ${score}%
                          </span>
                          <span style="font-size: 0.68rem; color: var(--text-muted); display: block;">Latest Attempt</span>
                        </td>
                        <td style="padding: 0.85rem 0.6rem; font-size: 0.78rem; color: var(--text-secondary);">
                          ${wpm} WPM • ${fillers} fillers
                        </td>
                        <td style="padding: 0.85rem 0.6rem; text-align: right;">
                          <div style="display: flex; align-items: center; justify-content: flex-end; gap: 0.45rem;">
                            <button type="button" class="btn btn-secondary btn-sm toggle-attempts-btn" data-series-id="${series.id}" aria-expanded="false" aria-controls="attempts-drawer-${series.id}" title="Toggle attempt history" style="padding: 0.35rem 0.65rem; font-size: 0.78rem; font-weight: 600; display: inline-flex; align-items: center; gap: 0.35rem;">
                              <span>View Attempts</span>
                              <svg class="chevron-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="transition: transform 0.2s;"><polyline points="6 9 12 15 18 9"></polyline></svg>
                            </button>
                            <button type="button" class="btn btn-primary btn-sm view-report-btn" data-id="${latest.id}" style="padding: 0.35rem 0.85rem; font-size: 0.78rem; font-weight: 600;" title="View Latest Report">
                              View Report
                            </button>
                          </div>
                        </td>
                      </tr>

                      <!-- Expandable Attempt Selector Sub-Row -->
                      <tr id="attempts-drawer-${series.id}" class="attempts-drawer-row" style="display: none; background: rgba(0, 0, 0, 0.22); border-bottom: 1px solid rgba(255, 255, 255, 0.08);">
                        <td colspan="6" style="padding: 1rem 1.25rem 1.25rem;">
                          <div style="background: rgba(255, 255, 255, 0.02); border: 1px solid var(--border-subtle); border-radius: var(--radius-md); padding: 1rem 1.25rem;">
                            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem; padding-bottom: 0.5rem; border-bottom: 1px solid rgba(255, 255, 255, 0.05); flex-wrap: wrap; gap: 0.5rem;">
                              <div style="font-size: 0.82rem; font-weight: 700; color: var(--text-main); display: flex; align-items: center; gap: 0.5rem;">
                                <span>Series Attempt History</span>
                                <span class="badge" style="background: rgba(255, 255, 255, 0.06); color: var(--text-muted); font-size: 0.68rem;">${series.totalAttempts} Total Attempts (Chronological)</span>
                              </div>
                              <span style="font-size: 0.72rem; color: var(--text-muted);">Select any historical attempt to review its original report</span>
                            </div>

                            <div style="display: flex; flex-direction: column; gap: 0.5rem;">
                              ${series.attempts.map((att) => {
                                const isLatest = att.isLatest;
                                const attScore = getSessionScore(att);
                                const attScoreColor = attScore >= 80 ? '#10b981' : (attScore >= 60 ? '#f59e0b' : '#ef4444');
                                const attDateStr = new Date(att.date || att.created_at || att.report?.date || 0).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
                                const attWpm = att.metrics?.avgPaceWpm ?? att.report?.metrics?.avgPaceWpm ?? null;
                                const attWpmLabel = (typeof attWpm === 'number' && attWpm > 0) ? `${attWpm} WPM` : '—';
                                const attFillers = att.metrics?.fillerWordsCount ?? att.report?.metrics?.fillerWordsCount ?? 0;

                                return `
                                  <div class="attempt-item-card" style="display: flex; justify-content: space-between; align-items: center; padding: 0.65rem 0.9rem; background: ${isLatest ? 'rgba(99, 102, 241, 0.08)' : 'rgba(255, 255, 255, 0.015)'}; border: 1px solid ${isLatest ? 'rgba(99, 102, 241, 0.3)' : 'rgba(255, 255, 255, 0.04)'}; border-radius: var(--radius-sm); transition: background 0.15s; flex-wrap: wrap; gap: 0.5rem;">
                                    <div style="display: flex; align-items: center; gap: 0.65rem;">
                                      <span style="font-weight: 700; font-size: 0.85rem; color: var(--text-main);">${att.displayLabel}</span>
                                      ${isLatest ? `<span class="badge badge-emerald" style="font-size: 0.65rem; padding: 0.12rem 0.45rem;">Latest</span>` : ''}
                                      <span style="font-size: 0.75rem; color: var(--text-muted);">• ${attDateStr}</span>
                                    </div>

                                    <div style="display: flex; align-items: center; gap: 1.25rem;">
                                      <div style="font-size: 0.78rem; color: var(--text-secondary);">
                                        ${attWpmLabel} • ${attFillers} fillers
                                      </div>
                                      <div style="font-weight: 800; font-size: 0.92rem; color: ${attScoreColor}; min-width: 45px; text-align: right;">
                                        ${attScore}%
                                      </div>
                                      <button type="button" class="btn btn-secondary btn-sm view-report-btn" data-id="${att.id}" style="padding: 0.28rem 0.75rem; font-size: 0.75rem; font-weight: 600;" title="View Report for ${att.displayLabel}">
                                        View Report
                                      </button>
                                    </div>
                                  </div>
                                `;
                              }).join('')}
                            </div>
                          </div>
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          </div>
        `}

      </div>
    `;
  }

  /**
   * 4. Practice & Learn: Question banks and mastery tracks
   */
  function renderPracticeLearn() {
    const modules = [
      {
        icon: '⭐',
        title: 'STAR Behavioral Framework',
        desc: 'Master structured experiential storytelling: Situation, Task, Action, and Measurable Result.',
        questionsCount: '25 Core Prompts',
        color: '#0ea5e9',
        suggestedRole: 'HR Interview',
        checklist: [
          'Open with 1–2 sentences framing the Situation and concrete constraint.',
          'Define your individual ownership (Task), avoiding vague "we" phrasing.',
          'Detail 2–3 technical or team Actions and finish with a quantified Result (%, ms, hours saved).'
        ],
        samplePrompt: 'Tell me about a time you resolved a high-pressure conflict or production bottleneck with limited time.'
      },
      {
        icon: '💻',
        title: 'Technical Problem Articulation',
        desc: 'Communicate trade-offs, time complexity O(N), and modular architectural decisions under pressure.',
        questionsCount: '40 Technical Scenarios',
        color: '#8b5cf6',
        suggestedRole: 'Software Developer',
        checklist: [
          'State assumptions, edge cases, and input constraints before jumping into details.',
          'Explain why your chosen data structure or algorithm outperforms alternatives.',
          'Highlight memory, concurrency, and maintainability trade-offs explicitly.'
        ],
        samplePrompt: 'Compare your chosen approach vs brute force in time/space complexity and identify two edge cases.'
      },
      {
        icon: '🏗️',
        title: 'System Design & Scalability',
        desc: 'Practice designing decoupled microservices, database caching, load balancing, and failover.',
        questionsCount: '18 Architecture Cases',
        color: '#10b981',
        suggestedRole: 'Full Stack Developer',
        checklist: [
          'Clarify throughput (QPS), read/write ratio, and latency targets upfront.',
          'Trace request lifecycle from client through caching, indexing, and persistence.',
          'Identify single points of failure and explain replication or backpressure recovery.'
        ],
        samplePrompt: 'Walk through how you would prevent cache stampedes and scale reads by 50x.'
      },
      {
        icon: '🎙️',
        title: 'Verbal Delivery & Cadence',
        desc: 'Eliminate filler words ("um", "like", "actually") and maintain conversational tempo (125-150 WPM).',
        questionsCount: 'Telemetry Drills',
        color: '#f59e0b',
        suggestedRole: 'General Fresher Interview',
        checklist: [
          'Pause silently for 1–2 seconds before answering instead of filling silence with "um" or "basically".',
          'Use clear signposting ("First… Second… Finally…") so answers stay concise.',
          'Keep pace steady near 125–150 WPM without rushing endings.'
        ],
        samplePrompt: 'Deliver a 60-second structured explanation of your strongest project with zero filler words.'
      },
      {
        icon: '👁️',
        title: 'Webcam Proctor & Body Language',
        desc: 'Improve camera eye contact, posture stability, and confident expression for high-stakes loops.',
        questionsCount: 'Vision Telemetry Guide',
        color: '#ec4899',
        suggestedRole: 'General Fresher Interview',
        checklist: [
          'Position webcam at eye level with balanced front lighting so your face remains clearly visible.',
          'Maintain steady posture centered in frame throughout multi-minute responses.',
          'Keep gaze anchored near the camera lens when delivering key takeaways.'
        ],
        samplePrompt: 'Practice looking at the lens while summarizing a 3-point technical architecture answer.'
      },
      {
        icon: '💼',
        title: 'Executive & Cultural Fit (HR)',
        desc: 'Articulate salary expectations, career milestones, conflict resolution, and leadership mindset.',
        questionsCount: '20 HR Questions',
        color: '#6366f1',
        suggestedRole: 'HR Interview',
        checklist: [
          'Align your 4-pillar self-introduction: identity, core stack, projects, and target contribution.',
          'Connect personal growth goals honestly to the team\'s engineering culture.',
          'Support leadership and teamwork claims with specific situations.'
        ],
        samplePrompt: 'Introduce yourself in 90 seconds connecting your technical projects to the role you are targeting.'
      }
    ];

    const activeMod = (activePracticeModuleIdx !== null && modules[activePracticeModuleIdx])
      ? modules[activePracticeModuleIdx]
      : null;

    return `
      <div class="fade-in" style="padding: 1.75rem 2.25rem;">
        
        <div style="margin-bottom: 1.75rem;">
          <h2 style="font-size: 1.45rem; font-weight: 800; color: var(--text-main); margin: 0; letter-spacing: -0.02em;">
            Preparation Modules &amp; Question Banks
          </h2>
          <p style="font-size: 0.86rem; color: var(--text-muted); margin: 0.2rem 0 0;">
            Explore curated rubrics, behavioral STAR exercises, and high-frequency technical interview tracks.
          </p>
        </div>

        ${activeMod ? `
          <div class="glass-card" id="practice-active-drill-panel" style="padding: 1.5rem 1.75rem; margin-bottom: 1.5rem; border-left: 4px solid ${activeMod.color}; border-radius: var(--radius-md);">
            <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; flex-wrap: wrap; margin-bottom: 0.85rem;">
              <div>
                <span class="badge badge-cyan" style="font-size: 0.7rem; margin-bottom: 0.35rem; display: inline-block;">Focused Practice Guide</span>
                <h3 style="font-size: 1.2rem; font-weight: 800; color: var(--text-main); margin: 0;">
                  ${activeMod.icon} ${activeMod.title}
                </h3>
              </div>
              <button type="button" class="btn btn-secondary btn-sm" id="practice-close-drill-btn">Close Guide</button>
            </div>
            <p style="font-size: 0.88rem; color: var(--text-secondary); margin: 0 0 0.85rem; line-height: 1.5;">${activeMod.desc}</p>
            <div style="margin-bottom: 1rem;">
              <strong style="font-size: 0.78rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--text-muted); display: block; margin-bottom: 0.45rem;">Action Checklist</strong>
              <ul style="margin: 0; padding-left: 1.2rem; font-size: 0.86rem; color: var(--text-main); line-height: 1.6;">
                ${activeMod.checklist.map(step => `<li>${step}</li>`).join('')}
              </ul>
            </div>
            <div style="padding: 0.8rem 1rem; border-radius: var(--radius-sm); background: var(--bg-glass); border: 1px solid var(--border-subtle); font-size: 0.84rem; color: var(--text-secondary); margin-bottom: 1rem;">
              <strong style="color: var(--text-main);">Drill Prompt:</strong> ${activeMod.samplePrompt}
            </div>
            <button type="button" class="btn btn-primary btn-sm" id="practice-launch-mock-btn" data-role="${activeMod.suggestedRole}" style="border-radius: 9999px; padding: 0.55rem 1.2rem;">
              Practice in Live Interview (${activeMod.suggestedRole}) →
            </button>
          </div>
        ` : ''}

        <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 1.25rem;">
          ${modules.map((m, idx) => `
            <div class="glass-card" style="padding: 1.35rem 1.5rem; border-top: 3.5px solid ${m.color}; border-radius: var(--radius-md); display: flex; flex-direction: column; justify-content: space-between; ${activePracticeModuleIdx === idx ? `box-shadow: 0 0 0 2px ${m.color}55;` : ''}">
              <div>
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.65rem;">
                  <span style="font-size: 1.65rem;">${m.icon}</span>
                  <span class="badge" style="background: rgba(255,255,255,0.06); font-size: 0.72rem; color: var(--text-muted);">${m.questionsCount}</span>
                </div>
                <h3 style="font-size: 1.05rem; font-weight: 700; color: var(--text-main); margin-bottom: 0.35rem;">
                  ${m.title}
                </h3>
                <p style="font-size: 0.82rem; color: var(--text-secondary); line-height: 1.45; margin: 0 0 1rem;">
                  ${m.desc}
                </p>
              </div>

              <button type="button" class="btn btn-secondary btn-sm practice-module-btn" data-idx="${idx}" style="width: 100%; font-size: 0.82rem; font-weight: 600; padding: 0.45rem;">
                ${activePracticeModuleIdx === idx ? 'Guide Open Above ✓' : 'Explore Practice Module →'}
              </button>
            </div>
          `).join('')}
        </div>

      </div>
    `;
  }

  /**
   * 5. My Progress: Analytics and rubric mastery
   */
  function renderMyProgress() {
    const interviews = interviewStore.getUserInterviews(user.id);

    const categoryStats = {};
    ['Python', 'SQL', 'Aptitude', 'HR', 'Behavioral'].forEach(cat => {
      const list = interviews.filter(i => i.category === cat);
      if (list.length > 0) {
        const avg = Math.round(list.reduce((acc, curr) => acc + curr.overallScore, 0) / list.length);
        categoryStats[cat] = { count: list.length, avgScore: avg };
      } else {
        categoryStats[cat] = { count: 0, avgScore: null };
      }
    });

    const overallAvg = interviews.length > 0
      ? Math.round(interviews.reduce((acc, c) => acc + c.overallScore, 0) / interviews.length)
      : 0;

    return `
      <div class="fade-in" style="padding: 1.75rem 2.25rem;">
        
        <div style="margin-bottom: 1.75rem;">
          <h2 style="font-size: 1.45rem; font-weight: 800; color: var(--text-main); margin: 0; letter-spacing: -0.02em;">
            Longitudinal Performance Mastery
          </h2>
          <p style="font-size: 0.86rem; color: var(--text-muted); margin: 0.2rem 0 0;">
            Telemetry tracking and domain mastery calibrated against human benchmarks.
          </p>
        </div>

        <!-- 3 KPI Cards -->
        <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 1.25rem; margin-bottom: 1.75rem;">
          
          <div class="glass-card" style="padding: 1.25rem 1.5rem; border-radius: var(--radius-md);">
            <div style="font-size: 0.74rem; color: var(--text-muted); text-transform: uppercase; font-weight: 600;">Overall Average Score</div>
            <div style="font-size: 2.1rem; font-weight: 800; color: #38bdf8; margin: 0.25rem 0;">
              ${overallAvg > 0 ? overallAvg + '%' : 'N/A'}
            </div>
            <div style="font-size: 0.74rem; color: var(--text-muted);">Calibrated against hiring panel benchmarks</div>
          </div>

          <div class="glass-card" style="padding: 1.25rem 1.5rem; border-radius: var(--radius-md);">
            <div style="font-size: 0.74rem; color: var(--text-muted); text-transform: uppercase; font-weight: 600;">Sessions Completed</div>
            <div style="font-size: 2.1rem; font-weight: 800; color: var(--text-main); margin: 0.25rem 0;">
              ${interviews.length}
            </div>
            <div style="font-size: 0.74rem; color: #10b981;">Telemetry and transcripts retained</div>
          </div>

          <div class="glass-card" style="padding: 1.25rem 1.5rem; border-radius: var(--radius-md);">
            <div style="font-size: 0.74rem; color: var(--text-muted); text-transform: uppercase; font-weight: 600;">Target Track</div>
            <div style="font-size: 1.25rem; font-weight: 800; color: #a78bfa; margin: 0.5rem 0 0.25rem;">
              ${user.targetRole || 'Not set'}
            </div>
            <div style="font-size: 0.74rem; color: var(--text-muted);">Level: ${user.level || 'Not set'}</div>
          </div>

        </div>

        <!-- Domain Mastery Bars -->
        <div class="glass-card" style="padding: 1.5rem 1.75rem; border-radius: var(--radius-md);">
          <h3 style="font-size: 1.1rem; font-weight: 700; color: var(--text-main); margin-bottom: 1.25rem;">
            Domain Mastery &amp; Category Competency
          </h3>

          <div style="display: flex; flex-direction: column; gap: 1rem;">
            ${['Python', 'SQL', 'Aptitude', 'HR', 'Behavioral'].map(cat => {
              const stat = categoryStats[cat];
              const score = stat.avgScore || 0;
              return `
                <div>
                  <div style="display: flex; justify-content: space-between; align-items: center; font-size: 0.86rem; margin-bottom: 0.35rem;">
                    <div style="display: flex; align-items: center; gap: 0.55rem;">
                      <strong style="color: var(--text-main);">${cat}</strong>
                      <span style="font-size: 0.74rem; color: var(--text-muted);">(${stat.count} sessions)</span>
                    </div>
                    <span style="font-weight: 700; color: ${score >= 80 ? '#10b981' : (score > 0 ? '#38bdf8' : 'var(--text-muted)')};">
                      ${score > 0 ? score + '%' : 'Not Attempted'}
                    </span>
                  </div>
                  <div style="width: 100%; height: 7px; background: rgba(255,255,255,0.06); border-radius: 999px; overflow: hidden;">
                    <div style="width: ${score}%; height: 100%; background: linear-gradient(90deg, #0284c7, #6366f1); border-radius: 999px; transition: width 0.4s ease;"></div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>

      </div>
    `;
  }

  function navigateToTab(tab) {
    if (!tab || tab === currentActiveTab) return;
    currentActiveTab = tab;
    if (onTabChange) onTabChange(tab);
    render();
  }

  function syncSidebarDomState() {
    const sidebarEl = container.querySelector('#app-sidebar') || container.querySelector('.app-sidebar');
    const collapseBtn = container.querySelector('#sidebar-collapse-btn');
    setElementCollapsedClass(sidebarEl, isSidebarCollapsed);
    if (collapseBtn) {
      const nextLabel = isSidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar';
      collapseBtn.setAttribute('aria-expanded', isSidebarCollapsed ? 'false' : 'true');
      collapseBtn.setAttribute('aria-label', nextLabel);
      collapseBtn.setAttribute('title', nextLabel);
    }
  }

  function toggleSidebarCollapsed() {
    isSidebarCollapsed = !isSidebarCollapsed;
    writeSidebarCollapsedPref(isSidebarCollapsed);
    syncSidebarDomState();
  }

  function bindSidebarEvents() {
    // Collapse / Expand toggle (updates in-place without resetting active view state)
    const collapseBtn = container.querySelector('#sidebar-collapse-btn');
    if (collapseBtn) {
      collapseBtn.addEventListener('click', () => {
        toggleSidebarCollapsed();
      });
    }

    // Navigation item click
    container.querySelectorAll('.app-sidebar-nav-item').forEach(btn => {
      btn.addEventListener('click', () => {
        navigateToTab(btn.dataset.tab);
      });
    });

    // Brand click returns to Dashboard (blank page)
    const brandBtn = container.querySelector('#sidebar-brand-btn');
    if (brandBtn) {
      brandBtn.addEventListener('click', (e) => {
        e.preventDefault();
        currentActiveTab = 'dashboard';
        if (onTabChange) onTabChange('dashboard');
        render();
      });
    }
  }

  function bindTopHeaderEvents() {
    // Top Right: Theme Toggle
    const themeBtn = container.querySelector('#app-top-theme-toggle');
    if (themeBtn) {
      themeBtn.addEventListener('click', () => {
        if (onToggleTheme) onToggleTheme();
      });
    }

    // Top Right: User Profile Dropdown Menu
    const menuToggle = container.querySelector('#app-top-user-menu-toggle');
    const dropdownMenu = container.querySelector('#app-top-user-dropdown-menu');
    const editProfileBtn = container.querySelector('#app-top-btn-edit-profile');
    const logoutBtn = container.querySelector('#app-top-btn-dropdown-logout');

    if (menuToggle && dropdownMenu) {
      menuToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        const isVisible = dropdownMenu.style.display === 'flex';
        dropdownMenu.style.display = isVisible ? 'none' : 'flex';
        menuToggle.setAttribute('aria-expanded', !isVisible);
      });

      if (activeDocumentMenuClickHandler && typeof document.removeEventListener === 'function') {
        document.removeEventListener('click', activeDocumentMenuClickHandler);
        activeDocumentMenuClickHandler = null;
      }
      activeDocumentMenuClickHandler = (e) => {
        if (!menuToggle.contains(e.target) && !dropdownMenu.contains(e.target)) {
          dropdownMenu.style.display = 'none';
          menuToggle.setAttribute('aria-expanded', 'false');
        }
      };
      document.addEventListener('click', activeDocumentMenuClickHandler);
    }

    if (editProfileBtn) {
      editProfileBtn.addEventListener('click', () => {
        if (dropdownMenu) dropdownMenu.style.display = 'none';
        if (onEditProfile) onEditProfile();
      });
    }

    if (logoutBtn) {
      logoutBtn.addEventListener('click', () => {
        if (dropdownMenu) dropdownMenu.style.display = 'none';
        if (onSignOut) onSignOut();
      });
    }
  }

  function bindMainViewEvents() {
    // Student Performance Analytics Dashboard subview
    if (currentActiveTab === 'dashboard') {
      const dashRoot = container.querySelector('#subview-dashboard-analytics');
      if (dashRoot) {
        renderStudentDashboard(dashRoot, {
          currentUser: user,
          onNavigateTab: (nextTab) => {
            currentActiveTab = nextTab;
            if (onTabChange) onTabChange(nextTab);
            render();
          },
          onStartInterviewWithConfig: (cfg) => {
            setupOverrideConfig = cfg;
            currentActiveTab = 'start_interview';
            if (onTabChange) onTabChange('start_interview');
            render();
          },
          onOpenPracticeModule: (modIdx) => {
            activePracticeModuleIdx = Number.isFinite(Number(modIdx)) ? Number(modIdx) : 0;
            currentActiveTab = 'practice_learn';
            if (onTabChange) onTabChange('practice_learn');
            render();
          },
          onViewReport: (inv) => {
            if (onViewReport) onViewReport(inv);
          },
          onEditProfile: () => {
            if (onEditProfile) onEditProfile();
          }
        });
      }
    }

    // Practice & Learn module drills
    container.querySelectorAll('.practice-module-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        activePracticeModuleIdx = Number(btn.dataset.idx ?? 0);
        render();
      });
    });

    const closeDrillBtn = container.querySelector('#practice-close-drill-btn');
    if (closeDrillBtn) {
      closeDrillBtn.addEventListener('click', () => {
        activePracticeModuleIdx = null;
        render();
      });
    }

    const launchPracticeMockBtn = container.querySelector('#practice-launch-mock-btn');
    if (launchPracticeMockBtn) {
      launchPracticeMockBtn.addEventListener('click', () => {
        const targetRole = launchPracticeMockBtn.dataset.role;
        setupOverrideConfig = targetRole ? { role: targetRole } : null;
        currentActiveTab = 'start_interview';
        if (onTabChange) onTabChange('start_interview');
        render();
      });
    }

    // History start buttons (header "New Interview" and empty-state "Start Your First Interview")
    container.querySelectorAll('#history-start-btn, #empty-history-start-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        navigateToTab('start_interview');
      });
    });

    // View report buttons (supports both main row and expanded attempt drawer buttons)
    container.querySelectorAll('.view-report-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.id;
        const interviews = interviewStore.getUserInterviews(user.id);
        const inv = interviews.find(i => String(i.id) === String(id));
        if (inv && onViewReport) {
          onViewReport(inv);
        }
      });
    });

    // Expandable attempt history drawer toggles
    container.querySelectorAll('.toggle-attempts-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const seriesId = btn.dataset.seriesId;
        const drawer = container.querySelector(`#attempts-drawer-${seriesId}`);
        const chevron = btn.querySelector('.chevron-icon');
        const span = btn.querySelector('span');
        if (drawer) {
          const isExpanded = drawer.style.display !== 'none';
          drawer.style.display = isExpanded ? 'none' : 'table-row';
          btn.setAttribute('aria-expanded', !isExpanded);
          if (span) {
            span.textContent = isExpanded ? 'View Attempts' : 'Hide Attempts';
          }
          if (chevron) {
            chevron.style.transform = isExpanded ? 'rotate(0deg)' : 'rotate(180deg)';
          }
        }
      });
    });

    // My Progress subview
    if (currentActiveTab === 'my_progress') {
      const progressRoot = container.querySelector('#subview-my-progress');
      if (progressRoot) {
        mountMyProgress(progressRoot, user, {
          onNavigate: (tab) => {
            if (!tab) return;
            currentActiveTab = tab;
            if (onTabChange) onTabChange(tab);
            render();
          },
        });
      }
    }

    // My Preparation subview
    if (currentActiveTab === 'my_preparation') {
      const prepRoot = container.querySelector('#subview-my-preparation');
      if (prepRoot) {
        const searchSeed = prepTargetConfig?.search || prepTargetConfig?.topic || '';
        prepTargetConfig = null;
        renderMyPreparation(prepRoot, {
          currentUser: user,
          initialSearch: searchSeed,
          onOpenPracticeModule: (modIdx) => {
            activePracticeModuleIdx = Number.isFinite(Number(modIdx)) ? Number(modIdx) : 0;
            currentActiveTab = 'practice_learn';
            if (onTabChange) onTabChange('practice_learn');
            render();
          },
          onStartInterviewWithConfig: (cfg) => {
            setupOverrideConfig = cfg;
            currentActiveTab = 'start_interview';
            if (onTabChange) onTabChange('start_interview');
            render();
          },
          onEditProfile: () => {
            if (onEditProfile) onEditProfile();
          }
        });
      }
    }

    // Start interview subview
    if (currentActiveTab === 'start_interview') {
      markOnboardingStep('setupVisited', user.id);
      const subview = container.querySelector('#subview-interview-setup');
      if (subview) {
        renderInterviewSetup(
          subview,
          user,
          (setupConfig) => {
            if (onStartActiveInterview) {
              onStartActiveInterview(setupConfig);
            }
          },
          setupOverrideConfig
        );
      }
    }
  }

  render();

  return {
    cleanup: () => {
      if (activeDocumentMenuClickHandler && typeof document.removeEventListener === 'function') {
        document.removeEventListener('click', activeDocumentMenuClickHandler);
        activeDocumentMenuClickHandler = null;
      }
    }
  };
}
