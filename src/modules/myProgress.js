import { interviewStore } from './auth.js';

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const CANONICAL_TRACKS = [
  'Software Developer',
  'Full Stack Developer',
  'Python Developer',
  'Java Developer',
  'Data Analyst',
  'Data Scientist',
  'AI/ML Engineer',
  'Cybersecurity',
  'UI/UX Designer',
  'Business Analyst',
  'HR',
  'General Fresher',
];

const TRACK_ALIASES = {
  'software developer': 'Software Developer',
  'software engineer': 'Software Developer',
  'sde': 'Software Developer',
  'full stack developer': 'Full Stack Developer',
  'fullstack developer': 'Full Stack Developer',
  'python developer': 'Python Developer',
  'java developer': 'Java Developer',
  'data analyst': 'Data Analyst',
  'data scientist': 'Data Scientist',
  'ai/ml engineer': 'AI/ML Engineer',
  'ai ml engineer': 'AI/ML Engineer',
  'ml engineer': 'AI/ML Engineer',
  'cybersecurity': 'Cybersecurity',
  'cyber security': 'Cybersecurity',
  'ui/ux designer': 'UI/UX Designer',
  'ui ux designer': 'UI/UX Designer',
  'business analyst': 'Business Analyst',
  'hr': 'HR',
  'general fresher': 'General Fresher',
};

export function normalizeCareerTrack(rawRole) {
  const cleaned = String(rawRole || '').trim();
  if (!cleaned) return 'General Fresher';
  const key = cleaned.toLowerCase();
  return TRACK_ALIASES[key] || cleaned;
}

export function normalizeDifficulty(rawLevel) {
  const cleaned = String(rawLevel || '').trim().toLowerCase();
  if (!cleaned) return 'Medium';
  if (cleaned.includes('easy') || cleaned.includes('fresher') || cleaned.includes('beginner')) return 'Easy';
  if (cleaned.includes('hard') || cleaned.includes('senior') || cleaned.includes('advanced')) return 'Hard';
  if (cleaned.includes('medium') || cleaned.includes('intermediate') || cleaned.includes('mid')) return 'Medium';
  return String(rawLevel).trim();
}

export function isCompletedNonDemoInterview(iv) {
  if (!iv || typeof iv !== 'object') return false;
  if (iv.is_demo === true || iv.isDemo === true || iv.interview_mode === 'demo' || iv.mode === 'demo') {
    return false;
  }
  const status = String(iv.status || 'completed').toLowerCase();
  if (status === 'in_progress' || status === 'abandoned' || status === 'incomplete' || status === 'cancelled') {
    return false;
  }
  const score = iv.overallScore ?? iv.overall_score;
  return typeof score === 'number' && !Number.isNaN(score);
}

const RUBRIC_KEY_LABELS = {
  correctness: 'Technical Correctness',
  technicalCorrectness: 'Technical Correctness',
  technical_correctness: 'Technical Correctness',
  problemSolving: 'Problem Solving',
  problem_solving: 'Problem Solving',
  communication: 'Communication',
  confidence: 'Confidence',
  clarity: 'Clarity',
  depth: 'Depth of Knowledge',
  relevance: 'Answer Relevance',
  answerRelevance: 'Answer Relevance',
  examples: 'Practical Examples',
};

export function extractRubricScores(iv) {
  const raw = iv?.rubricScores || iv?.rubric_scores || iv?.dimensionScores || iv?.evaluation?.rubric || iv?.evaluation || {};
  if (!raw || typeof raw !== 'object') return {};
  const result = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'number' && !Number.isNaN(v)) {
      const label = RUBRIC_KEY_LABELS[k] || k;
      result[label] = Math.round(v);
    }
  }
  return result;
}

