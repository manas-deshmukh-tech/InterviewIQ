import { API_BASE, authState, getAuthHeaders } from './auth.js';
import {
  PREPARATION_CACHE_TTL_MS,
  clearPreparationCache,
  clearPreparationSummaryCache,
  deleteInFlightPreparation,
  getCachedPreparationEntry,
  getInFlightPreparation,
  getPreparationCacheGeneration,
  setCachedPreparationEntry,
  setInFlightPreparation,
} from './preparationCache.js';

export { clearPreparationCache };

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const STATUS_LABELS = {
  not_started: 'Not Started',
  in_progress: 'In Progress',
  completed: 'Completed',
};

export function filterPreparationCategories(categories = [], filters = {}) {
  const query = String(filters.search || '').trim().toLowerCase();
  const statusFilter = filters.status || 'all';
  const priorityFilter = filters.priority || 'all';
  const categoryFilter = filters.category || 'all';

  const filtered = [];
  let totalVisibleTopics = 0;

  for (const cat of categories) {
    if (categoryFilter !== 'all' && cat.name !== categoryFilter) {
      continue;
    }
    const matchingTopics = (cat.topics || []).filter((topic) => {
      if (statusFilter !== 'all' && topic.status !== statusFilter) return false;
      if (priorityFilter !== 'all' && topic.priority !== priorityFilter) return false;
      if (query) {
        const haystack = `${topic.title} ${topic.description} ${topic.category} ${topic.actionGuidance || ''}`.toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });

    if (matchingTopics.length > 0) {
      totalVisibleTopics += matchingTopics.length;
      filtered.push({
        ...cat,
        topics: matchingTopics,
      });
    }
  }

  return { categories: filtered, totalVisibleTopics };
}

function resolvePreparationUserId(userId = null) {
  if (userId) return String(userId);
  const current = authState?.getCurrentUser?.();
  return current?.id ? String(current.id) : null;
}

export async function fetchPreparationRoadmap({
  apiBase = API_BASE,
  fetchImpl = globalThis.fetch,
  userId = null,
  forceRefresh = false,
  ttlMs = PREPARATION_CACHE_TTL_MS,
} = {}) {
  const effectiveUserId = resolvePreparationUserId(userId);
  const cacheKey = effectiveUserId ? `${effectiveUserId}::${apiBase}` : null;
  const inFlightKey = `${effectiveUserId || '__anon__'}::${apiBase}`;

  if (!forceRefresh && cacheKey) {
    const cached = getCachedPreparationEntry('roadmap', cacheKey, ttlMs);
    if (cached) return cached;
  }

  if (!forceRefresh) {
    const existing = getInFlightPreparation('roadmap', inFlightKey);
    if (existing) return existing;
  }

  const startGen = getPreparationCacheGeneration();
  const requestPromise = (async () => {
    const res = await fetchImpl(`${apiBase}/preparation`, {
      method: 'GET',
      headers: getAuthHeaders(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.preparation) {
      throw new Error(data?.detail || `Failed to load preparation roadmap (HTTP ${res.status}).`);
    }
    if (cacheKey) {
      setCachedPreparationEntry('roadmap', cacheKey, data.preparation, startGen);
    }
    return data.preparation;
  })();

  setInFlightPreparation('roadmap', inFlightKey, requestPromise);
  try {
    return await requestPromise;
  } finally {
    deleteInFlightPreparation('roadmap', inFlightKey, requestPromise);
  }
}

export async function fetchPreparationSummary({
  apiBase = API_BASE,
  fetchImpl = globalThis.fetch,
  userId = null,
  forceRefresh = false,
  ttlMs = PREPARATION_CACHE_TTL_MS,
} = {}) {
  const effectiveUserId = resolvePreparationUserId(userId);
  const cacheKey = effectiveUserId ? `${effectiveUserId}::${apiBase}` : null;
  const inFlightKey = `${effectiveUserId || '__anon__'}::${apiBase}`;

  if (!forceRefresh && cacheKey) {
    const cached = getCachedPreparationEntry('summary', cacheKey, ttlMs);
    if (cached) return cached;
  }

  if (!forceRefresh) {
    const existing = getInFlightPreparation('summary', inFlightKey);
    if (existing) return existing;
  }

  const startGen = getPreparationCacheGeneration();
  const requestPromise = (async () => {
    const res = await fetchImpl(`${apiBase}/preparation/summary`, {
      method: 'GET',
      headers: getAuthHeaders(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.summary) {
      throw new Error(data?.detail || `Failed to load preparation summary (HTTP ${res.status}).`);
    }
    if (cacheKey) {
      setCachedPreparationEntry('summary', cacheKey, data.summary, startGen);
    }
    return data.summary;
  })();

  setInFlightPreparation('summary', inFlightKey, requestPromise);
  try {
    return await requestPromise;
  } finally {
    deleteInFlightPreparation('summary', inFlightKey, requestPromise);
  }
}

export async function updatePreparationTopicStatus(
  topicId,
  status,
  { apiBase = API_BASE, fetchImpl = globalThis.fetch, userId = null } = {}
) {
  const res = await fetchImpl(`${apiBase}/preparation/topics/${encodeURIComponent(topicId)}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify({ status }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.preparation) {
    throw new Error(data?.detail || `Could not save topic status (HTTP ${res.status}).`);
  }
  const effectiveUserId = resolvePreparationUserId(userId);
  clearPreparationSummaryCache(effectiveUserId);
  if (effectiveUserId) {
    setCachedPreparationEntry(
      'roadmap',
      `${effectiveUserId}::${apiBase}`,
      data.preparation,
      getPreparationCacheGeneration()
    );
  }
  return data.preparation;
}

function getPriorityBadgeClass(priority) {
  if (priority === 'High') return 'prep-priority-high';
  if (priority === 'Low') return 'prep-priority-low';
  return 'prep-priority-medium';
}

function getStatusBadgeClass(status) {
  if (status === 'completed') return 'prep-status-completed';
  if (status === 'in_progress') return 'prep-status-progress';
  return 'prep-status-pending';
}

export function renderMyPreparation(
  container,
  {
    currentUser,
    onOpenPracticeModule,
    onStartInterviewWithConfig,
    onEditProfile,
    initialSearch = '',
    apiBase = API_BASE,
    fetchImpl = globalThis.fetch,
  } = {}
) {
  if (!container) return;

  let preparation = null;
  let isLoading = true;
  let loadError = null;
  let actionError = null;
  const savingTopicIds = new Set();
  let mutationSeq = 0;
  let showPreservedOther = false;
  const collapsedCategories = new Set();
  let hasInitializedCollapse = false;
  const filters = {
    search: String(initialSearch || ''),
    status: 'all',
    priority: 'all',
    category: 'all',
  };

  function renderCategoriesHtml() {
    if (!preparation) return '';
    if (!hasInitializedCollapse && preparation.categories?.length) {
      hasInitializedCollapse = true;
      preparation.categories.slice(1).forEach((c) => collapsedCategories.add(c.name));
    }
    const { categories, totalVisibleTopics } = filterPreparationCategories(preparation.categories || [], filters);
    const hasActiveFilter = Boolean(
      filters.search.trim() ||
      filters.status !== 'all' ||
      filters.priority !== 'all' ||
      filters.category !== 'all'
    );

    if (categories.length === 0) {
      return `
        <div class="glass-card prep-empty-filter-state" id="prep-empty-filter-state">
          <div style="font-size: 1.85rem; margin-bottom: 0.5rem;">🔎</div>
          <h3 class="prep-empty-title">No Matching Roadmap Topics</h3>
          <p class="prep-empty-desc">
            ${hasActiveFilter
              ? 'No preparation topics matched your current search or filter combination.'
              : 'No preparation topics are available right now.'}
          </p>
          ${hasActiveFilter ? `
            <button type="button" class="btn btn-secondary btn-sm" id="prep-clear-filters-btn">Clear Search &amp; Filters</button>
          ` : ''}
        </div>
      `;
    }

    const highPriorityPending = (preparation.topics || [])
      .filter((t) => t.priority === 'High' && t.status !== 'completed')
      .slice(0, 5);

    return `
      ${!hasActiveFilter && highPriorityPending.length ? `
        <section class="glass-card prep-priority-section" aria-label="High Priority Pending Topics">
          <div class="prep-priority-header">
            <h3>High-Priority Focus</h3>
            <span class="badge badge-rose">${highPriorityPending.length} Pending</span>
          </div>
          <div class="prep-priority-list">
            ${highPriorityPending.map((t) => `
              <div class="prep-priority-row">
                <div class="prep-priority-info">
                  <strong>${escapeHtml(t.title)}</strong>
                  <span class="prep-priority-reason">${escapeHtml(t.improvementReason || t.description || '')}</span>
                </div>
                <select
                  class="input-select prep-status-select"
                  data-topic-id="${escapeHtml(t.id)}"
                  aria-label="Status for ${escapeHtml(t.title)}"
                  ${savingTopicIds.has(t.id) ? 'disabled' : ''}
                >
                  <option value="not_started" ${t.status === 'not_started' ? 'selected' : ''}>Not Started</option>
                  <option value="in_progress" ${t.status === 'in_progress' ? 'selected' : ''}>In Progress</option>
                  <option value="completed" ${t.status === 'completed' ? 'selected' : ''}>Completed</option>
                </select>
              </div>
            `).join('')}
          </div>
        </section>
      ` : ''}
      <div class="prep-visible-meta">
        Showing <strong>${totalVisibleTopics}</strong> of <strong>${preparation.summary?.totalTopics ?? 0}</strong> personalized topics across <strong>${categories.length}</strong> ${categories.length === 1 ? 'category' : 'categories'}
      </div>
      <div class="prep-category-stack">
        ${categories.map((cat) => {
          const isCollapsed = !hasActiveFilter && collapsedCategories.has(cat.name);
          const allCatTopics = (preparation.categories || []).find((c) => c.name === cat.name) || cat;
          const catPct = allCatTopics.totalCount > 0 ? Math.round((allCatTopics.completedCount / allCatTopics.totalCount) * 100) : 0;
          return `
            <section class="glass-card prep-category-card" aria-label="${escapeHtml(cat.name)}">
              <button
                type="button"
                class="prep-category-toggle"
                data-category="${escapeHtml(cat.name)}"
                aria-expanded="${isCollapsed ? 'false' : 'true'}"
              >
                <div class="prep-category-left">
                  <span class="prep-category-chevron">${isCollapsed ? '▸' : '▾'}</span>
                  <span class="prep-category-name">${escapeHtml(cat.name)}</span>
                </div>
                <div class="prep-category-right">
                  <div class="prep-cat-progress-bar" aria-hidden="true">
                    <div class="prep-cat-progress-fill" style="width: ${catPct}%;"></div>
                  </div>
                  <span class="badge prep-category-count">${allCatTopics.completedCount} / ${allCatTopics.totalCount} Completed</span>
                </div>
              </button>

              ${!isCollapsed ? `
                <div class="prep-topic-list">
                  ${cat.topics.map((topic) => {
                    const isSaving = savingTopicIds.has(topic.id);
                    return `
                      <article class="prep-topic-card" data-topic-id="${escapeHtml(topic.id)}">
                        <div class="prep-topic-top">
                          <div class="prep-topic-badges">
                            <span class="badge ${getPriorityBadgeClass(topic.priority)}">${escapeHtml(topic.priority)} Priority</span>
                            <span class="badge ${getStatusBadgeClass(topic.status)}">${escapeHtml(STATUS_LABELS[topic.status] || 'Not Started')}</span>
                            ${topic.performanceSignal === 'weakness' ? `<span class="badge badge-rose">Focus Area</span>` : ''}
                            ${topic.performanceSignal === 'strength' ? `<span class="badge badge-emerald">Relative Strength</span>` : ''}
                          </div>
                          <div class="prep-topic-status-control">
                            <label class="prep-sr-only" for="prep-status-${escapeHtml(topic.id)}">Status for ${escapeHtml(topic.title)}</label>
                            <select
                              id="prep-status-${escapeHtml(topic.id)}"
                              class="input-select prep-status-select"
                              data-topic-id="${escapeHtml(topic.id)}"
                              aria-label="Status for ${escapeHtml(topic.title)}"
                              ${isSaving ? 'disabled' : ''}
                            >
                              <option value="not_started" ${topic.status === 'not_started' ? 'selected' : ''}>Not Started</option>
                              <option value="in_progress" ${topic.status === 'in_progress' ? 'selected' : ''}>In Progress</option>
                              <option value="completed" ${topic.status === 'completed' ? 'selected' : ''}>Completed</option>
                            </select>
                          </div>
                        </div>

                        <h4 class="prep-topic-title">${escapeHtml(topic.title)}</h4>
                        <p class="prep-topic-desc">${escapeHtml(topic.description)}</p>

                        ${topic.improvementReason ? `
                          <div class="prep-topic-guidance">
                            <strong>Interview Insight:</strong> ${escapeHtml(topic.improvementReason)}
                          </div>
                        ` : ''}
                        ${topic.actionGuidance ? `
                          <div class="prep-topic-guidance">
                            <strong>Next Action:</strong> ${escapeHtml(topic.actionGuidance)}
                          </div>
                        ` : ''}

                        <div class="prep-topic-actions">
                          ${topic.practiceModuleIdx !== null && topic.practiceModuleIdx !== undefined ? `
                            <button
                              type="button"
                              class="btn btn-secondary btn-sm prep-practice-btn"
                              data-practice-idx="${topic.practiceModuleIdx}"
                            >
                              Practice: ${escapeHtml(topic.practiceModuleLabel || 'Open Guide')}
                            </button>
                          ` : ''}
                          ${topic.interviewRole ? `
                            <button
                              type="button"
                              class="btn btn-primary btn-sm prep-mock-btn"
                              data-role="${escapeHtml(topic.interviewRole)}"
                            >
                              Start Interview Practice
                            </button>
                          ` : ''}
                        </div>
                      </article>
                    `;
                  }).join('')}
                </div>
              ` : ''}
            </section>
          `;
        }).join('')}
      </div>
    `;
  }

  function renderFull() {
    if (isLoading && !preparation) {
      container.innerHTML = `
        <div class="prep-container fade-in" id="prep-loading-state">
          <div class="glass-card prep-state-card">
            <div class="prep-spinner" aria-hidden="true"></div>
            <h2 class="prep-state-title">Loading Your Preparation Roadmap...</h2>
            <p class="prep-state-desc">Personalizing categories and loading saved progress for your target career track and experience level.</p>
          </div>
        </div>
      `;
      return;
    }

    if (loadError && !preparation) {
      container.innerHTML = `
        <div class="prep-container fade-in" id="prep-error-state">
          <div class="glass-card prep-state-card prep-state-error">
            <div style="font-size: 2rem; margin-bottom: 0.5rem;">⚠️</div>
            <h2 class="prep-state-title">Unable to Load My Preparation</h2>
            <p class="prep-state-desc">${escapeHtml(loadError)}</p>
            <button type="button" class="btn btn-primary btn-sm" id="prep-retry-btn">Retry</button>
          </div>
        </div>
      `;
      bindEvents();
      return;
    }

    const prep = preparation;
    const summary = prep.summary || {};
    const rec = prep.recommendedNext;
    const preserved = prep.preservedOtherProgress || [];
    const categoryNames = (prep.categories || []).map((c) => c.name);

    container.innerHTML = `
      <div class="prep-container fade-in" data-testid="my-preparation-view">
        <!-- Header & Overall Progress -->
        <section class="glass-card prep-hero-card">
          <div class="prep-hero-top">
            <div class="prep-hero-info">
              <div class="prep-profile-pills">
                <span class="badge badge-cyan" id="prep-track-badge">
                  Target Track: ${prep.isTrackSet ? escapeHtml(prep.targetTrack) : 'Not set'}
                </span>
                ${prep.isCustomTrack ? `<span class="badge badge-purple">Custom Track Roadmap</span>` : ''}
                <span class="badge prep-level-badge" id="prep-level-badge">
                  Experience Level: ${prep.isLevelSet ? escapeHtml(prep.experienceLevel) : 'Not set'}
                </span>
                ${summary.preparationStage ? `<span class="badge badge-emerald" id="prep-stage-badge">Stage: ${escapeHtml(summary.preparationStage)}</span>` : ''}
              </div>
              <h2 class="prep-page-heading">Personalized Interview Preparation Roadmap</h2>
              <p class="prep-page-sub">
                ${prep.isTrackSet
                  ? `Curated step-by-step preparation tailored to ${escapeHtml(prep.targetTrack)}${prep.isLevelSet ? ` (${escapeHtml(prep.experienceLevel)})` : ''}. Track real topic mastery separately from live mock interview scores.`
                  : 'Complete your profile target track to unlock domain-specific categories and calibrated practice guides.'}
              </p>
            </div>

            <div class="prep-hero-actions">
              <button type="button" class="btn btn-secondary btn-sm" id="prep-edit-profile-btn">
                Update Track / Level
              </button>
            </div>
          </div>

          <!-- Progress Stats Bar -->
          <div class="prep-progress-summary">
            <div class="prep-progress-numbers">
              <div class="prep-pct-wrap">
                <span class="prep-pct-num" id="prep-completion-pct">${summary.completionPct ?? 0}%</span>
                <span class="prep-pct-label">Roadmap Completed</span>
              </div>
              <div class="prep-counts-grid">
                <div class="prep-count-pill">
                  <strong id="prep-completed-count">${summary.completedCount ?? 0}</strong>
                  <span>Completed</span>
                </div>
                <div class="prep-count-pill">
                  <strong id="prep-in-progress-count">${summary.inProgressCount ?? 0}</strong>
                  <span>In Progress</span>
                </div>
                <div class="prep-count-pill">
                  <strong id="prep-not-started-count">${summary.notStartedCount ?? 0}</strong>
                  <span>Not Started</span>
                </div>
                <div class="prep-count-pill">
                  <strong>${summary.totalTopics ?? 0}</strong>
                  <span>Total Topics</span>
                </div>
                <div class="prep-count-pill">
                  <strong id="prep-high-priority-pending-count">${summary.highPriorityPendingCount ?? 0}</strong>
                  <span>High Priority Pending</span>
                </div>
              </div>
            </div>
            <div class="prep-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${summary.completionPct ?? 0}" aria-label="Overall preparation completion percentage">
              <div class="prep-progress-fill" style="width: ${summary.completionPct ?? 0}%;"></div>
            </div>
          </div>
        </section>

        ${!prep.isTrackSet ? `
          <div class="prep-notice-banner" id="prep-missing-track-banner" role="status">
            <div>
              <strong>Target Career Track is Not Set.</strong>
              Showing essential cross-role readiness topics so none of your progress is lost. Set your target career track in Edit Profile to generate role-specific topics.
            </div>
            <button type="button" class="btn btn-primary btn-sm" id="prep-set-track-btn">Set Target Track</button>
          </div>
        ` : (!prep.isLevelSet ? `
          <div class="prep-notice-banner" id="prep-missing-level-banner" role="status">
            <div>
              <strong>Experience Level is Not Set.</strong>
              Showing balanced foundation-to-practice ordering. Set your level in Edit Profile to calibrate topic priority and depth.
            </div>
            <button type="button" class="btn btn-secondary btn-sm" id="prep-set-level-btn">Set Experience Level</button>
          </div>
        ` : '')}

        ${actionError ? `
          <div class="prep-error-banner" id="prep-action-error" role="alert">
            <span>${escapeHtml(actionError)}</span>
            <button type="button" class="btn btn-secondary btn-sm" id="prep-dismiss-error-btn">Dismiss</button>
          </div>
        ` : ''}

        <!-- Recommended Next Topic -->
        <section class="glass-card prep-recommended-card" id="prep-recommended-card" aria-label="Recommended Next Topic">
          ${summary.allCompleted ? `
            <div class="prep-rec-complete">
              <div>
                <span class="badge badge-emerald">All Active Topics Completed</span>
                <h3 class="prep-rec-title">Roadmap Ready — Put Your Preparation to the Test</h3>
                <p class="prep-rec-desc">
                  You have completed all ${summary.totalTopics} topics in your active roadmap. Launch a live mock interview to benchmark your spoken delivery and technical depth.
                </p>
              </div>
              <button type="button" class="btn btn-primary btn-sm prep-mock-btn" id="prep-rec-mock-btn" data-role="${escapeHtml(prep.matchedCanonicalTrack || prep.targetTrack || 'General Fresher Interview')}">
                Launch Mock Interview →
              </button>
            </div>
          ` : (rec ? `
            <div class="prep-rec-layout">
              <div class="prep-rec-info">
                <div class="prep-rec-badges">
                  <span class="badge badge-cyan">Recommended Next Topic</span>
                  <span class="badge ${getPriorityBadgeClass(rec.priority)}">${escapeHtml(rec.priority)} Priority</span>
                  <span class="badge ${getStatusBadgeClass(rec.status)}">${escapeHtml(STATUS_LABELS[rec.status] || 'Not Started')}</span>
                  <span class="prep-rec-cat-label">${escapeHtml(rec.category)}</span>
                </div>
                <h3 class="prep-rec-title">${escapeHtml(rec.title)}</h3>
                <p class="prep-rec-desc">${escapeHtml(rec.description)}</p>
                ${rec.actionGuidance ? `<div class="prep-rec-guidance"><strong>Next Step:</strong> ${escapeHtml(rec.actionGuidance)}</div>` : ''}
              </div>
              <div class="prep-rec-actions">
                ${rec.status === 'not_started' ? `
                  <button type="button" class="btn btn-primary btn-sm prep-quick-status-btn" id="prep-rec-start-btn" data-topic-id="${escapeHtml(rec.id)}" data-next-status="in_progress" ${savingTopicIds.has(rec.id) ? 'disabled' : ''}>
                    Mark In Progress
                  </button>
                ` : `
                  <button type="button" class="btn btn-primary btn-sm prep-quick-status-btn" id="prep-rec-complete-btn" data-topic-id="${escapeHtml(rec.id)}" data-next-status="completed" ${savingTopicIds.has(rec.id) ? 'disabled' : ''}>
                    Mark Completed
                  </button>
                `}
                ${rec.practiceModuleIdx !== null && rec.practiceModuleIdx !== undefined ? `
                  <button type="button" class="btn btn-secondary btn-sm prep-practice-btn" data-practice-idx="${rec.practiceModuleIdx}">
                    Open Practice Module
                  </button>
                ` : ''}
                ${rec.interviewRole ? `
                  <button type="button" class="btn btn-secondary btn-sm prep-mock-btn" data-role="${escapeHtml(rec.interviewRole)}">
                    Start Interview
                  </button>
                ` : ''}
              </div>
            </div>
          ` : '')}
        </section>

        <!-- Search & Filter Controls -->
        <section class="glass-card prep-filter-bar" aria-label="Search and filter preparation topics">
          <div class="prep-filter-search">
            <label class="prep-sr-only" for="prep-search-input">Search preparation topics</label>
            <input
              type="text"
              id="prep-search-input"
              class="input-text"
              value="${escapeHtml(filters.search)}"
              placeholder="Search topics, concepts, or guidance..."
            />
          </div>
          <div class="prep-filter-selects">
            <select id="prep-filter-category" class="input-select" aria-label="Filter by category">
              <option value="all" ${filters.category === 'all' ? 'selected' : ''}>All Categories</option>
              ${categoryNames.map((name) => `<option value="${escapeHtml(name)}" ${filters.category === name ? 'selected' : ''}>${escapeHtml(name)}</option>`).join('')}
            </select>
            <select id="prep-filter-priority" class="input-select" aria-label="Filter by priority">
              <option value="all" ${filters.priority === 'all' ? 'selected' : ''}>All Priorities</option>
              <option value="High" ${filters.priority === 'High' ? 'selected' : ''}>High Priority</option>
              <option value="Medium" ${filters.priority === 'Medium' ? 'selected' : ''}>Medium Priority</option>
              <option value="Low" ${filters.priority === 'Low' ? 'selected' : ''}>Low Priority</option>
            </select>
            <select id="prep-filter-status" class="input-select" aria-label="Filter by status">
              <option value="all" ${filters.status === 'all' ? 'selected' : ''}>All Statuses</option>
              <option value="not_started" ${filters.status === 'not_started' ? 'selected' : ''}>Not Started</option>
              <option value="in_progress" ${filters.status === 'in_progress' ? 'selected' : ''}>In Progress</option>
              <option value="completed" ${filters.status === 'completed' ? 'selected' : ''}>Completed</option>
            </select>
          </div>
        </section>

        <!-- Categories & Topics Region -->
        <div id="prep-categories-region">
          ${renderCategoriesHtml()}
        </div>

        ${preserved.length > 0 ? `
          <section class="glass-card prep-preserved-card" id="prep-preserved-card" aria-label="Preserved Progress from Previous Tracks">
            <button type="button" class="prep-preserved-toggle" id="prep-preserved-toggle" aria-expanded="${showPreservedOther ? 'true' : 'false'}">
              <span>Preserved Progress from Previous Tracks (${preserved.length} saved ${preserved.length === 1 ? 'topic' : 'topics'})</span>
              <span>${showPreservedOther ? 'Hide ▴' : 'View ▾'}</span>
            </button>
            ${showPreservedOther ? `
              <div class="prep-preserved-list">
                <p class="prep-preserved-note">
                  These completed or in-progress topics come from another target track you previously practiced and remain safely stored in your account.
                </p>
                ${preserved.map((item) => `
                  <div class="prep-preserved-row">
                    <div>
                      <strong>${escapeHtml(item.title)}</strong>
                      <span class="prep-preserved-meta">${escapeHtml(item.category)}${item.trackSnapshot ? ` • Saved under ${escapeHtml(item.trackSnapshot)}` : ''}</span>
                    </div>
                    <span class="badge ${getStatusBadgeClass(item.status)}">${escapeHtml(STATUS_LABELS[item.status] || item.status)}</span>
                  </div>
                `).join('')}
              </div>
            ` : ''}
          </section>
        ` : ''}
      </div>
    `;

    bindEvents();
  }

  function renderCategoriesOnly() {
    const region = container.querySelector('#prep-categories-region');
    if (region) {
      region.innerHTML = renderCategoriesHtml();
      bindCategoryRegionEvents();
    } else {
      renderFull();
    }
  }

  async function handleStatusChange(topicId, nextStatus) {
    if (!topicId || !nextStatus) return;
    const seq = ++mutationSeq;
    savingTopicIds.add(topicId);
    actionError = null;
    renderFull();

    try {
      const updated = await updatePreparationTopicStatus(topicId, nextStatus, {
        apiBase,
        fetchImpl,
        userId: currentUser?.id,
      });
      if (seq === mutationSeq || !preparation) {
        preparation = updated;
      }
      savingTopicIds.delete(topicId);
      renderFull();
    } catch (err) {
      savingTopicIds.delete(topicId);
      actionError = err?.message || 'Failed to save progress update.';
      renderFull();
    }
  }

  function bindCategoryRegionEvents() {
    container.querySelectorAll('.prep-category-toggle').forEach((btn) => {
      btn.addEventListener('click', () => {
        const catName = btn.dataset.category;
        if (!catName) return;
        if (collapsedCategories.has(catName)) {
          collapsedCategories.delete(catName);
        } else {
          collapsedCategories.add(catName);
        }
        renderCategoriesOnly();
      });
    });

    container.querySelectorAll('.prep-status-select').forEach((sel) => {
      sel.addEventListener('change', (e) => {
        const tid = sel.dataset.topicId;
        const val = e?.target?.value ?? sel.value;
        return handleStatusChange(tid, val);
      });
    });

    container.querySelectorAll('.prep-practice-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const modIdx = Number(btn.dataset.practiceIdx ?? 0);
        if (typeof onOpenPracticeModule === 'function') {
          onOpenPracticeModule(modIdx);
        }
      });
    });

    container.querySelectorAll('.prep-mock-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const role = btn.dataset.role || preparation?.matchedCanonicalTrack || preparation?.targetTrack || 'Software Developer';
        if (typeof onStartInterviewWithConfig === 'function') {
          const cfg = { role };
          if (currentUser?.level) cfg.level = currentUser.level;
          onStartInterviewWithConfig(cfg);
        }
      });
    });

    const clearFiltersBtn = container.querySelector('#prep-clear-filters-btn');
    if (clearFiltersBtn) {
      clearFiltersBtn.addEventListener('click', () => {
        filters.search = '';
        filters.status = 'all';
        filters.priority = 'all';
        filters.category = 'all';
        renderFull();
      });
    }
  }

  function bindEvents() {
    const retryBtn = container.querySelector('#prep-retry-btn');
    if (retryBtn) {
      retryBtn.addEventListener('click', () => loadData(true));
    }

    const editBtns = container.querySelectorAll('#prep-edit-profile-btn, #prep-set-track-btn, #prep-set-level-btn');
    editBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        if (typeof onEditProfile === 'function') {
          onEditProfile();
        }
      });
    });

    const dismissErr = container.querySelector('#prep-dismiss-error-btn');
    if (dismissErr) {
      dismissErr.addEventListener('click', () => {
        actionError = null;
        renderFull();
      });
    }

    container.querySelectorAll('.prep-quick-status-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tid = btn.dataset.topicId;
        const nextStatus = btn.dataset.nextStatus;
        return handleStatusChange(tid, nextStatus);
      });
    });

    const searchInput = container.querySelector('#prep-search-input');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        filters.search = e?.target?.value ?? searchInput.value ?? '';
        renderCategoriesOnly();
      });
    }

    const catSelect = container.querySelector('#prep-filter-category');
    if (catSelect) {
      catSelect.addEventListener('change', (e) => {
        filters.category = e?.target?.value ?? catSelect.value ?? 'all';
        renderCategoriesOnly();
      });
    }

    const priSelect = container.querySelector('#prep-filter-priority');
    if (priSelect) {
      priSelect.addEventListener('change', (e) => {
        filters.priority = e?.target?.value ?? priSelect.value ?? 'all';
        renderCategoriesOnly();
      });
    }

    const statusSelect = container.querySelector('#prep-filter-status');
    if (statusSelect) {
      statusSelect.addEventListener('change', (e) => {
        filters.status = e?.target?.value ?? statusSelect.value ?? 'all';
        renderCategoriesOnly();
      });
    }

    const preservedToggle = container.querySelector('#prep-preserved-toggle');
    if (preservedToggle) {
      preservedToggle.addEventListener('click', () => {
        showPreservedOther = !showPreservedOther;
        renderFull();
      });
    }

    bindCategoryRegionEvents();
  }

  async function loadData(forceRefresh = false) {
    isLoading = true;
    loadError = null;
    renderFull();

    try {
      preparation = await fetchPreparationRoadmap({
        apiBase,
        fetchImpl,
        userId: currentUser?.id,
        forceRefresh,
      });
      isLoading = false;
      renderFull();
    } catch (err) {
      isLoading = false;
      loadError = err?.message || 'Unable to load preparation roadmap.';
      renderFull();
    }
  }

  loadData();
}
