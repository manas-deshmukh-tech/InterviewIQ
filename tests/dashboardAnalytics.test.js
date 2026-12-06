import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Ensure in-memory localStorage mock is present before modules importing auth.js load
const memoryStorage = new Map();
if (typeof globalThis.localStorage === 'undefined') {
  globalThis.localStorage = {
    getItem(key) {
      return memoryStorage.has(key) ? memoryStorage.get(key) : null;
    },
    setItem(key, value) {
      memoryStorage.set(String(key), String(value));
    },
    removeItem(key) {
      memoryStorage.delete(String(key));
    },
    clear() {
      memoryStorage.clear();
    }
  };
}

const {
  computeLocalDashboardAnalytics,
  fetchDashboardAnalytics,
  clearDashboardAnalyticsCache
} = await import('../src/modules/dashboardData.js');

const {
  renderDashboardMarkup,
  renderTrendChartMarkup,
  renderLoadingState,
  renderErrorState
} = await import('../src/modules/dashboardAnalytics.js');

function makeSession({
  id,
  userId = 'usr_1',
  role = 'Python Developer',
  level = 'Mid Level',
  score = 78,
  date = '2026-12-01T10:00:00Z',
  status = 'Completed',
  isDemo = false,
  duration = 15,
  answers = null,
  topics = null
}) {
  return {
    id,
    userId,
    role,
    category: role,
    level,
    timerMinutes: duration,
    overallScore: score,
    status,
    isDemo,
    date,
    report: {
      id,
      userId,
      role,
      level,
      timerMinutes: duration,
      overallScore: score,
      status,
      isDemo,
      date,
      answers: answers || undefined,
      topicScores: topics || undefined
    }
  };
}