export function extractQuestionEvaluations(iv) {
  const list = iv?.answers || iv?.questions || iv?.questionEvaluations || [];
  if (!Array.isArray(list)) return [];
  return list
    .filter((q) => q && typeof q === 'object' && (q.question || q.prompt))
    .map((q, idx) => ({
      index: idx + 1,
      question: String(q.question || q.prompt || '').trim(),
      topic: String(q.topic || q.skill || q.category || iv.category || 'General').trim(),
      score: typeof q.score === 'number' && !Number.isNaN(q.score) ? Math.round(q.score) : null,
      feedback: String(q.feedback || q.evaluation || '').trim(),
      date: iv.date || iv.created_at || iv.timestamp || null,
    }));
}

export function normalizeInterviews(rawList = []) {
  return (Array.isArray(rawList) ? rawList : [])
    .filter(isCompletedNonDemoInterview)
    .map((iv) => {
      const dateIso = iv.date || iv.created_at || iv.timestamp || new Date(0).toISOString();
      return {
        id: String(iv.id || ''),
        date: dateIso,
        timestamp: new Date(dateIso).getTime() || 0,
        category: String(iv.category || 'Technical').trim(),
        role: normalizeCareerTrack(iv.role || iv.targetRole),
        difficulty: normalizeDifficulty(iv.difficulty || iv.level),
        overallScore: Math.round(Number(iv.overallScore ?? iv.overall_score)),
        rubric: extractRubricScores(iv),
        questions: extractQuestionEvaluations(iv),
      };
    })
    .sort((a, b) => a.timestamp - b.timestamp);
}

export function filterInterviews(interviews, filters = {}) {
  const {
    category = 'All',
    role = 'All',
    difficulty = 'All',
    period = 'all',
  } = filters;

  let matched = interviews.filter((iv) => {
    if (category !== 'All' && iv.category.toLowerCase() !== category.toLowerCase()) return false;
    if (role !== 'All' && iv.role.toLowerCase() !== role.toLowerCase()) return false;
    if (difficulty !== 'All' && iv.difficulty.toLowerCase() !== difficulty.toLowerCase()) return false;
    return true;
  });

  if (period === 'last_3') matched = matched.slice(-3);
  else if (period === 'last_5') matched = matched.slice(-5);
  else if (period === 'last_10') matched = matched.slice(-10);

  return matched;
}

export function computeOverviewKPIs(matched) {
  if (!matched.length) {
    return {
      count: 0,
      avgScore: null,
      latestScore: null,
      firstScore: null,
      delta: null,
      strongestDim: null,
      weakestDim: null,
    };
  }

  const count = matched.length;
  const avgScore = Math.round(matched.reduce((s, iv) => s + iv.overallScore, 0) / count);
  const firstScore = matched[0].overallScore;
  const latestScore = matched[count - 1].overallScore;
  const delta = count >= 2 ? latestScore - firstScore : null;

  const dimTotals = {};
  const dimCounts = {};
  for (const iv of matched) {
    for (const [dim, val] of Object.entries(iv.rubric)) {
      dimTotals[dim] = (dimTotals[dim] || 0) + val;
      dimCounts[dim] = (dimCounts[dim] || 0) + 1;
    }
  }

  const dimAvgs = Object.keys(dimTotals).map((dim) => ({
    dimension: dim,
    avg: Math.round(dimTotals[dim] / dimCounts[dim]),
    count: dimCounts[dim],
  }));
  dimAvgs.sort((a, b) => b.avg - a.avg);

  return {
    count,
    avgScore,
    latestScore,
    firstScore,
    delta,
    strongestDim: dimAvgs.length ? dimAvgs[0] : null,
    weakestDim: dimAvgs.length ? dimAvgs[dimAvgs.length - 1] : null,
    dimensionAverages: dimAvgs,
  };
}

