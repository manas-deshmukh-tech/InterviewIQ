import { fetchDashboardAnalytics } from './dashboardData.js';
import { interviewStore, authState, API_BASE } from './auth.js';
import { fetchPreparationSummary } from './preparation.js';

const STORAGE_ONBOARDING_PREFIX = 'iq_onboarding_state_v1_';

export function readOnboardingPrefs(userId, storage = globalThis?.localStorage) {
  const defaults = { dismissed: false, setupVisited: false, reportViewed: false };
  if (!userId || !storage || typeof storage.getItem !== 'function') return defaults;
  try {
    const raw = storage.getItem(`${STORAGE_ONBOARDING_PREFIX}${userId}`);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return defaults;
    return {
      dismissed: Boolean(parsed.dismissed),
      setupVisited: Boolean(parsed.setupVisited),
      reportViewed: Boolean(parsed.reportViewed)
    };
  } catch {
    return defaults;
  }
}

export function markOnboardingStep(stepKey, userId, storage = globalThis?.localStorage) {
  if (!userId || !storage || typeof storage.setItem !== 'function') return null;
  if (!['dismissed', 'setupVisited', 'reportViewed'].includes(stepKey)) return null;
  const current = readOnboardingPrefs(userId, storage);
  const next = { ...current, [stepKey]: true };
  try {
    storage.setItem(`${STORAGE_ONBOARDING_PREFIX}${userId}`, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}

export function computeStudentOnboardingChecklist({
  user = {},
  completedCount = 0,
  storage = globalThis?.localStorage
} = {}) {
  const userId = user?.id || null;
  const prefs = readOnboardingPrefs(userId, storage);
  const hasTrack = Boolean(String(user?.targetRole ?? user?.target_role ?? '').trim());
  const hasLevel = Boolean(String(user?.level ?? '').trim());
  const profileDone = hasTrack && hasLevel;
  const interviewDone = Number(completedCount) >= 1;
  const setupDone = Boolean(prefs.setupVisited || interviewDone);
  const feedbackDone = Boolean(prefs.reportViewed);

  const steps = [
    {
      id: 'profile',
      title: 'Complete Profile',
      description: 'Set your Target Engineering Track and Experience Level.',
      done: profileDone,
      ctaLabel: profileDone ? 'Completed' : 'Edit Profile',
      btnId: 'dash-onb-profile-btn'
    },
    {
      id: 'setup',
      title: 'Configure Interview Setup',
      description: 'Pick a role, round duration, or optional resume anchor.',
      done: setupDone,
      ctaLabel: setupDone ? 'Done' : 'Open Setup',
      btnId: 'dash-onb-setup-btn'
    },
    {
      id: 'interview',
      title: 'Take First Mock Interview',
      description: 'Answer evaluated questions with real-time voice or text.',
      done: interviewDone,
      ctaLabel: interviewDone ? 'Completed' : 'Start Interview',
      btnId: 'dash-onb-interview-btn'
    },
    {
      id: 'feedback',
      title: 'Review Feedback Report',
      description: 'Inspect rubric pillars, topic gaps, and targeted next steps.',
      done: feedbackDone,
      ctaLabel: feedbackDone ? 'Reviewed' : (interviewDone ? 'View Report' : 'Complete a round first'),
      btnId: 'dash-onb-feedback-btn',
      disabled: !interviewDone && !feedbackDone
    }
  ];

  const doneCount = steps.filter((s) => s.done).length;
  const allCompleted = doneCount === steps.length;
  const showChecklist = !prefs.dismissed && !allCompleted;

  return {
    steps,
    completedCount: doneCount,
    totalCount: steps.length,
    progressPct: Math.round((doneCount / steps.length) * 100),
    isDismissed: prefs.dismissed,
    allCompleted,
    showChecklist
  };
}

export function renderOnboardingChecklistMarkup(checklist) {
  if (!checklist || !checklist.showChecklist) return '';
  return `
    <section class="glass-card dash-panel dash-onboarding-card" id="dash-onboarding-card" aria-label="Getting Started Onboarding Checklist">
      <div class="dash-onboarding-header">
        <div>
          <div style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; margin-bottom: 0.25rem;">
            <span class="badge badge-cyan">Getting Started</span>
            <span class="badge badge-emerald" style="font-family: var(--font-mono);">${checklist.completedCount} / ${checklist.totalCount} Steps Complete</span>
          </div>
          <h3 class="dash-panel-title">Your InterviewIQ Quick-Start Workflow</h3>
          <p class="dash-panel-sub">Follow these verified steps from profile setup to personalized feedback.</p>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" id="dash-onboarding-dismiss-btn" aria-label="Dismiss onboarding checklist">
          Dismiss Checklist
        </button>
      </div>
      <div class="dash-onboarding-progress" aria-hidden="true">
        <div class="dash-onboarding-progress-fill" style="width: ${checklist.progressPct}%;"></div>
      </div>
      <div class="dash-onboarding-steps">
        ${checklist.steps.map((step, idx) => `
          <div class="dash-onboarding-step ${step.done ? 'is-done' : ''}" data-step-id="${escapeHtml(step.id)}">
            <div class="dash-onboarding-step-head">
              <span class="dash-onboarding-step-badge">${step.done ? '✓' : idx + 1}</span>
              <strong class="dash-onboarding-step-title">${escapeHtml(step.title)}</strong>
            </div>
            <p class="dash-onboarding-step-desc">${escapeHtml(step.description)}</p>
            ${!step.done ? `
              <button type="button" class="btn btn-secondary btn-sm dash-onb-action-btn" id="${escapeHtml(step.btnId)}" ${step.disabled ? 'disabled' : ''}>
                ${escapeHtml(step.ctaLabel)}
              </button>
            ` : `<span class="dash-onboarding-done-tag">✓ Completed</span>`}
          </div>
        `).join('')}
      </div>
    </section>
  `;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getScoreTone(score) {
  if (score === null || score === undefined || Number.isNaN(Number(score))) {
    return { color: 'var(--text-muted)', bg: 'rgba(148, 163, 184, 0.12)', border: 'rgba(148, 163, 184, 0.25)', cls: 'neutral' };
  }
  const n = Number(score);
  if (n >= 80) return { color: '#10b981', bg: 'rgba(16, 185, 129, 0.14)', border: 'rgba(16, 185, 129, 0.35)', cls: 'good' };
  if (n >= 60) return { color: '#0284c7', bg: 'rgba(2, 132, 199, 0.14)', border: 'rgba(2, 132, 199, 0.35)', cls: 'mid' };
  if (n >= 45) return { color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.14)', border: 'rgba(245, 158, 11, 0.35)', cls: 'warn' };
  return { color: '#ef4444', bg: 'rgba(239, 68, 68, 0.14)', border: 'rgba(239, 68, 68, 0.35)', cls: 'low' };
}

function formatDateShort(iso) {
  if (!iso) return 'Date unavailable';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Date unavailable';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatDateCompact(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function formatDateTime(iso) {
  if (!iso) return 'Date unavailable';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Date unavailable';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function renderTrendChartMarkup(trend = []) {
  if (!Array.isArray(trend) || trend.length === 0) {
    return `
      <div class="dash-empty-box">
        <p style="margin: 0; color: var(--text-muted); font-size: 0.88rem;">
          No scored interviews are available in this timeframe yet.
        </p>
      </div>
    `;
  }

  if (trend.length === 1) {
    const pt = trend[0];
    const tone = getScoreTone(pt.score);
    return `
      <div class="dash-single-trend-box">
        <div class="dash-single-trend-badge" style="color: ${tone.color}; border-color: ${tone.border}; background: ${tone.bg};">
          ${pt.score}%
        </div>
        <div class="dash-single-trend-info">
          <div style="font-weight: 700; font-size: 0.96rem; color: var(--text-main);">
            Baseline Established: ${escapeHtml(pt.role)} (${escapeHtml(pt.level)})
          </div>
          <p style="margin: 0.25rem 0 0; font-size: 0.84rem; color: var(--text-secondary);">
            Completed on ${escapeHtml(formatDateTime(pt.date))}. Complete at least one more interview to visualize your multi-session score trajectory.
          </p>
        </div>
      </div>
    `;
  }

  const W = 720;
  const H = 225;
  const padL = 46;
  const padR = 24;
  const padT = 18;
  const padB = 40;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const points = trend.map((pt, idx) => {
    const x = padL + (trend.length === 1 ? plotW / 2 : (idx / (trend.length - 1)) * plotW);
    const clampedScore = Math.max(0, Math.min(100, Number(pt.score) || 0));
    const y = padT + (1 - clampedScore / 100) * plotH;
    return { ...pt, x: Number(x.toFixed(1)), y: Number(y.toFixed(1)), idx };
  });

  const polylinePts = points.map(p => `${p.x},${p.y}`).join(' ');
  const areaPath = `M ${points[0].x},${padT + plotH} L ` + points.map(p => `${p.x},${p.y}`).join(' L ') + ` L ${points[points.length - 1].x},${padT + plotH} Z`;
  const gridLevels = [0, 25, 50, 75, 100];

  // Detect duplicate short dates so labels disambiguate (#1, #2)
  const dateCounts = {};
  points.forEach(p => {
    const label = formatDateCompact(p.date);
    dateCounts[label] = (dateCounts[label] || 0) + 1;
  });
  const dateSeen = {};

  return `
    <div class="dash-chart-wrapper">
      <div class="dash-chart-tooltip" id="dash-trend-tooltip" aria-live="polite">
        <span class="dash-tooltip-muted">Hover or select any point on the chart to inspect interview details.</span>
      </div>
      <div style="width: 100%; overflow-x: auto;">
        <svg viewBox="0 0 ${W} ${H}" class="dash-trend-svg" role="img" aria-label="Interview score progression line chart">
          <defs>
            <linearGradient id="dashTrendAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#0284c7" stop-opacity="0.32"></stop>
              <stop offset="100%" stop-color="#0284c7" stop-opacity="0.0"></stop>
            </linearGradient>
          </defs>

          ${gridLevels.map(val => {
            const gy = (padT + (1 - val / 100) * plotH).toFixed(1);
            return `
              <line x1="${padL}" y1="${gy}" x2="${W - padR}" y2="${gy}" class="dash-chart-gridline" />
              <text x="${padL - 8}" y="${Number(gy) + 4}" text-anchor="end" class="dash-chart-axis-text">${val}%</text>
            `;
          }).join('')}

          <path d="${areaPath}" fill="url(#dashTrendAreaGrad)" />
          <polyline fill="none" stroke="#0ea5e9" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" points="${polylinePts}" />

          ${points.map(p => {
            const tone = getScoreTone(p.score);
            const rawCompact = formatDateCompact(p.date);
            dateSeen[rawCompact] = (dateSeen[rawCompact] || 0) + 1;
            const xLabel = dateCounts[rawCompact] > 1 ? `${rawCompact} (#${dateSeen[rawCompact]})` : rawCompact;
            // Thin out X labels cleanly if > 10 points
            const showLabel = points.length <= 8 || p.idx === 0 || p.idx === points.length - 1 || p.idx % Math.ceil(points.length / 7) === 0;
            return `
              <g class="dash-trend-node" tabindex="0" role="button" data-trend-idx="${p.idx}" aria-label="Interview ${p.index}: ${p.score}% on ${escapeHtml(formatDateShort(p.date))}, ${escapeHtml(p.role)}">
                <circle cx="${p.x}" cy="${p.y}" r="14" fill="transparent" />
                <circle cx="${p.x}" cy="${p.y}" r="5.5" fill="var(--bg-surface)" stroke="${tone.color}" stroke-width="3" class="dash-node-dot" />
                <text x="${p.x}" y="${Math.max(12, p.y - 10)}" text-anchor="middle" class="dash-chart-point-score">${p.score}%</text>
                ${showLabel ? `<text x="${p.x}" y="${H - 12}" text-anchor="middle" class="dash-chart-axis-text">${escapeHtml(xLabel)}</text>` : ''}
              </g>
            `;
          }).join('')}
        </svg>
      </div>
    </div>
  `;
}

export function renderLoadingState(userName = 'Candidate') {
  return `
    <div class="dash-container fade-in" data-testid="dashboard-loading">
      <div class="glass-card dash-hero-card">
        <div class="dash-skeleton dash-skeleton-title"></div>
        <div class="dash-skeleton dash-skeleton-sub"></div>
      </div>
      <div class="dash-kpi-grid">
        ${Array.from({ length: 6 }).map(() => `
          <div class="glass-card dash-kpi-card">
            <div class="dash-skeleton dash-skeleton-sm"></div>
            <div class="dash-skeleton dash-skeleton-lg"></div>
          </div>
        `).join('')}
      </div>
      <p style="text-align: center; color: var(--text-muted); font-size: 0.85rem; margin-top: 1rem;">
        Loading performance analytics for ${escapeHtml(userName)}...
      </p>
    </div>
  `;
}

export function renderErrorState(message) {
  return `
    <div class="dash-container fade-in" data-testid="dashboard-error">
      <div class="glass-card dash-empty-hero">
        <div class="dash-empty-icon" style="background: rgba(239,68,68,0.12); border-color: rgba(239,68,68,0.35);">⚠️</div>
        <h2 style="font-size: 1.4rem; font-weight: 800; color: var(--text-main); margin: 0 0 0.5rem;">
          Unable to Load Interview Analytics
        </h2>
        <p style="font-size: 0.92rem; color: var(--text-secondary); max-width: 500px; margin: 0 auto 1.4rem; line-height: 1.55;">
          ${escapeHtml(message || 'An unexpected error occurred while retrieving your interview history.')}
        </p>
        <div style="display: flex; gap: 0.85rem; justify-content: center; flex-wrap: wrap;">
          <button type="button" class="btn btn-primary" id="dash-retry-btn" style="border-radius: 9999px;">
            Retry Analytics Load
          </button>
          <button type="button" class="btn btn-secondary" id="dash-start-interview-btn" style="border-radius: 9999px;">
            Start New Interview
          </button>
        </div>
      </div>
    </div>
  `;
}

export function renderDashboardMarkup(analytics, activeRange = 'all', preparationSummary = null) {
  const user = analytics?.user || {};
  const userName = (user.name || (user.email ? user.email.split('@')[0] : '') || 'Candidate').trim();
  const summary = analytics?.summary || {};
  const state = analytics?.state || 'empty';
  const hasFilteredEmpty = Boolean(analytics?.hasFilteredEmpty);
  const rubric = analytics?.rubricBreakdown || { available: false, dimensions: [] };
  const strengths = Array.isArray(analytics?.strengths) ? analytics.strengths : [];
  const weaknesses = Array.isArray(analytics?.weaknesses) ? analytics.weaknesses : [];
  const roles = Array.isArray(analytics?.rolePerformance) ? analytics.rolePerformance : [];
  const difficulties = Array.isArray(analytics?.difficultyPerformance) ? analytics.difficultyPerformance : [];
  const recent = Array.isArray(analytics?.recentInterviews) ? analytics.recentInterviews : [];
  const recommendations = Array.isArray(analytics?.recommendations) ? analytics.recommendations : [];
  const progress = analytics?.learningProgress || {};
  const onboarding = computeStudentOnboardingChecklist({
    user,
    completedCount: summary.totalAllTimeCompleted ?? summary.totalCompleted ?? 0
  });
  const onboardingSection = !hasFilteredEmpty ? renderOnboardingChecklistMarkup(onboarding) : '';

  // Header & Filters (Section A)
  const overviewSubtitle = state === 'empty' && !hasFilteredEmpty
    ? 'Complete your first mock interview to unlock score trends, rubric strengths, and personalized coaching.'
    : (state === 'single'
      ? 'You have completed your first evaluated interview. Keep practicing to build multi-round trends and deeper insights.'
      : 'Here is your interview performance overview. Track your progress, identify your weaknesses, and keep improving.');

  const headerSection = `
    <section class="glass-card dash-hero-card" aria-label="Welcome and Overview">
      <div class="dash-hero-top">
        <div class="dash-hero-text">
          <div class="dash-hero-badges">
            <span class="badge badge-cyan">Personal Performance Analytics</span>
            ${summary.latestInterviewDate ? `
              <span class="dash-date-pill">
                Last interview: <strong>${escapeHtml(formatDateShort(summary.latestInterviewDate))}</strong>
              </span>
            ` : ''}
            ${summary.incompleteExcludedCount > 0 ? `
              <span class="dash-date-pill" title="Incomplete or abandoned sessions are excluded from completed metrics">
                ${summary.incompleteExcludedCount} incomplete session${summary.incompleteExcludedCount > 1 ? 's' : ''} excluded
              </span>
            ` : ''}
          </div>
          <h2 class="dash-hero-title">Welcome back, ${escapeHtml(userName)}!</h2>
          <p class="dash-hero-subtitle">${escapeHtml(overviewSubtitle)}</p>
        </div>

        <div class="dash-hero-actions">
          <button type="button" class="btn btn-primary" id="dash-start-interview-btn" style="border-radius: 9999px; padding: 0.72rem 1.5rem;">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
            Start New Interview
          </button>
          <button type="button" class="btn btn-secondary" id="dash-practice-btn" style="border-radius: 9999px; padding: 0.72rem 1.35rem;">
            Practice &amp; Learn
          </button>
        </div>
      </div>

      ${summary.totalAllTimeCompleted > 0 ? `
        <div class="dash-filter-bar">
          <span class="dash-filter-label">Timeframe:</span>
          <div class="dash-filter-pills" role="group" aria-label="Date range filter">
            ${[
              { id: 'all', label: 'All Time' },
              { id: '30d', label: 'Last 30 Days' },
              { id: '90d', label: 'Last 90 Days' }
            ].map(opt => `
              <button
                type="button"
                class="dash-filter-pill ${activeRange === opt.id ? 'active' : ''}"
                data-range="${opt.id}"
                aria-pressed="${activeRange === opt.id ? 'true' : 'false'}"
              >
                ${opt.label}
              </button>
            `).join('')}
          </div>
        </div>
      ` : ''}
    </section>
  `;

  // Concise Preparation Roadmap Summary (strictly separate from interview performance scores)
  const prepMetrics = preparationSummary?.metrics;
  const prepNext = preparationSummary?.recommendedNext;
  const prepSummarySection = preparationSummary ? `
    <section class="glass-card dash-panel dash-prep-panel" id="dash-preparation-summary-card" aria-label="Preparation Roadmap Summary">
      <div class="dash-panel-header" style="margin-bottom: 0.75rem;">
        <div>
          <h3 class="dash-panel-title">Preparation Roadmap</h3>
          <p class="dash-panel-sub">
            ${preparationSummary.isTrackSet
              ? `${escapeHtml(preparationSummary.targetTrack)}${preparationSummary.isLevelSet ? ` • ${escapeHtml(preparationSummary.experienceLevel)}` : ''}`
              : 'Set your target career track to tailor roadmap topics'}
          </p>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" id="dash-open-preparation-btn">
          Open My Preparation →
        </button>
      </div>
      <div class="dash-prep-summary-row">
        <div class="dash-prep-metric">
          <span class="dash-prep-pct">${prepMetrics?.completionPct ?? 0}%</span>
          <span class="dash-prep-meta">${prepMetrics?.completedCount ?? 0} of ${prepMetrics?.totalTopics ?? 0} topics completed</span>
        </div>
        <div class="dash-prep-next">
          <span class="dash-prep-next-lbl">Recommended Next Topic</span>
          <strong class="dash-prep-next-val">
            ${prepNext ? escapeHtml(prepNext.title) : (prepMetrics?.allCompleted ? 'All active roadmap topics completed' : 'Open My Preparation to begin')}
          </strong>
        </div>
      </div>
    </section>
  ` : '';

  // Brand-new candidate empty state (Phase 6)
  if (state === 'empty' && !hasFilteredEmpty) {
    return `
      <div class="dash-container fade-in" data-testid="dashboard-empty">
        ${headerSection}
        ${onboardingSection}
        <section class="glass-card dash-empty-hero">
          <div class="dash-empty-icon">🎯</div>
          <h3 style="font-size: 1.45rem; font-weight: 800; color: var(--text-main); margin: 0 0 0.5rem;">
            Your interview journey starts here.
          </h3>
          <p style="font-size: 0.94rem; color: var(--text-secondary); max-width: 560px; margin: 0 auto 1.5rem; line-height: 1.55;">
            After you complete a mock interview, this dashboard will display genuine analytics from your evaluated responses — never estimated or placeholder scores.
          </p>

          <div class="dash-empty-tracks-grid">
            <div class="dash-empty-track-item">
              <strong>Score Trajectory</strong>
              <span>Chronological score trend across completed interviews and retakes.</span>
            </div>
            <div class="dash-empty-track-item">
              <strong>Rubric Breakdown</strong>
              <span>Correctness (40%), Depth (25%), Examples (20%), and Clarity (15%).</span>
            </div>
            <div class="dash-empty-track-item">
              <strong>Actionable Next Steps</strong>
              <span>Real strengths, recurring gaps, and direct Practice &amp; Learn links.</span>
            </div>
          </div>

          <div style="display: flex; gap: 0.85rem; justify-content: center; flex-wrap: wrap; margin-top: 1.5rem;">
            <button type="button" class="btn btn-primary" id="dash-empty-start-btn" style="border-radius: 9999px; padding: 0.78rem 1.8rem;">
              Start Interview
            </button>
            <button type="button" class="btn btn-secondary" id="dash-empty-practice-btn" style="border-radius: 9999px; padding: 0.78rem 1.5rem;">
              Practice &amp; Learn
            </button>
          </div>
        </section>
        ${prepSummarySection}
      </div>
    `;
  }

  // Filtered-empty state (Phase 3)
  if (state === 'empty' && hasFilteredEmpty) {
    const rangeText = activeRange === '30d' ? 'the last 30 days' : 'the last 90 days';
    return `
      <div class="dash-container fade-in" data-testid="dashboard-filtered-empty">
        ${headerSection}
        <section class="glass-card dash-empty-hero">
          <div class="dash-empty-icon">📅</div>
          <h3 style="font-size: 1.3rem; font-weight: 800; color: var(--text-main); margin: 0 0 0.45rem;">
            No Completed Interviews in ${escapeHtml(rangeText)}
          </h3>
          <p style="font-size: 0.9rem; color: var(--text-secondary); max-width: 480px; margin: 0 auto 1.3rem; line-height: 1.5;">
            You have ${summary.totalAllTimeCompleted} completed interview${summary.totalAllTimeCompleted > 1 ? 's' : ''} in your full history. Switch back to All Time or launch a new round today.
          </p>
          <button type="button" class="btn btn-primary" id="dash-reset-range-btn" style="border-radius: 9999px;">
            Show All Time History
          </button>
        </section>
      </div>
    `;
  }

  // Section B — Key Performance Cards (6 KPIs)
  const avgTone = getScoreTone(summary.averageScore);
  const highTone = getScoreTone(summary.highestScore);
  const latestTone = getScoreTone(summary.latestScore);

  let trendValHtml = `<span style="color: var(--text-muted); font-size: 1.15rem;">Insufficient data</span>`;
  let trendSub = 'Complete at least 2 scored interviews to compute a trend';
  if (summary.trendDelta !== null && summary.trendDelta !== undefined) {
    const sign = summary.trendDelta > 0 ? '+' : '';
    const tColor = summary.trendDirection === 'improving'
      ? '#10b981'
      : (summary.trendDirection === 'declining' ? '#ef4444' : '#0284c7');
    const arrow = summary.trendDirection === 'improving' ? '▲' : (summary.trendDirection === 'declining' ? '▼' : '●');
    trendValHtml = `<span style="color: ${tColor};">${arrow} ${sign}${summary.trendDelta}%</span>`;
    trendSub = `From first to latest interview in period`;
  }

  const kpiCardsSection = `
    <section class="dash-kpi-grid" aria-label="Key Performance Metrics">
      <div class="glass-card dash-kpi-card">
        <div class="dash-kpi-top">
          <span class="dash-kpi-label">Completed Interviews</span>
          <span class="dash-kpi-icon" aria-hidden="true">✅</span>
        </div>
        <div class="dash-kpi-value">${summary.totalCompleted}</div>
        <div class="dash-kpi-sub">Evaluated sessions counted${summary.incompleteExcludedCount > 0 ? ` (${summary.incompleteExcludedCount} incomplete excluded)` : ''}</div>
      </div>

      <div class="glass-card dash-kpi-card">
        <div class="dash-kpi-top">
          <span class="dash-kpi-label">Average Score</span>
          <span class="dash-kpi-icon" aria-hidden="true">📊</span>
        </div>
        <div class="dash-kpi-value" style="color: ${avgTone.color};">
          ${summary.averageScore !== null && summary.averageScore !== undefined ? `${summary.averageScore}%` : 'Unavailable'}
        </div>
        <div class="dash-kpi-sub">Mean content score across valid completed rounds</div>
      </div>

      <div class="glass-card dash-kpi-card">
        <div class="dash-kpi-top">
          <span class="dash-kpi-label">Highest Score</span>
          <span class="dash-kpi-icon" aria-hidden="true">🏆</span>
        </div>
        <div class="dash-kpi-value" style="color: ${highTone.color};">
          ${summary.highestScore !== null && summary.highestScore !== undefined ? `${summary.highestScore}%` : 'Unavailable'}
        </div>
        <div class="dash-kpi-sub">Personal peak content score in selected period</div>
      </div>

      <div class="glass-card dash-kpi-card">
        <div class="dash-kpi-top">
          <span class="dash-kpi-label">Latest Score</span>
          <span class="dash-kpi-icon" aria-hidden="true">🕒</span>
        </div>
        <div class="dash-kpi-value" style="color: ${latestTone.color};">
          ${summary.latestScore !== null && summary.latestScore !== undefined ? `${summary.latestScore}%` : 'Unavailable'}
        </div>
        <div class="dash-kpi-sub">${summary.latestInterviewDate ? `Recorded ${escapeHtml(formatDateShort(summary.latestInterviewDate))}` : 'Most recent completed round'}</div>
      </div>

      <div class="glass-card dash-kpi-card">
        <div class="dash-kpi-top">
          <span class="dash-kpi-label">Score Trend</span>
          <span class="dash-kpi-icon" aria-hidden="true">📈</span>
        </div>
        <div class="dash-kpi-value">${trendValHtml}</div>
        <div class="dash-kpi-sub">${escapeHtml(trendSub)}</div>
      </div>

      <div class="glass-card dash-kpi-card">
        <div class="dash-kpi-top">
          <span class="dash-kpi-label">Questions Answered</span>
          <span class="dash-kpi-icon" aria-hidden="true">💬</span>
        </div>
        <div class="dash-kpi-value">
          ${summary.questionsAnswered !== null && summary.questionsAnswered !== undefined ? summary.questionsAnswered : '<span style="font-size: 1.15rem; color: var(--text-muted);">Unavailable</span>'}
        </div>
        <div class="dash-kpi-sub">
          ${summary.questionsTotal > 0 && summary.questionsAnswered !== null
            ? `Across ${summary.questionsTotal} total interview question slots`
            : 'Attempted questions verified in saved answers'}
        </div>
      </div>
    </section>
  `;

  // Section C — Interview Performance Trend
  const trendSection = `
    <section class="glass-card dash-panel" aria-label="Interview Performance Trend">
      <div class="dash-panel-header">
        <div>
          <h3 class="dash-panel-title">Interview Performance Trend</h3>
          <p class="dash-panel-sub">Chronological content score trajectory (0–100% scale; proctoring kept separate)</p>
        </div>
        <span class="badge badge-cyan">${analytics.trend?.length || 0} Scored Session${(analytics.trend?.length || 0) === 1 ? '' : 's'}</span>
      </div>
      ${renderTrendChartMarkup(analytics.trend)}
    </section>
  `;

  // Section D — Strengths & Areas to Improve
  const strengthsWeaknessesSection = `
    <section class="dash-two-col" aria-label="Strengths and Weaknesses Analysis">
      <div class="glass-card dash-panel">
        <div class="dash-panel-header">
          <div>
            <h3 class="dash-panel-title">Strengths</h3>
            <p class="dash-panel-sub">Evidence-backed areas where you consistently score well</p>
          </div>
          <span class="badge badge-emerald">${strengths.length} Verified</span>
        </div>
        ${strengths.length === 0 ? `
          <div class="dash-empty-box">
            <p style="margin: 0; font-size: 0.86rem; color: var(--text-secondary);">
              Not enough repeated high-scoring evidence yet. Complete more evaluated questions to confirm consistent strengths.
            </p>
          </div>
        ` : `
          <div class="dash-insight-list">
            ${strengths.map(item => `
              <div class="dash-insight-card dash-insight-strength">
                <div class="dash-insight-head">
                  <span class="dash-insight-dim">${escapeHtml(item.dimension)}</span>
                  <span class="dash-score-pill dash-score-good">${item.score}%</span>
                </div>
                <div class="dash-insight-title">${escapeHtml(item.title)}</div>
                <p class="dash-insight-desc">${escapeHtml(item.explanation)}</p>
                <div class="dash-insight-meta">${escapeHtml(item.evidence)}</div>
                <div class="dash-insight-tip"><strong>Next challenge:</strong> ${escapeHtml(item.suggestion)}</div>
              </div>
            `).join('')}
          </div>
        `}
      </div>

      <div class="glass-card dash-panel">
        <div class="dash-panel-header">
          <div>
            <h3 class="dash-panel-title">Areas to Improve</h3>
            <p class="dash-panel-sub">Recurring evaluation gaps backed by multiple answers or sessions</p>
          </div>
          <span class="badge ${weaknesses.length > 0 ? 'badge-amber' : 'badge-emerald'}">${weaknesses.length} Identified</span>
        </div>
        ${weaknesses.length === 0 ? `
          <div class="dash-empty-box">
            <p style="margin: 0; font-size: 0.86rem; color: var(--text-secondary);">
              ${summary.totalCompleted === 1
                ? 'No confirmed recurring weaknesses yet — complete additional rounds so InterviewIQ can cross-check patterns reliably.'
                : 'No recurring weaknesses detected in the selected period.'}
            </p>
          </div>
        ` : `
          <div class="dash-insight-list dash-weakness-grid">
            ${weaknesses.map(item => `
              <div class="dash-insight-card dash-insight-weakness dash-insight-compact">
                <div class="dash-insight-head">
                  <span class="dash-insight-dim">${escapeHtml(item.dimension)}</span>
                  <span class="dash-score-pill ${item.score < 50 ? 'dash-score-low' : 'dash-score-warn'}">${item.score}%</span>
                </div>
                <div class="dash-insight-title">${escapeHtml(item.title)}</div>
                <div class="dash-insight-meta">${escapeHtml(item.evidence)}</div>
                <details class="dash-improve-details">
                  <summary class="dash-improve-summary">
                    <span>How to improve</span>
                    <span class="dash-improve-chevron" aria-hidden="true">▾</span>
                  </summary>
                  <div class="dash-improve-body">
                    <p class="dash-insight-desc">${escapeHtml(item.explanation)}</p>
                    <div class="dash-insight-tip"><strong>Action:</strong> ${escapeHtml(item.suggestion)}</div>
                  </div>
                </details>
              </div>
            `).join('')}
          </div>
        `}
      </div>
    </section>
  `;

  // Section E — Rubric-wise Performance
  const rubricSection = `
    <section class="glass-card dash-panel" aria-label="Rubric-wise Performance">
      <div class="dash-panel-header">
        <div>
          <h3 class="dash-panel-title">Rubric-wise Performance Breakdown</h3>
          <p class="dash-panel-sub">Standard InterviewIQ weighting: Correctness 40%, Depth 25%, Examples 20%, Clarity 15%</p>
        </div>
        ${rubric.selfIntroSeparateCount > 0 ? `
          <span class="badge badge-purple" title="Self-introduction uses InterviewIQ's separate 4-pillar rubric">
            Self-Intro (${rubric.selfIntroSeparateCount}): ${rubric.selfIntroAverageScore ?? '—'}% avg
          </span>
        ` : ''}
      </div>

      ${rubric.limitationNote ? `
        <div class="dash-notice-box">
          <strong>Note:</strong> ${escapeHtml(rubric.limitationNote)}
        </div>
      ` : ''}

      <div class="dash-rubric-grid">
        ${(rubric.dimensions || []).map(dim => {
          const hasScore = dim.score !== null && dim.score !== undefined;
          const tone = getScoreTone(dim.score);
          const barWidth = hasScore ? Math.max(4, Math.min(100, dim.score)) : 0;
          return `
            <div class="dash-rubric-item">
              <div class="dash-rubric-top">
                <div>
                  <span class="dash-rubric-name">${escapeHtml(dim.label)}</span>
                  <span class="dash-rubric-weight">(${dim.weightPct}% weight)</span>
                </div>
                <div style="display: flex; align-items: center; gap: 0.45rem;">
                  <span class="dash-rubric-band" style="color: ${tone.color};">${escapeHtml(dim.band)}</span>
                  <strong class="dash-rubric-score" style="color: ${tone.color};">
                    ${hasScore ? `${dim.score}%` : 'Unavailable'}
                  </strong>
                </div>
              </div>
              <div class="dash-bar-track">
                <div class="dash-bar-fill" style="width: ${barWidth}%; background: ${hasScore ? tone.color : 'transparent'};"></div>
              </div>
              <p class="dash-rubric-desc">${escapeHtml(dim.measures)}</p>
            </div>
          `;
        }).join('')}
      </div>
    </section>
  `;

  // Section F — Role-wise Performance & Section G — Difficulty-wise Analysis
  const rolesSection = `
    <section class="dash-two-col" aria-label="Role and Difficulty Analysis">
      <div class="glass-card dash-panel">
        <div class="dash-panel-header">
          <div>
            <h3 class="dash-panel-title">Role-wise Performance</h3>
            <p class="dash-panel-sub">Only roles from your completed interview history</p>
          </div>
          <span class="badge badge-cyan">${roles.length} Role${roles.length === 1 ? '' : 's'}</span>
        </div>

        ${roles.length === 0 ? `
          <div class="dash-empty-box">No completed role records in this timeframe.</div>
        ` : `
          <div class="dash-role-list">
            ${roles.map(r => {
              const tone = getScoreTone(r.averageScore);
              return `
                <div class="dash-role-row">
                  <div class="dash-role-main">
                    <div class="dash-role-title">${escapeHtml(r.role)}</div>
                    <div class="dash-role-meta">
                      ${r.completedCount} completed • Best: ${r.bestScore ?? '—'}% • Latest: ${r.latestScore ?? '—'}%
                    </div>
                  </div>
                  <div class="dash-role-right">
                    <span class="dash-score-pill" style="color: ${tone.color}; background: ${tone.bg}; border-color: ${tone.border};">
                      Avg ${r.averageScore !== null ? `${r.averageScore}%` : 'N/A'}
                    </span>
                    <button type="button" class="btn btn-secondary btn-sm dash-practice-role-btn" data-role="${escapeHtml(r.role)}" style="font-size: 0.74rem; padding: 0.3rem 0.7rem;">
                      Practice
                    </button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>

      <div class="glass-card dash-panel">
        <div class="dash-panel-header">
          <div>
            <h3 class="dash-panel-title">Difficulty-wise Analysis</h3>
            <p class="dash-panel-sub">Consistency across InterviewIQ experience tiers</p>
          </div>
          <span class="badge badge-purple">${difficulties.length} Level${difficulties.length === 1 ? '' : 's'}</span>
        </div>

        ${difficulties.length === 0 ? `
          <div class="dash-empty-box">No difficulty-level history in this timeframe.</div>
        ` : `
          <div class="dash-diff-list">
            ${difficulties.map(d => {
              const tone = getScoreTone(d.averageScore);
              return `
                <div class="dash-diff-card">
                  <div class="dash-diff-top">
                    <div>
                      <strong class="dash-diff-name">${escapeHtml(d.level)}</strong>
                      <span class="dash-diff-count">${d.completedCount} interview${d.completedCount === 1 ? '' : 's'}</span>
                    </div>
                    <div class="dash-diff-scores">
                      <span>Best: <strong>${d.bestScore ?? '—'}%</strong></span>
                      <span class="dash-score-pill" style="color: ${tone.color}; background: ${tone.bg}; border-color: ${tone.border};">
                        Avg ${d.averageScore !== null ? `${d.averageScore}%` : 'N/A'}
                      </span>
                    </div>
                  </div>
                  <p class="dash-diff-note">${escapeHtml(d.readinessNote)}</p>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>
    </section>
  `;

  // Section H — Recent Interview Activity
  const recentSection = `
    <section class="glass-card dash-panel" aria-label="Recent Interview Activity">
      <div class="dash-panel-header">
        <div>
          <h3 class="dash-panel-title">Recent Interview Activity</h3>
          <p class="dash-panel-sub">Latest completed rounds and direct links to full evaluation dossiers</p>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" id="dash-view-all-btn">
          View All Interviews →
        </button>
      </div>

      <div style="overflow-x: auto;">
        <table class="dash-table">
          <thead>
            <tr>
              <th>Role</th>
              <th>Date</th>
              <th>Difficulty</th>
              <th>Duration</th>
              <th>Questions</th>
              <th>Score</th>
              <th>Status</th>
              <th style="text-align: right;">Report</th>
            </tr>
          </thead>
          <tbody>
            ${recent.map(inv => {
              const tone = getScoreTone(inv.score);
              const qStr = inv.questionsAnswered !== null && inv.questionsAnswered !== undefined
                ? (inv.questionsTotal > 0 ? `${inv.questionsAnswered} / ${inv.questionsTotal}` : `${inv.questionsAnswered}`)
                : '—';
              return `
                <tr>
                  <td>
                    <strong style="color: var(--text-main); display: block;">${escapeHtml(inv.role)}</strong>
                    ${inv.attemptNumber > 1 ? `<span class="dash-mini-meta">Attempt ${inv.attemptNumber}</span>` : ''}
                  </td>
                  <td>${escapeHtml(formatDateShort(inv.date))}</td>
                  <td>${escapeHtml(inv.level)}</td>
                  <td>${inv.durationMinutes ? `${inv.durationMinutes} min` : '—'}</td>
                  <td>${escapeHtml(qStr)}</td>
                  <td>
                    <span class="dash-score-pill" style="color: ${tone.color}; background: ${tone.bg}; border-color: ${tone.border};">
                      ${inv.score !== null && inv.score !== undefined ? `${inv.score}%` : 'N/A'}
                    </span>
                  </td>
                  <td><span class="badge badge-emerald" style="font-size: 0.7rem;">${escapeHtml(inv.status)}</span></td>
                  <td style="text-align: right;">
                    <button type="button" class="btn btn-secondary btn-sm dash-view-report-btn" data-id="${escapeHtml(inv.id)}">
                      View Report
                    </button>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </section>
  `;

  // Section I — "Your Next Steps" Personalized Recommendations
  const nextStepsSection = `
    <section class="glass-card dash-panel" aria-label="Your Next Steps">
      <div class="dash-panel-header">
        <div>
          <h3 class="dash-panel-title">Your Next Steps</h3>
          <p class="dash-panel-sub">Targeted practice actions derived directly from your evaluated weaknesses</p>
        </div>
        <span class="badge badge-cyan">${recommendations.length} Action${recommendations.length === 1 ? '' : 's'}</span>
      </div>

      ${recommendations.length === 0 ? `
        <div class="dash-empty-box" style="display: flex; justify-content: space-between; align-items: center; gap: 1rem; flex-wrap: wrap;">
          <p style="margin: 0; font-size: 0.88rem; color: var(--text-secondary);">
            ${summary.totalCompleted === 1
              ? 'Complete one more round or review Practice & Learn modules to receive personalized coaching steps.'
              : 'Strong all-around performance! Challenge a higher difficulty tier or explore a new track.'}
          </p>
          <button type="button" class="btn btn-primary btn-sm" id="dash-next-practice-fallback" style="border-radius: 9999px;">
            Explore Practice &amp; Learn
          </button>
        </div>
      ` : `
        <div class="dash-rec-grid">
          ${recommendations.map(rec => `
            <div class="dash-rec-card">
              <div>
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; margin-bottom: 0.5rem;">
                  <span class="badge ${rec.priority === 'High' ? 'badge-rose' : 'badge-amber'}" style="font-size: 0.7rem;">
                    ${escapeHtml(rec.priority)} Priority
                  </span>
                </div>
                <h4 class="dash-rec-title">${escapeHtml(rec.title)}</h4>
                <p class="dash-rec-reason">${escapeHtml(rec.reason)}</p>
                <div class="dash-rec-evidence">${escapeHtml(rec.evidence)}</div>
              </div>
              <button
                type="button"
                class="btn btn-primary btn-sm dash-rec-action-btn"
                data-practice-idx="${rec.targetPracticeIdx ?? 0}"
                data-target-role="${escapeHtml(rec.targetRole || '')}"
                style="width: 100%; border-radius: var(--radius-sm); margin-top: 0.85rem;"
              >
                ${escapeHtml(rec.actionLabel || 'Open Practice Module')} →
              </button>
            </div>
          `).join('')}
        </div>
      `}
    </section>
  `;

  // Section J — Learning Progress Summary
  const progressSection = `
    <section class="glass-card dash-panel dash-progress-panel" aria-label="Learning Progress Summary">
      <div class="dash-panel-header" style="margin-bottom: 0.9rem;">
        <div>
          <h3 class="dash-panel-title">Learning Progress Summary</h3>
          <p class="dash-panel-sub">Verified activity across the selected timeframe</p>
        </div>
      </div>

      <div class="dash-progress-grid">
        <div class="dash-progress-stat">
          <span class="dash-progress-num">${progress.totalCompleted ?? 0}</span>
          <span class="dash-progress-lbl">Completed Interviews</span>
        </div>
        <div class="dash-progress-stat">
          <span class="dash-progress-num">${progress.questionsAnswered !== null && progress.questionsAnswered !== undefined ? progress.questionsAnswered : '—'}</span>
          <span class="dash-progress-lbl">Questions Answered</span>
        </div>
        <div class="dash-progress-stat">
          <span class="dash-progress-num">${progress.rolesExplored ?? 0}</span>
          <span class="dash-progress-lbl">Roles Practiced</span>
        </div>
        <div class="dash-progress-stat">
          <span class="dash-progress-num">${progress.activeDaysCount ?? 0}</span>
          <span class="dash-progress-lbl">Active Interview Days</span>
        </div>
      </div>

      <div class="dash-progress-notes">
        ${progress.consistencySummary ? `<span>📅 ${escapeHtml(progress.consistencySummary)}</span>` : ''}
        <span>ℹ️ ${escapeHtml(progress.practiceSessionsNote || 'Practice & Learn session time is not tracked separately.')}</span>
      </div>
    </section>
  `;

  const overviewChartsRow = `
    <div class="dash-two-col dash-analytics-row">
      ${trendSection}
      ${rubricSection}
    </div>
  `;

  const bottomSummaryRow = prepSummarySection ? `
    <div class="dash-two-col dash-bottom-summary-row">
      ${progressSection}
      ${prepSummarySection}
    </div>
  ` : progressSection;

  return `
    <div class="dash-container fade-in" data-testid="dashboard-analytics">
      ${headerSection}
      ${onboardingSection}
      ${kpiCardsSection}
      ${overviewChartsRow}
      ${recentSection}
      ${strengthsWeaknessesSection}
      ${rolesSection}
      ${nextStepsSection}
      ${bottomSummaryRow}
    </div>
  `;
}

/**
 * Hydrates the interactive Student Performance Analytics Dashboard inside `container`.
 */
export function renderStudentDashboard(container, {
  currentUser,
  onNavigateTab,
  onStartInterviewWithConfig,
  onViewReport,
  onOpenPracticeModule,
  onEditProfile
} = {}) {
  const user = currentUser || authState.getCurrentUser();
  if (!container || !user) return;

  let activeRange = 'all';
  let activeFetchSeq = 0;

  function bindCommonNavigationHandlers(analyticsData) {
    const onbDismiss = container.querySelector('#dash-onboarding-dismiss-btn');
    if (onbDismiss) {
      onbDismiss.addEventListener('click', () => {
        markOnboardingStep('dismissed', user.id);
        const card = container.querySelector('#dash-onboarding-card');
        if (card && typeof card.remove === 'function') {
          card.remove();
        } else if (analyticsData) {
          container.innerHTML = renderDashboardMarkup(analyticsData, activeRange);
          bindCommonNavigationHandlers(analyticsData);
        }
      });
    }

    const onbProfile = container.querySelector('#dash-onb-profile-btn');
    if (onbProfile) {
      onbProfile.addEventListener('click', () => {
        if (typeof onEditProfile === 'function') onEditProfile();
      });
    }

    const onbSetup = container.querySelector('#dash-onb-setup-btn, #dash-onb-interview-btn');
    container.querySelectorAll('#dash-onb-setup-btn, #dash-onb-interview-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (onNavigateTab) onNavigateTab('start_interview');
      });
    });

    const onbFeedback = container.querySelector('#dash-onb-feedback-btn');
    if (onbFeedback) {
      onbFeedback.addEventListener('click', async () => {
        const latestId = analyticsData?.recentInterviews?.[0]?.id;
        if (latestId && onViewReport) {
          const inv = await interviewStore.getInterviewById(latestId);
          if (inv) {
            onViewReport(inv);
            return;
          }
        }
        if (onNavigateTab) onNavigateTab('my_interviews');
      });
    }
    const startBtns = container.querySelectorAll('#dash-start-interview-btn, #dash-empty-start-btn');
    startBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        if (onNavigateTab) onNavigateTab('start_interview');
      });
    });

    const practiceBtns = container.querySelectorAll('#dash-practice-btn, #dash-empty-practice-btn, #dash-next-practice-fallback');
    practiceBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        if (onNavigateTab) onNavigateTab('practice_learn');
      });
    });

    const resetRangeBtn = container.querySelector('#dash-reset-range-btn');
    if (resetRangeBtn) {
      resetRangeBtn.addEventListener('click', () => {
        activeRange = 'all';
        loadAndRender(false);
      });
    }

    const retryBtn = container.querySelector('#dash-retry-btn');
    if (retryBtn) {
      retryBtn.addEventListener('click', () => loadAndRender(true));
    }

    container.querySelectorAll('.dash-filter-pill').forEach(pill => {
      pill.addEventListener('click', () => {
        const nextRange = pill.dataset.range || 'all';
        if (nextRange !== activeRange) {
          activeRange = nextRange;
          loadAndRender(false);
        }
      });
    });

    const viewAllBtn = container.querySelector('#dash-view-all-btn');
    if (viewAllBtn) {
      viewAllBtn.addEventListener('click', () => {
        if (onNavigateTab) onNavigateTab('my_interviews');
      });
    }

    const openPrepBtn = container.querySelector('#dash-open-preparation-btn');
    if (openPrepBtn) {
      openPrepBtn.addEventListener('click', () => {
        if (onNavigateTab) onNavigateTab('my_preparation');
      });
    }

    container.querySelectorAll('.dash-practice-role-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const role = btn.dataset.role;
        if (onStartInterviewWithConfig && role) {
          onStartInterviewWithConfig({ role });
        } else if (onNavigateTab) {
          onNavigateTab('start_interview');
        }
      });
    });

    container.querySelectorAll('.dash-rec-action-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const modIdx = Number(btn.dataset.practiceIdx ?? 0);
        if (onOpenPracticeModule) {
          onOpenPracticeModule(modIdx);
        } else if (onNavigateTab) {
          onNavigateTab('practice_learn');
        }
      });
    });

    container.querySelectorAll('.dash-view-report-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.id;
        if (!id || !onViewReport) return;
        btn.disabled = true;
        try {
          const inv = await interviewStore.getInterviewById(id);
          if (inv) {
            onViewReport(inv);
          }
        } finally {
          btn.disabled = false;
        }
      });
    });

    // Interactive SVG trend hover/focus/click tooltip
    const trendData = analyticsData?.trend || [];
    const tooltip = container.querySelector('#dash-trend-tooltip');
    if (tooltip && trendData.length > 1) {
      const showTooltipForIdx = (idx) => {
        const pt = trendData[idx];
        if (!pt) return;
        const tone = getScoreTone(pt.score);
        tooltip.innerHTML = `
          <span class="dash-score-pill" style="color: ${tone.color}; background: ${tone.bg}; border-color: ${tone.border};">
            ${pt.score}%
          </span>
          <strong>${escapeHtml(pt.role)}</strong>
          <span>• ${escapeHtml(pt.level)}</span>
          <span>• ${escapeHtml(formatDateTime(pt.date))}</span>
          ${pt.attemptNumber > 1 ? `<span>• Attempt ${pt.attemptNumber}</span>` : ''}
        `;
      };
      container.querySelectorAll('.dash-trend-node').forEach(node => {
        const idx = Number(node.dataset.trendIdx);
        node.addEventListener('mouseenter', () => showTooltipForIdx(idx));
        node.addEventListener('focus', () => showTooltipForIdx(idx));
        node.addEventListener('click', () => showTooltipForIdx(idx));
      });
    }
  }

  async function loadAndRender(forceRefresh = false) {
    const seq = ++activeFetchSeq;
    container.innerHTML = renderLoadingState(user.name || user.email || 'Candidate');
    bindCommonNavigationHandlers(null);

    try {
      if (typeof interviewStore.waitForPendingSaves === 'function') {
        await interviewStore.waitForPendingSaves();
      }
      const [result, prepSummary] = await Promise.all([
        fetchDashboardAnalytics({
          user,
          dateRange: activeRange,
          forceRefresh,
          apiBase: API_BASE,
          localInterviews: interviewStore.getUserInterviews(user.id)
        }),
        fetchPreparationSummary({ apiBase: API_BASE, userId: user.id }).catch(() => null)
      ]);

      // Prevent stale render if user navigated away or switched accounts mid-request
      const latestAuthUser = authState.getCurrentUser();
      if (seq !== activeFetchSeq) return;
      if (latestAuthUser && String(latestAuthUser.id) !== String(user.id)) return;
      if (!container.isConnected) return;

      container.innerHTML = renderDashboardMarkup(result.data, activeRange, prepSummary);
      bindCommonNavigationHandlers(result.data);
    } catch (err) {
      if (seq !== activeFetchSeq || !container.isConnected) return;
      container.innerHTML = renderErrorState(err?.message);
      bindCommonNavigationHandlers(null);
    }
  }

  loadAndRender(false);
}