test('InterviewIQ Student Analytics Dashboard Frontend Suite', async (t) => {
  await t.test('1. Empty state renders guided welcome CTA without fake scores', () => {
    const data = computeLocalDashboardAnalytics({
      sessions: [],
      user: { id: 'usr_new', name: 'Aarav', email: 'aarav@example.com', role: 'Candidate' }
    });
    const html = renderDashboardMarkup(data, 'all');
    assert.ok(html.includes('Welcome back, Aarav!'));
    assert.ok(html.includes('Your interview journey starts here.'));
    assert.ok(html.includes('id="dash-empty-start-btn"'));
    assert.ok(html.includes('id="dash-empty-practice-btn"'));
    assert.ok(!html.includes('dash-trend-svg'));
  });

  await t.test('2. Filtered empty state distinguishes timeframe filter from new user', () => {
    const oldSession = makeSession({
      id: 'inv_old',
      userId: 'usr_f',
      date: '2025-01-15T10:00:00Z',
      score: 72
    });
    const data = computeLocalDashboardAnalytics({
      sessions: [oldSession],
      user: { id: 'usr_f', name: 'Neha' },
      dateRange: '30d',
      nowMs: Date.parse('2026-12-06T12:00:00Z')
    });
    const html = renderDashboardMarkup(data, '30d');
    assert.equal(data.hasFilteredEmpty, true);
    assert.ok(html.includes('No Completed Interviews in the last 30 days'));
    assert.ok(html.includes('id="dash-reset-range-btn"'));
  });

  await t.test('3. Single interview shows metrics cleanly without claiming a trend', () => {
    const s1 = makeSession({
      id: 'inv_single',
      userId: 'usr_s',
      role: 'Data Analyst',
      level: 'Fresher / Entry',
      score: 79,
      answers: [
        {
          question: 'Tell me about yourself',
          answerText: 'I am an MCA student building SQL pipelines.',
          isValidIntro: true,
          evaluation: { overallScore: 81, isValidIntro: true, metrics: { correctness: 82, depth: 75, clarity: 85, examples: 78 } }
        },
        {
          question: 'Explain GROUP BY vs HAVING',
          answerText: 'WHERE filters rows before aggregation while HAVING filters grouped results.',
          evaluation: { overallScore: 77, metrics: { correctness: 80, depth: 74, clarity: 82, examples: 70 } }
        }
      ]
    });

    const data = computeLocalDashboardAnalytics({
      sessions: [s1],
      user: { id: 'usr_s', name: 'Kabir' }
    });
    const html = renderDashboardMarkup(data, 'all');
    assert.equal(data.state, 'single');
    assert.equal(data.summary.trendDelta, null);
    assert.ok(html.includes('Insufficient data'));
    assert.ok(html.includes('Baseline Established: Data Analyst (Fresher / Entry)'));
    assert.ok(html.includes('Self-Intro (1): 81% avg'));
    assert.ok(html.includes('Complete at least 2 interviews at this level'));
  });

  await t.test('4. Multiple interviews populate KPIs, SVG trend chart, same-date labels, rubric, roles, difficulties, recent rows, and Next Steps', () => {
    const s1 = makeSession({
      id: 'inv_1',
      userId: 'usr_multi',
      role: 'Python Developer',
      level: 'Mid Level',
      score: 54,
      date: '2026-11-28T09:00:00Z',
      topics: { 'Memory & Concurrency': 44 },
      answers: [
        {
          question: 'Q1',
          answerText: 'Detailed answer about GIL and multiprocessing.',
          evaluation: { overallScore: 54, metrics: { correctness: 58, depth: 50, clarity: 78, examples: 42 } }
        }
      ]
    });
    const s2 = makeSession({
      id: 'inv_2',
      userId: 'usr_multi',
      role: 'Python Developer',
      level: 'Senior',
      score: 82,
      date: '2026-11-28T16:30:00Z',
      answers: [
        {
          question: 'Q1',
          answerText: 'Asyncio event loops and non-blocking I/O.',
          evaluation: { overallScore: 82, metrics: { correctness: 86, depth: 82, clarity: 88, examples: 54 } }
        }
      ],
      topics: { 'Memory & Concurrency': 48 }
    });
    const incomplete = makeSession({
      id: 'inv_incomplete',
      userId: 'usr_multi',
      role: 'Java Developer',
      score: 99,
      status: 'Abandoned',
      date: '2026-12-01T10:00:00Z'
    });
    const demo = makeSession({
      id: 'inv_demo',
      userId: 'usr_multi',
      role: 'AI/ML Engineer',
      score: 95,
      isDemo: true,
      date: '2026-12-01T12:00:00Z'
    });

    const data = computeLocalDashboardAnalytics({
      sessions: [s1, s2, incomplete, demo],
      user: { id: 'usr_multi', name: 'Swayam' }
    });
    const html = renderDashboardMarkup(data, 'all');

    assert.equal(data.summary.totalCompleted, 2);
    assert.equal(data.summary.incompleteExcludedCount, 1);
    assert.equal(data.summary.averageScore, 68);
    assert.equal(data.summary.highestScore, 82);
    assert.equal(data.summary.latestScore, 82);
    assert.equal(data.summary.trendDelta, 28);

    // SVG chart + same-date #1/#2 disambiguation
    assert.ok(html.includes('class="dash-trend-svg"'));
    assert.ok(html.includes('data-trend-idx="0"'));
    assert.ok(html.includes('data-trend-idx="1"'));
    assert.ok(html.includes('(#1)') && html.includes('(#2)'));

    // Excluded roles must not appear
    assert.ok(!html.includes('Java Developer'));
    assert.ok(!html.includes('AI/ML Engineer'));

    // Rubric weights & Recommendations deep link
    assert.ok(html.includes('Correctness') && html.includes('(40% weight)'));
    assert.ok(html.includes('Your Next Steps'));
    assert.ok(html.includes('dash-rec-action-btn'));
    assert.ok(html.includes('dash-view-report-btn" data-id="inv_2"'));
    assert.ok(html.includes('id="dash-view-all-btn"'));
  });

  await t.test('5. Missing rubric dimensions show explicit limitation without faking zeros', () => {
    const legacy = makeSession({
      id: 'inv_legacy',
      userId: 'usr_leg',
      score: 76,
      answers: [{ question: 'Explain REST', answerText: 'Stateless HTTP architecture.' }]
    });
    const data = computeLocalDashboardAnalytics({
      sessions: [legacy],
      user: { id: 'usr_leg', name: 'Ananya' }
    });
    const html = renderDashboardMarkup(data, 'all');
    assert.equal(data.rubricBreakdown.available, false);
    assert.ok(html.includes('Dimension-level rubric scores (Correctness, Depth, Clarity, Examples) are unavailable'));
    assert.ok(html.includes('Unavailable'));
  });

  await t.test('6. Loading and Error states render Retry & action controls', () => {
    const loadingHtml = renderLoadingState('Swayam');
    assert.ok(loadingHtml.includes('data-testid="dashboard-loading"'));
    assert.ok(loadingHtml.includes('Loading performance analytics for Swayam...'));

    const errHtml = renderErrorState('Backend timeout');
    assert.ok(errHtml.includes('data-testid="dashboard-error"'));
    assert.ok(errHtml.includes('id="dash-retry-btn"'));
    assert.ok(errHtml.includes('Backend timeout'));
  });

  await t.test('7. fetchDashboardAnalytics enforces per-user caching, invalidation, and cross-user isolation', async () => {
    clearDashboardAnalyticsCache();
    localStorage.setItem('ai_interview_token', 'fake_jwt_token');

    let callCount = 0;
    const mockFetch = async () => {
      callCount++;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          user: { id: 'usr_a', name: 'User A' },
          state: 'empty',
          hasFilteredEmpty: false,
          summary: { totalCompleted: 0, totalAllTimeCompleted: 0 },
          trend: [],
          rubricBreakdown: { available: false, dimensions: [] },
          strengths: [],
          weaknesses: [],
          rolePerformance: [],
          difficultyPerformance: [],
          recentInterviews: [],
          recommendations: [],
          learningProgress: { totalCompleted: 0 }
        })
      };
    };

    const r1 = await fetchDashboardAnalytics({ user: { id: 'usr_a', name: 'User A' }, fetchImpl: mockFetch });
    const r2 = await fetchDashboardAnalytics({ user: { id: 'usr_a', name: 'User A' }, fetchImpl: mockFetch });
    assert.equal(r1.source, 'api');
    assert.equal(r2.source, 'cache');
    assert.equal(callCount, 1);

    // Switching to User B with stale User A response from server triggers mismatch guard
    await assert.rejects(
      () => fetchDashboardAnalytics({ user: { id: 'usr_b', name: 'User B' }, fetchImpl: mockFetch }),
      /Session changed while loading analytics/
    );

    localStorage.removeItem('ai_interview_token');
    clearDashboardAnalyticsCache();
  });

  await t.test('8. XSS escaping sanitizes user-controlled strings in HTML output', () => {
    const data = computeLocalDashboardAnalytics({
      sessions: [makeSession({ id: 'inv_xss', userId: 'usr_xss', role: '<img src=x onerror=alert(1)>', score: 80 })],
      user: { id: 'usr_xss', name: '<script>alert(1)</script>' }
    });
    const html = renderDashboardMarkup(data, 'all');
    assert.ok(!html.includes('<script>alert(1)</script>'));
    assert.ok(!html.includes('<img src=x onerror=alert(1)>'));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  });

  await t.test('9. Layout wiring, Practice & Learn drill integration, and CSS theme coverage verified', () => {
    const layoutSrc = fs.readFileSync(path.resolve('src/modules/appLayout.js'), 'utf8');
    const cssSrc = fs.readFileSync(path.resolve('src/styles/main.css'), 'utf8');
    assert.ok(layoutSrc.includes('renderStudentDashboard'));
    assert.ok(layoutSrc.includes('onOpenPracticeModule'));
    assert.ok(layoutSrc.includes('practice-active-drill-panel'));
    assert.ok(cssSrc.includes('.dash-container'));
    assert.ok(cssSrc.includes('[data-theme="light"] .dash-filter-pill'));
    assert.ok(cssSrc.includes('.app-sidebar-layout') && cssSrc.includes('@media (max-width: 768px)'));
    assert.ok(!renderTrendChartMarkup([]).includes('stroke="#0ea5e9"'));
  });

  await t.test('10. Report Return to Dashboard routes canonically to dashboard (not my_interviews) and clears stale report/setup state', () => {
    const mainSrc = fs.readFileSync(path.resolve('src/main.js'), 'utf8');
    const reportBlockMatch = mainSrc.match(/renderFeedbackReport\(([\s\S]*?)\);\s*\n\s*\}\s*else/);
    assert.ok(reportBlockMatch, 'renderFeedbackReport invocation must exist in src/main.js');
    const reportBlock = reportBlockMatch[1];

    // Must navigate to canonical 'dashboard' tab, never 'my_interviews'
    assert.ok(reportBlock.includes("state.activeNavTab = 'dashboard'"), 'Return handler must set activeNavTab to dashboard');
    assert.ok(!reportBlock.includes("state.activeNavTab = 'my_interviews'"), 'Return handler must not redirect to my_interviews');
    assert.ok(reportBlock.includes('state.activeReport = null'), 'Return handler must clear activeReport');
    assert.ok(reportBlock.includes('state.activeSetupConfig = null'), 'Return handler must clear activeSetupConfig');
    assert.ok(reportBlock.includes('clearDashboardAnalyticsCache'), 'Return handler must invalidate cached dashboard analytics');
    assert.ok(!reportBlock.includes('authState.logout'), 'Return handler must preserve authenticated student session');
  });

  await t.test('11. Completing an interview waits for async save before loading fresh Dashboard analytics', async () => {
    const { interviewStore } = await import('../src/modules/auth.js');
    const originalFetch = globalThis.fetch;
    let resolveSaveFetch;
    const saveGate = new Promise(resolve => { resolveSaveFetch = resolve; });

    globalThis.fetch = async (url, opts = {}) => {
      if (String(url).includes('/interviews') && opts.method === 'POST') {
        await saveGate;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            interview: { id: 'inv_saved_backend', userId: 'usr_flow', overallScore: 87, status: 'Completed' }
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    try {
      const savedLocal = interviewStore.saveInterview({
        userId: 'usr_flow',
        role: 'Python Developer',
        level: 'Mid Level',
        overallScore: 87,
        status: 'Completed'
      });
      assert.ok(savedLocal.id);

      let waited = false;
      const waitPromise = interviewStore.waitForPendingSaves().then(() => { waited = true; });
      await new Promise(r => setTimeout(r, 10));
      assert.equal(waited, false, 'waitForPendingSaves must wait while POST /api/interviews is in-flight');

      resolveSaveFetch();
      await waitPromise;
      assert.equal(waited, true, 'waitForPendingSaves resolves cleanly after save completes');

      const dashRes = await fetchDashboardAnalytics({
        user: { id: 'usr_flow', name: 'Swayam' },
        forceRefresh: true,
        localInterviews: interviewStore.getUserInterviews('usr_flow')
      });
      assert.equal(dashRes.data.summary.totalCompleted, 1);
      assert.equal(dashRes.data.summary.latestScore, 87);
      assert.equal(dashRes.data.recentInterviews[0].role, 'Python Developer');
    } finally {
      globalThis.fetch = originalFetch;
      localStorage.removeItem('ai_interview_sessions');
      clearDashboardAnalyticsCache();
    }
  });
});