export function compareAttempts(attemptA, attemptB) {
  if (!attemptA || !attemptB) {
    return { compatible: false, reason: 'Select two completed attempts to compare.', metrics: [] };
  }
  const sameRole = attemptA.role === attemptB.role;
  const sameCategory = attemptA.category === attemptB.category;
  const sameDifficulty = attemptA.difficulty === attemptB.difficulty;
  const compatible = sameRole && sameCategory;

  const allDims = Array.from(new Set([...Object.keys(attemptA.rubric), ...Object.keys(attemptB.rubric)]));
  const metrics = allDims.map((dim) => {
    const aVal = attemptA.rubric[dim] ?? null;
    const bVal = attemptB.rubric[dim] ?? null;
    const diff = aVal !== null && bVal !== null ? bVal - aVal : null;
    const status = diff === null ? 'unavailable' : diff > 0 ? 'improved' : diff < 0 ? 'declined' : 'stable';
    return { dimension: dim, earlier: aVal, later: bVal, diff, status };
  });

  let warning = null;
  if (!sameRole || !sameCategory || !sameDifficulty) {
    const diffs = [];
    if (!sameRole) diffs.push(`role (${attemptA.role} vs ${attemptB.role})`);
    if (!sameCategory) diffs.push(`category (${attemptA.category} vs ${attemptB.category})`);
    if (!sameDifficulty) diffs.push(`difficulty (${attemptA.difficulty} vs ${attemptB.difficulty})`);
    warning = `Note: These attempts differ in ${diffs.join(', ')}. Treat cross-context comparisons with caution.`;
  }

  return {
    compatible,
    warning,
    overallDiff: attemptB.overallScore - attemptA.overallScore,
    metrics,
  };
}

export function computeGroupBreakdowns(matched) {
  const byRoleMap = new Map();
  const byDifficultyMap = new Map();

  for (const iv of matched) {
    if (!byRoleMap.has(iv.role)) byRoleMap.set(iv.role, []);
    byRoleMap.get(iv.role).push(iv.overallScore);

    if (!byDifficultyMap.has(iv.difficulty)) byDifficultyMap.set(iv.difficulty, []);
    byDifficultyMap.get(iv.difficulty).push(iv.overallScore);
  }

  const toSummary = (map) =>
    Array.from(map.entries()).map(([label, scores]) => ({
      label,
      count: scores.length,
      avgScore: Math.round(scores.reduce((a, b) => a + b, 0) / scores.length),
    }));

  return {
    byRole: toSummary(byRoleMap),
    byDifficulty: toSummary(byDifficultyMap),
  };
}

export function collectQuestionBreakdown(matched) {
  const rows = [];
  for (const iv of matched) {
    for (const q of iv.questions || []) {
      rows.push({
        interviewId: iv.id,
        date: q.date || iv.date,
        role: iv.role,
        question: q.question,
        topic: q.topic,
        score: q.score,
        feedback: q.feedback,
      });
    }
  }
  return rows;
}

export function analyzeStrengthsAndWeaknesses(matched) {
  const dimSeries = {};
  for (const iv of matched) {
    for (const [dim, val] of Object.entries(iv.rubric)) {
      if (!dimSeries[dim]) dimSeries[dim] = [];
      dimSeries[dim].push(val);
    }
  }

  const strengths = [];
  const weaknesses = [];
  const improving = [];
  const declining = [];

  for (const [dim, scores] of Object.entries(dimSeries)) {
    const avg = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
    if (scores.length >= 2 && avg >= 75) {
      strengths.push({ dimension: dim, avg, count: scores.length, evidence: `Averaged ${avg}% across ${scores.length} interviews.` });
    }
    if (scores.length >= 2 && avg < 65) {
      weaknesses.push({ dimension: dim, avg, count: scores.length, evidence: `Averaged ${avg}% across ${scores.length} interviews.` });
    }
    if (scores.length >= 2) {
      const diff = scores[scores.length - 1] - scores[0];
      if (diff >= 5) {
        improving.push({ dimension: dim, diff, evidence: `Improved by +${diff} pts (${scores[0]}% → ${scores[scores.length - 1]}%).` });
      } else if (diff <= -5) {
        declining.push({ dimension: dim, diff, evidence: `Declined by ${diff} pts (${scores[0]}% → ${scores[scores.length - 1]}%).` });
      }
    }
  }

  return { strengths, weaknesses, improving, declining };
}

export function generateRecommendations(matched, insights) {
  if (!matched.length) return [];
  const recs = [];

  for (const w of insights.weaknesses) {
    recs.push({
      title: `Strengthen ${w.dimension}`,
      reason: w.evidence,
      actionLabel: 'Practice & Learn',
      actionTab: 'practice_learn',
    });
  }
  for (const d of insights.declining) {
    recs.push({
      title: `Stabilize ${d.dimension}`,
      reason: d.evidence,
      actionLabel: 'Start Targeted Interview',
      actionTab: 'start_interview',
    });
  }
  if (!recs.length && insights.strengths.length) {
    recs.push({
      title: `Maintain ${insights.strengths[0].dimension}`,
      reason: insights.strengths[0].evidence,
      actionLabel: 'Try Next Difficulty',
      actionTab: 'start_interview',
    });
  }
  return recs;
}

function renderRadarSvg(metrics) {
  const valid = metrics.filter((m) => m.earlier !== null && m.later !== null);
  if (valid.length < 3) {
    return `<p class="mp-muted">At least 3 shared rubric dimensions are required for a radar comparison.</p>`;
  }
  const cx = 140;
  const cy = 140;
  const r = 100;
  const n = valid.length;
  const point = (idx, val) => {
    const angle = (Math.PI * 2 * idx) / n - Math.PI / 2;
    const dist = (Math.max(0, Math.min(100, val)) / 100) * r;
    return `${(cx + dist * Math.cos(angle)).toFixed(1)},${(cy + dist * Math.sin(angle)).toFixed(1)}`;
  };
  const polyA = valid.map((m, i) => point(i, m.earlier)).join(' ');
  const polyB = valid.map((m, i) => point(i, m.later)).join(' ');
  const labels = valid.map((m, i) => {
    const angle = (Math.PI * 2 * i) / n - Math.PI / 2;
    const lx = cx + (r + 18) * Math.cos(angle);
    const ly = cy + (r + 18) * Math.sin(angle);
    return `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="middle" font-size="10" fill="var(--text-muted)">${escapeHtml(m.dimension)}</text>`;
  }).join('');

  return `
    <svg viewBox="0 0 280 280" class="mp-radar-svg" role="img" aria-label="Rubric Radar Comparison">
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--border-subtle)" />
      <circle cx="${cx}" cy="${cy}" r="${r * 0.5}" fill="none" stroke="var(--border-subtle)" stroke-dasharray="3 3" />
      <polygon points="${polyA}" fill="rgba(148,163,184,0.22)" stroke="#94a3b8" stroke-width="2" />
      <polygon points="${polyB}" fill="rgba(56,189,248,0.25)" stroke="#38bdf8" stroke-width="2" />
      ${labels}
    </svg>
  `;
}

function renderGroupedBarSvg(metrics) {
  const valid = metrics.filter((m) => m.earlier !== null && m.later !== null);
  if (!valid.length) {
    return `<p class="mp-muted">No shared rubric dimensions with scores in both attempts.</p>`;
  }
  const barH = 14;
  const rowH = 44;
  const labelW = 145;
  const maxBarW = 150;
  const height = valid.length * rowH + 34;

  const rows = valid.map((m, idx) => {
    const y = idx * rowH + 26;
    const wA = Math.max(0, Math.min(100, m.earlier)) * (maxBarW / 100);
    const wB = Math.max(0, Math.min(100, m.later)) * (maxBarW / 100);
    return `
      <text x="0" y="${y + 12}" font-size="11" fill="var(--text-main)">${escapeHtml(m.dimension.slice(0, 20))}</text>
      <rect x="${labelW}" y="${y}" width="${wA.toFixed(1)}" height="${barH}" rx="3" fill="#94a3b8" />
      <text x="${labelW + wA + 5}" y="${y + 11}" font-size="10" fill="var(--text-muted)">${m.earlier}</text>
      <rect x="${labelW}" y="${y + barH + 3}" width="${wB.toFixed(1)}" height="${barH}" rx="3" fill="#38bdf8" />
      <text x="${labelW + wB + 5}" y="${y + barH + 14}" font-size="10" fill="var(--text-main)">${m.later}</text>
    `;
  }).join('');

  return `
    <div class="mp-bar-wrap">
      <div class="mp-bar-legend">
        <span><i class="mp-dot-a"></i> Earlier</span>
        <span><i class="mp-dot-b"></i> Later</span>
      </div>
      <svg viewBox="0 0 340 ${height}" class="mp-bar-svg" role="img" aria-label="Grouped Rubric Bar Chart">
        ${rows}
      </svg>
    </div>
  `;
}

export function mountMyProgress(container, user, { onNavigate } = {}) {
  if (!container) return;

  const allInterviews = normalizeInterviews(interviewStore.getUserInterviews(user?.id));
  const state = {
    category: 'All',
    role: 'All',
    difficulty: 'All',
    period: 'all',
    attemptAId: null,
    attemptBId: null,
  };

  function render() {
    const matched = filterInterviews(allInterviews, state);
    const kpis = computeOverviewKPIs(matched);
    const insights = analyzeStrengthsAndWeaknesses(matched);
    const recs = generateRecommendations(matched, insights);
    const breakdowns = computeGroupBreakdowns(matched);
    const questionRows = collectQuestionBreakdown(matched);

    if (matched.length >= 2) {
      if (!state.attemptAId || !matched.some((m) => m.id === state.attemptAId)) {
        state.attemptAId = matched[0].id;
      }
      if (!state.attemptBId || !matched.some((m) => m.id === state.attemptBId)) {
        state.attemptBId = matched[matched.length - 1].id;
      }
    }

    const attemptA = matched.find((m) => m.id === state.attemptAId) || null;
    const attemptB = matched.find((m) => m.id === state.attemptBId) || null;
    const comparison = compareAttempts(attemptA, attemptB);

    const categories = ['All', ...Array.from(new Set(allInterviews.map((i) => i.category)))];
    const roles = ['All', ...Array.from(new Set([...CANONICAL_TRACKS, ...allInterviews.map((i) => i.role)]))];
    const difficulties = ['All', 'Easy', 'Medium', 'Hard'];

    container.innerHTML = `
      <div class="mp-container fade-in" data-testid="my-progress-view">
        <div class="mp-header">
          <div>
            <h2 class="mp-title">Interview Performance Analytics</h2>
            <p class="mp-subtitle">Filter completed non-demo interviews to track rubric mastery, compare attempts, and inspect evidence-based insights.</p>
          </div>
          <span class="badge badge-cyan" id="mp-match-count">${matched.length} matching ${matched.length === 1 ? 'interview' : 'interviews'}</span>
        </div>

        <!-- Filter Bar -->
        <section class="glass-card mp-filter-bar">
          <div class="mp-filter-group">
            <label for="mp-filter-category">Category</label>
            <select id="mp-filter-category" class="input-select">
              ${categories.map((c) => `<option value="${escapeHtml(c)}" ${state.category === c ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
            </select>
          </div>
          <div class="mp-filter-group">
            <label for="mp-filter-role">Career Track</label>
            <select id="mp-filter-role" class="input-select">
              ${roles.map((r) => `<option value="${escapeHtml(r)}" ${state.role === r ? 'selected' : ''}>${escapeHtml(r)}</option>`).join('')}
            </select>
          </div>
          <div class="mp-filter-group">
            <label for="mp-filter-difficulty">Difficulty</label>
            <select id="mp-filter-difficulty" class="input-select">
              ${difficulties.map((d) => `<option value="${escapeHtml(d)}" ${state.difficulty === d ? 'selected' : ''}>${escapeHtml(d)}</option>`).join('')}
            </select>
          </div>
          <div class="mp-filter-group">
            <label for="mp-filter-period">Period</label>
            <select id="mp-filter-period" class="input-select">
              <option value="all" ${state.period === 'all' ? 'selected' : ''}>All Attempts</option>
              <option value="last_3" ${state.period === 'last_3' ? 'selected' : ''}>Last 3 Attempts</option>
              <option value="last_5" ${state.period === 'last_5' ? 'selected' : ''}>Last 5 Attempts</option>
              <option value="last_10" ${state.period === 'last_10' ? 'selected' : ''}>Last 10 Attempts</option>
            </select>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="mp-reset-filters">Reset Filters</button>
        </section>

        ${matched.length === 0 ? `
          <section class="glass-card mp-empty-state" id="mp-empty-state">
            <h3>No Completed Interviews Match Your Filters</h3>
            <p class="mp-muted">Try broadening your category, career track, or difficulty filters, or complete a new mock interview.</p>
          </section>
        ` : `
          <!-- KPI Overview -->
          <section class="mp-kpi-grid">
            <div class="glass-card mp-kpi-card">
              <span class="mp-kpi-label">Completed Attempts</span>
              <strong class="mp-kpi-value">${kpis.count}</strong>
            </div>
            <div class="glass-card mp-kpi-card">
              <span class="mp-kpi-label">Average Score</span>
              <strong class="mp-kpi-value">${kpis.avgScore}%</strong>
            </div>
            <div class="glass-card mp-kpi-card">
              <span class="mp-kpi-label">Latest Score</span>
              <strong class="mp-kpi-value">${kpis.latestScore}%</strong>
            </div>
            <div class="glass-card mp-kpi-card">
              <span class="mp-kpi-label">Period Change</span>
              <strong class="mp-kpi-value">${kpis.delta === null ? 'N/A' : `${kpis.delta >= 0 ? '+' : ''}${kpis.delta} pts`}</strong>
            </div>
          </section>

          <!-- Attempt Comparison -->
          ${matched.length >= 2 ? `
            <section class="glass-card mp-section">
              <div class="mp-section-header">
                <h3>Attempt Comparison</h3>
                <div class="mp-compare-selectors">
                  <select id="mp-compare-a" class="input-select">
                    ${matched.map((m, idx) => `<option value="${escapeHtml(m.id)}" ${m.id === state.attemptAId ? 'selected' : ''}>Attempt ${idx + 1}: ${escapeHtml(m.role)} (${m.overallScore}%)</option>`).join('')}
                  </select>
                  <span>vs</span>
                  <select id="mp-compare-b" class="input-select">
                    ${matched.map((m, idx) => `<option value="${escapeHtml(m.id)}" ${m.id === state.attemptBId ? 'selected' : ''}>Attempt ${idx + 1}: ${escapeHtml(m.role)} (${m.overallScore}%)</option>`).join('')}
                  </select>
                </div>
              </div>
              ${comparison.warning ? `<p class="mp-warning">${escapeHtml(comparison.warning)}</p>` : ''}
              <div class="mp-compare-grid">
                <div class="mp-radar-wrap">${renderRadarSvg(comparison.metrics)}</div>
                <div class="mp-bar-chart-wrap">${renderGroupedBarSvg(comparison.metrics)}</div>
                <div class="mp-metrics-table">
                  ${comparison.metrics.length ? comparison.metrics.map((m) => `
                    <div class="mp-metric-row">
                      <span>${escapeHtml(m.dimension)}</span>
                      <span>${m.earlier ?? 'N/A'} → ${m.later ?? 'N/A'}</span>
                      <span class="mp-delta mp-delta-${m.status}">${m.diff === null ? 'N/A' : `${m.diff > 0 ? '+' : ''}${m.diff} pts`}</span>
                    </div>
                  `).join('') : `<p class="mp-muted">No rubric dimension scores recorded for these attempts.</p>`}
                </div>
              </div>
            </section>
          ` : ''}

          <!-- Strengths, Weaknesses & Recommendations -->
          <section class="mp-insights-grid">
            <div class="glass-card mp-section">
              <h3>Strengths &amp; Improvement Areas</h3>
              ${insights.strengths.map((s) => `<div class="mp-insight-item"><strong>Strength: ${escapeHtml(s.dimension)}</strong> — ${escapeHtml(s.evidence)}</div>`).join('')}
              ${insights.weaknesses.map((w) => `<div class="mp-insight-item"><strong>Focus: ${escapeHtml(w.dimension)}</strong> — ${escapeHtml(w.evidence)}</div>`).join('')}
              ${!insights.strengths.length && !insights.weaknesses.length ? `<p class="mp-muted">Complete at least 2 compatible interviews with rubric scores to identify recurring patterns.</p>` : ''}
            </div>
            <div class="glass-card mp-section">
              <h3>Evidence-Based Next Steps</h3>
              ${recs.map((r) => `
                <div class="mp-rec-item">
                  <div><strong>${escapeHtml(r.title)}</strong><p class="mp-muted">${escapeHtml(r.reason)}</p></div>
                  <button type="button" class="btn btn-secondary btn-sm mp-rec-action" data-tab="${escapeHtml(r.actionTab)}">${escapeHtml(r.actionLabel)}</button>
                </div>
              `).join('') || `<p class="mp-muted">Complete more interviews to unlock targeted recommendations.</p>`}
            </div>
          </section>

          <!-- Role-wise & Difficulty-wise Breakdowns -->
          <section class="mp-insights-grid">
            <div class="glass-card mp-section">
              <h3>Performance by Career Track</h3>
              ${breakdowns.byRole.map((b) => `
                <div class="mp-metric-row">
                  <span>${escapeHtml(b.label)} (${b.count} ${b.count === 1 ? 'attempt' : 'attempts'})</span>
                  <strong>${b.avgScore}% avg</strong>
                </div>
              `).join('')}
            </div>
            <div class="glass-card mp-section">
              <h3>Performance by Difficulty</h3>
              ${breakdowns.byDifficulty.map((b) => `
                <div class="mp-metric-row">
                  <span>${escapeHtml(b.label)} (${b.count} ${b.count === 1 ? 'attempt' : 'attempts'})</span>
                  <strong>${b.avgScore}% avg</strong>
                </div>
              `).join('')}
            </div>
          </section>

          <!-- Question-Level Performance -->
          <section class="glass-card mp-section">
            <h3>Question-Level Performance</h3>
            ${questionRows.length ? `
              <div class="mp-question-list">
                ${questionRows.map((q) => `
                  <div class="mp-question-row">
                    <div class="mp-question-meta">
                      <span class="badge badge-cyan">${escapeHtml(q.topic)}</span>
                      <span class="mp-muted">${escapeHtml(q.role)}</span>
                      <strong>${q.score !== null ? `${q.score}%` : 'Score N/A'}</strong>
                    </div>
                    <div class="mp-question-text">${escapeHtml(q.question)}</div>
                    <div class="mp-muted">${escapeHtml(q.feedback || 'No feedback recorded.')}</div>
                  </div>
                `).join('')}
              </div>
            ` : `<p class="mp-muted">No question-level evaluations recorded for the selected interviews.</p>`}
          </section>
        `}
      </div>
    `;

    container.querySelector('#mp-filter-category')?.addEventListener('change', (e) => { state.category = e.target.value; render(); });
    container.querySelector('#mp-filter-role')?.addEventListener('change', (e) => { state.role = e.target.value; render(); });
    container.querySelector('#mp-filter-difficulty')?.addEventListener('change', (e) => { state.difficulty = e.target.value; render(); });
    container.querySelector('#mp-filter-period')?.addEventListener('change', (e) => { state.period = e.target.value; render(); });
    container.querySelector('#mp-reset-filters')?.addEventListener('click', () => {
      state.category = 'All'; state.role = 'All'; state.difficulty = 'All'; state.period = 'all'; render();
    });
    container.querySelector('#mp-compare-a')?.addEventListener('change', (e) => { state.attemptAId = e.target.value; render(); });
    container.querySelector('#mp-compare-b')?.addEventListener('change', (e) => { state.attemptBId = e.target.value; render(); });
    container.querySelectorAll('.mp-rec-action').forEach((btn) => {
      btn.addEventListener('click', () => onNavigate && onNavigate(btn.dataset.tab));
    });
  }

  render();
}
