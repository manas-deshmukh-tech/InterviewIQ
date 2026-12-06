/**
 * Dashboard Analytics Data Layer
 *
 * Handles:
 * - Authenticated retrieval from GET /api/dashboard/analytics
 * - Strict user-scoped in-memory caching & invalidation on logout/account switch
 * - Safe client-side fallback computation (excluding demo/incomplete/corrupt rows)
 *   when backend is temporarily offline, without fabricating missing metrics.
 */

const VALID_RANGES = new Set(['all', '30d', '90d']);
const INCOMPLETE_STATUSES = new Set([
  'incomplete',
  'abandoned',
  'in_progress',
  'in-progress',
  'cancelled',
  'canceled',
  'aborted',
  'failed',
  'pending',
  'draft',
  'started',
  'partial'
]);

const INTRO_PATTERNS = [
  'tell me about yourself',
  'introduce yourself',
  'self-introduction',
  'self introduction',
  'walk me through your background'
];

const RUBRIC_META = {
  correctness: {
    label: 'Correctness',
    weightPct: 40,
    measures: 'Technical accuracy, alignment with expected concepts, and conceptual validity.',
    strengthText: 'Strong technical correctness across answers',
    weaknessText: 'Technical correctness needs reinforcement',
    suggestion: 'Review core definitions and key engineering trade-offs for missed concepts before your next round.',
    practiceModuleIdx: 1,
    practiceModuleTitle: 'Technical Problem Articulation'
  },
  depth: {
    label: 'Depth',
    weightPct: 25,
    measures: 'Conceptual thoroughness, internal mechanics, complexity reasoning, and edge-case analysis.',
    strengthText: 'Strong conceptual and architectural depth',
    weaknessText: 'Answers stay too high-level in conceptual depth',
    suggestion: 'Explain underlying runtime mechanisms, bottlenecks, and trade-offs rather than stopping at definitions.',
    practiceModuleIdx: 2,
    practiceModuleTitle: 'System Design & Scalability'
  },
  clarity: {
    label: 'Clarity',
    weightPct: 15,
    measures: 'Structured articulation, coherent flow, controlled speaking cadence, and low filler-word usage.',
    strengthText: 'Clear and well-structured communication',
    weaknessText: 'Communication clarity and structure can be sharpened',
    suggestion: 'Structure responses in short signposted points and reduce filler phrases while keeping a steady cadence.',
    practiceModuleIdx: 3,
    practiceModuleTitle: 'Verbal Delivery & Cadence'
  },
  examples: {
    label: 'Examples',
    weightPct: 20,
    measures: 'Practical application via real project citations, STAR structure, and measurable outcomes.',
    strengthText: 'Effective use of practical examples & evidence',
    weaknessText: 'Lack of concrete project examples or measurable impact',
    suggestion: 'Anchor explanations with real projects using the STAR framework and cite measurable results where possible.',
    practiceModuleIdx: 0,
    practiceModuleTitle: 'STAR Behavioral Framework'
  }
};

// User-scoped in-memory cache: key = `${userId}::${range}`
const analyticsCache = new Map();

export function clearDashboardAnalyticsCache(userId = null) {
  if (!userId) {
    analyticsCache.clear();
    return;
  }
  const prefix = `${userId}::`;
  for (const key of Array.from(analyticsCache.keys())) {
    if (key.startsWith(prefix)) {
      analyticsCache.delete(key);
    }
  }
}

function getSafeStorageItem(key) {
  if (typeof localStorage === 'undefined') return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function isValidScoreNumber(val, min = 0, max = 100) {
  if (val === null || val === undefined || typeof val === 'boolean' || val === '') return null;
  const num = Number(val);
  if (!Number.isFinite(num) || num < min || num > max) return null;
  return num;
}

function resolveSessionScore(raw, report) {
  const candidates = [report?.overallScore, raw?.overall_score, report?.overall_score, raw?.overallScore];
  for (const c of candidates) {
    const n = isValidScoreNumber(c);
    if (n !== null) return Math.round(n);
  }
  return null;
}

function normalizeDifficulty(levelStr) {
  const raw = String(levelStr || '').trim();
  if (!raw) return 'Mid Level';
  const lower = raw.toLowerCase();
  if (lower.includes('fresher') || lower.includes('entry') || lower.includes('junior') || lower.includes('intern')) {
    return 'Fresher / Entry';
  }
  if (lower.includes('staff') || lower.includes('principal') || lower.includes('architect')) {
    return 'Staff / Architect';
  }
  if (lower.includes('senior') || lower.includes('lead')) {
    return 'Senior';
  }
  if (lower.includes('mid') || lower.includes('intermediate')) {
    return 'Mid Level';
  }
  return raw;
}

function parseTimestamp(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return null;
  const ms = Date.parse(dateStr.trim());
  return Number.isNaN(ms) ? null : ms;
}

function isAnswerAttempted(ans) {
  if (!ans || typeof ans !== 'object') return false;
  const text = String(ans.answerText ?? ans.text ?? '').trim();
  return Boolean(text && text !== '(No answer submitted / Unattempted)');
}

function isSelfIntroAnswer(ans) {
  if (!ans || typeof ans !== 'object') return false;
  if (ans.isValidIntro === true || ans.evaluation?.isValidIntro === true) return true;
  const q = String(ans.question || ans.questionText || '').toLowerCase();
  return INTRO_PATTERNS.some(pat => q.includes(pat));
}

function mapTopicToPracticeModule(topic, role = '') {
  const combined = `${topic} ${role}`.toLowerCase();
  if (/(star|behavior|conflict|team|story|example)/.test(combined)) return [0, 'STAR Behavioral Framework'];
  if (/(system design|scalab|microserv|caching|cache|distribut|architecture|database|index|sql)/.test(combined)) {
    return [2, 'System Design & Scalability'];
  }
  if (/(clarity|verbal|cadence|pace|filler|communication|delivery)/.test(combined)) {
    return [3, 'Verbal Delivery & Cadence'];
  }
  if (/(hr|cultural|fresher|intro|leadership|career|salary)/.test(combined)) {
    return [5, 'Executive & Cultural Fit (HR)'];
  }
  return [1, 'Technical Problem Articulation'];
}

/**
 * Pure local fallback calculator matching the Python backend analytics rules.
 * Used only when backend API cannot be reached (offline/unit testing).
 */
export function computeLocalDashboardAnalytics({
  sessions = [],
  user = {},
  dateRange = 'all',
  nowMs = Date.now()
} = {}) {
  const cleanRange = VALID_RANGES.has(String(dateRange || 'all').toLowerCase())
    ? String(dateRange || 'all').toLowerCase()
    : 'all';

  const cutoffMs = cleanRange === '30d'
    ? nowMs - 30 * 86400000
    : (cleanRange === '90d' ? nowMs - 90 * 86400000 : null);

  const userId = String(user?.id || '').trim();
  const completed = [];
  let incompleteExcludedCount = 0;

  for (const raw of (sessions || [])) {
    if (!raw || typeof raw !== 'object') continue;
    const recUid = String(raw.userId || raw.user_id || '').trim();
    if (userId && recUid && recUid !== userId) continue;

    const reportObj = (raw.report && typeof raw.report === 'object') ? raw.report : {};
    const nestedReport = (reportObj.report && typeof reportObj.report === 'object') ? reportObj.report : {};
    const report = { ...nestedReport, ...reportObj };

    if (raw.isDemo === true || report.isDemo === true) continue;

    const statusRaw = String(report.status || raw.status || '').trim();
    const statusLower = statusRaw.toLowerCase();
    if (INCOMPLETE_STATUSES.has(statusLower)) {
      incompleteExcludedCount++;
      continue;
    }

    const score = resolveSessionScore(raw, report);
    const hasLegacyContent = (Array.isArray(report.answers) && report.answers.length > 0) ||
      (report.metrics && typeof report.metrics === 'object' && Object.keys(report.metrics).length > 0);
    const isCompleted = statusLower === 'completed' || (!statusLower && score !== null && hasLegacyContent);
    if (!isCompleted) {
      if (score === null || statusRaw) incompleteExcludedCount++;
      continue;
    }

    const dateStr = raw.created_at || raw.date || report.date || report.created_at || null;
    const ts = parseTimestamp(dateStr);

    const roleRaw = raw.role || report.role || 'Software Developer';
    const customRole = report.customRoleTitle || raw.customRoleTitle || '';
    const displayRole = (String(roleRaw).toLowerCase().startsWith('other') && customRole.trim())
      ? customRole.trim()
      : String(roleRaw).trim();
    const level = normalizeDifficulty(raw.level || report.level);
    const durationVal = isValidScoreNumber(raw.timerMinutes ?? report.timerMinutes ?? report.durationMinutes, 1, 240);
    const durationMinutes = durationVal !== null ? Math.round(durationVal) : null;

    const answers = Array.isArray(report.answers) ? report.answers : (Array.isArray(raw.answers) ? raw.answers : []);
    let questionsAnswered = null;
    if (answers.length > 0) {
      questionsAnswered = answers.filter(isAnswerAttempted).length;
    } else {
      const qCnt = isValidScoreNumber(raw.questionsCount ?? report.questionsCount, 0, 200);
      if (qCnt !== null && score !== null) questionsAnswered = Math.round(qCnt);
    }

    const attemptNum = isValidScoreNumber(raw.attempt_number ?? raw.attemptNumber ?? report.attemptNumber, 1, 500) || 1;
    const metrics = (raw.metrics && typeof raw.metrics === 'object')
      ? raw.metrics
      : (report.metrics && typeof report.metrics === 'object' ? report.metrics : {});

    completed.push({
      id: String(raw.id || report.id || ''),
      title: String(raw.title || report.title || `${displayRole} Interview`),
      role: displayRole,
      category: String(raw.category || report.category || displayRole),
      level,
      durationMinutes,
      score,
      date: ts !== null ? new Date(ts).toISOString() : dateStr,
      ts,
      attemptNumber: Math.round(attemptNum),
      status: statusRaw || 'Completed',
      questionsAnswered,
      questionsTotal: answers.length || (questionsAnswered || 0),
      answers,
      metrics,
      report
    });
  }

  const totalAllTimeCompleted = completed.length;
  const filtered = cutoffMs !== null
    ? completed.filter(c => c.ts !== null && c.ts >= cutoffMs)
    : [...completed];

  filtered.sort((a, b) => ((a.ts ?? 0) - (b.ts ?? 0)) || (a.attemptNumber - b.attemptNumber) || a.id.localeCompare(b.id));

  const totalCompleted = filtered.length;
  const state = totalCompleted === 0 ? 'empty' : (totalCompleted === 1 ? 'single' : 'multi');
  const scored = filtered.filter(c => c.score !== null);
  const scores = scored.map(c => c.score);

  const averageScore = scores.length > 0 ? Number((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1)) : null;
  const highestScore = scores.length > 0 ? Math.max(...scores) : null;
  const latestScore = scored.length > 0 ? scored[scored.length - 1].score : null;
  const latestInterviewDate = filtered.length > 0 ? filtered[filtered.length - 1].date : null;

  let trendDelta = null;
  let deltaFromPrevious = null;
  let trendDirection = 'insufficient_data';
  if (scored.length >= 2) {
    trendDelta = Number((scored[scored.length - 1].score - scored[0].score).toFixed(1));
    deltaFromPrevious = Number((scored[scored.length - 1].score - scored[scored.length - 2].score).toFixed(1));
    trendDirection = trendDelta >= 3 ? 'improving' : (trendDelta <= -3 ? 'declining' : 'consistent');
  }

  const qaList = filtered.map(c => c.questionsAnswered).filter(v => v !== null);
  const questionsAnswered = qaList.length > 0 ? qaList.reduce((a, b) => a + b, 0) : null;
  const questionsTotal = filtered.reduce((a, b) => a + b.questionsTotal, 0);

  const trend = scored.map((c, idx) => ({
    index: idx + 1,
    id: c.id,
    date: c.date,
    role: c.role,
    level: c.level,
    score: c.score,
    durationMinutes: c.durationMinutes,
    questionsAnswered: c.questionsAnswered,
    attemptNumber: c.attemptNumber,
    status: c.status
  }));

  const dimBuckets = { correctness: [], depth: [], clarity: [], examples: [] };
  const selfIntroScores = [];
  let evaluatedAnswerCount = 0;
  let sessionFallbackCount = 0;

  for (const rec of filtered) {
    let hadAnswerDims = false;
    for (const ans of rec.answers) {
      if (!isAnswerAttempted(ans)) continue;
      if (isSelfIntroAnswer(ans)) {
        const sIntro = isValidScoreNumber(ans.evaluation?.overallScore);
        if (sIntro !== null) selfIntroScores.push(sIntro);
        continue;
      }
      const em = ans.evaluation?.metrics || {};
      const er = ans.evaluation?.explainableRubric || {};
      const dims = {};
      let foundAny = false;
      for (const dk of ['correctness', 'depth', 'clarity', 'examples']) {
        const v = isValidScoreNumber(em[dk]) ?? isValidScoreNumber(er[dk]?.score);
        if (v !== null) {
          dims[dk] = v;
          foundAny = true;
        }
      }
      if (foundAny) {
        hadAnswerDims = true;
        evaluatedAnswerCount++;
        for (const [dk, dv] of Object.entries(dims)) {
          dimBuckets[dk].push(dv);
        }
      }
    }
    if (!hadAnswerDims && rec.metrics) {
      const cand = {};
      let hasAny = false;
      let allZero = true;
      for (const dk of ['correctness', 'depth', 'clarity', 'examples']) {
        const v = isValidScoreNumber(rec.metrics[dk]);
        if (v !== null) {
          cand[dk] = v;
          hasAny = true;
          if (v !== 0) allZero = false;
        }
      }
      if (hasAny && (!allZero || rec.score === 0)) {
        sessionFallbackCount++;
        for (const [dk, dv] of Object.entries(cand)) {
          dimBuckets[dk].push(dv);
        }
      }
    }
  }

  let anyDimensionAvailable = false;
  const dimensions = ['correctness', 'depth', 'clarity', 'examples'].map(dk => {
    const vals = dimBuckets[dk];
    const meta = RUBRIC_META[dk];
    if (vals.length > 0) {
      anyDimensionAvailable = true;
      const dAvg = Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1));
      const band = dAvg >= 80 ? 'Strong' : (dAvg >= 70 ? 'Proficient' : (dAvg >= 55 ? 'Developing' : 'Needs Focus'));
      return {
        key: dk,
        label: meta.label,
        weightPct: meta.weightPct,
        score: dAvg,
        band,
        sampleCount: vals.length,
        measures: meta.measures
      };
    }
    return {
      key: dk,
      label: meta.label,
      weightPct: meta.weightPct,
      score: null,
      band: 'Unavailable',
      sampleCount: 0,
      measures: meta.measures
    };
  });

  let limitationNote = null;
  if (totalCompleted > 0 && !anyDimensionAvailable) {
    limitationNote = 'Dimension-level rubric scores (Correctness, Depth, Clarity, Examples) are unavailable on these saved interview records.';
  } else if (selfIntroScores.length > 0 && evaluatedAnswerCount === 0 && sessionFallbackCount === 0) {
    limitationNote = 'Self-introduction responses are scored with InterviewIQ\'s dedicated 4-pillar introduction rubric and reported separately.';
  }

  const rubricBreakdown = {
    available: anyDimensionAvailable,
    evaluatedAnswerCount,
    sessionFallbackCount,
    selfIntroSeparateCount: selfIntroScores.length,
    selfIntroAverageScore: selfIntroScores.length > 0
      ? Number((selfIntroScores.reduce((a, b) => a + b, 0) / selfIntroScores.length).toFixed(1))
      : null,
    limitationNote,
    dimensions
  };

  const roleMap = new Map();
  const diffMap = new Map();
  for (const rec of filtered) {
    if (!roleMap.has(rec.role)) roleMap.set(rec.role, []);
    roleMap.get(rec.role).push(rec);
    if (!diffMap.has(rec.level)) diffMap.set(rec.level, []);
    diffMap.get(rec.level).push(rec);
  }

  const rolePerformance = Array.from(roleMap.entries()).map(([roleName, items]) => {
    const rScores = items.map(i => i.score).filter(s => s !== null);
    return {
      role: roleName,
      category: items[items.length - 1].category,
      completedCount: items.length,
      averageScore: rScores.length > 0 ? Number((rScores.reduce((a, b) => a + b, 0) / rScores.length).toFixed(1)) : null,
      bestScore: rScores.length > 0 ? Math.max(...rScores) : null,
      latestScore: rScores.length > 0 ? rScores[rScores.length - 1] : null,
      latestDate: items[items.length - 1].date
    };
  }).sort((a, b) => (b.completedCount - a.completedCount) || ((b.averageScore || 0) - (a.averageScore || 0)));

  const diffOrder = { 'Fresher / Entry': 0, 'Mid Level': 1, 'Senior': 2, 'Staff / Architect': 3 };
  const difficultyPerformance = Array.from(diffMap.entries()).map(([lvl, items]) => {
    const dScores = items.map(i => i.score).filter(s => s !== null);
    const dAvg = dScores.length > 0 ? Number((dScores.reduce((a, b) => a + b, 0) / dScores.length).toFixed(1)) : null;
    let readinessNote = 'Complete at least 2 interviews at this level to assess readiness reliably.';
    if (dScores.length >= 2 && dAvg !== null) {
      readinessNote = dAvg >= 80
        ? 'Strong consistency at this level — ready to challenge the next difficulty tier.'
        : (dAvg >= 65
            ? 'Solid foundation; refine weak topics before stepping up difficulty.'
            : 'Build core consistency at this level before advancing.');
    }
    return {
      level: lvl,
      completedCount: items.length,
      averageScore: dAvg,
      bestScore: dScores.length > 0 ? Math.max(...dScores) : null,
      latestScore: dScores.length > 0 ? dScores[dScores.length - 1] : null,
      readinessNote
    };
  }).sort((a, b) => (diffOrder[a.level] ?? 99) - (diffOrder[b.level] ?? 99));

  const topicObs = new Map();
  for (const rec of filtered) {
    const topicsMap = {};
    const tb = rec.report?.topicBreakdown?.topics;
    if (tb && typeof tb === 'object') {
      for (const [k, v] of Object.entries(tb)) {
        const s = isValidScoreNumber(v?.averageScore);
        if (s !== null) topicsMap[k] = s;
      }
    } else if (rec.report?.topicScores && typeof rec.report.topicScores === 'object') {
      for (const [k, v] of Object.entries(rec.report.topicScores)) {
        const s = isValidScoreNumber(typeof v === 'object' ? v?.averageScore : v);
        if (s !== null) topicsMap[k] = s;
      }
    }
    for (const [tName, tScore] of Object.entries(topicsMap)) {
      if (!topicObs.has(tName)) topicObs.set(tName, []);
      topicObs.get(tName).push({ score: tScore, role: rec.role });
    }
  }

  const strengths = [];
  const weaknesses = [];
  const recommendations = [];

  for (const dim of dimensions) {
    if (dim.score === null || dim.sampleCount < 2) continue;
    const meta = RUBRIC_META[dim.key];
    if (dim.score >= 75) {
      strengths.push({
        source: 'rubric',
        dimension: meta.label,
        score: dim.score,
        evidenceCount: dim.sampleCount,
        title: meta.strengthText,
        explanation: `Averaged ${dim.score}% across ${dim.sampleCount} evaluated responses.`,
        evidence: `Rubric weight ${meta.weightPct}% • Consistent performance in ${meta.label.toLowerCase()}.`,
        suggestion: 'Keep applying this strength consistently on higher difficulty tiers.'
      });
    } else if (dim.score < 68) {
      weaknesses.push({
        source: 'rubric',
        dimension: meta.label,
        score: dim.score,
        evidenceCount: dim.sampleCount,
        title: meta.weaknessText,
        explanation: `Averaged ${dim.score}% across ${dim.sampleCount} evaluated responses (below 68% target).`,
        evidence: `Evaluated across ${dim.sampleCount} answers (${meta.weightPct}% rubric weight).`,
        suggestion: meta.suggestion
      });
      recommendations.push({
        id: `rec_dim_${dim.key}`,
        priority: dim.score < 55 ? 'High' : 'Medium',
        title: `Strengthen ${meta.label} (${dim.score}% avg)`,
        reason: meta.suggestion,
        evidence: `Based on ${dim.sampleCount} evaluated responses averaging ${dim.score}% in ${meta.label}.`,
        actionLabel: `Open ${meta.practiceModuleTitle}`,
        targetTab: 'practice_learn',
        targetPracticeIdx: meta.practiceModuleIdx,
        targetRole: rolePerformance[0]?.role || null
      });
    }
  }

  for (const [tName, obs] of topicObs.entries()) {
    const tAvg = Number((obs.reduce((a, b) => a + b.score, 0) / obs.length).toFixed(1));
    const tRole = obs[obs.length - 1].role;
    const hasEvidence = obs.length >= 2 || (totalCompleted === 1 && obs.length >= 1);
    if (!hasEvidence) continue;
    const [modIdx, modTitle] = mapTopicToPracticeModule(tName, tRole);
    if (tAvg >= 78) {
      strengths.push({
        source: 'topic',
        dimension: tName,
        score: tAvg,
        evidenceCount: obs.length,
        title: `Strong command of ${tName}`,
        explanation: `Scored ${tAvg}% average across ${obs.length} ${tRole} evaluation${obs.length > 1 ? 's' : ''}.`,
        evidence: `Verified in topic-level evaluation breakdown (${obs.length}x).`,
        suggestion: `Challenge Senior or Staff-level scenarios involving ${tName}.`
      });
    } else if (tAvg < 68) {
      weaknesses.push({
        source: 'topic',
        dimension: tName,
        score: tAvg,
        evidenceCount: obs.length,
        title: `Needs improvement in ${tName}`,
        explanation: `Scored ${tAvg}% average across ${obs.length} evaluation${obs.length > 1 ? 's' : ''}.`,
        evidence: `Flagged in ${obs.length} ${tRole} topic breakdown${obs.length > 1 ? 's' : ''}.`,
        suggestion: `Practice core ${tName} concepts and retake a focused ${tRole} round.`
      });
      recommendations.push({
        id: `rec_topic_${tName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
        priority: tAvg < 50 ? 'High' : 'Medium',
        title: `Practice ${tName} (${tAvg}% avg)`,
        reason: `Your ${tRole} answers scored ${tAvg}% on ${tName}. Targeted drills will raise this topic above 70%.`,
        evidence: `Derived from ${obs.length} recorded ${tName} topic evaluation${obs.length > 1 ? 's' : ''}.`,
        actionLabel: `Open ${modTitle}`,
        targetTab: 'practice_learn',
        targetPracticeIdx: modIdx,
        targetRole: tRole
      });
    }
  }

  strengths.sort((a, b) => (b.score - a.score) || (b.evidenceCount - a.evidenceCount));
  weaknesses.sort((a, b) => (a.score - b.score) || (b.evidenceCount - a.evidenceCount));

  const recentInterviews = [...filtered].reverse().slice(0, 10).map(r => ({
    id: r.id,
    title: r.title,
    role: r.role,
    category: r.category,
    level: r.level,
    durationMinutes: r.durationMinutes,
    score: r.score,
    date: r.date,
    questionsAnswered: r.questionsAnswered,
    questionsTotal: r.questionsTotal,
    attemptNumber: r.attemptNumber,
    status: r.status
  }));

  const activeDays = Array.from(new Set(
    filtered.filter(r => r.ts !== null).map(r => new Date(r.ts).toISOString().slice(0, 10))
  )).sort();

  const consistencySummary = activeDays.length >= 2
    ? `Active across ${activeDays.length} distinct days (${activeDays[0]} to ${activeDays[activeDays.length - 1]}).`
    : (activeDays.length === 1 ? `1 active interview day recorded (${activeDays[0]}).` : null);

  return {
    success: true,
    user: {
      id: user?.id || null,
      name: user?.name || 'Candidate',
      email: user?.email || '',
      role: user?.role || 'Candidate',
      targetRole: user?.targetRole || user?.target_role || null,
      level: user?.level || null
    },
    dateRange: cleanRange,
    state,
    hasFilteredEmpty: totalAllTimeCompleted > 0 && totalCompleted === 0,
    summary: {
      totalAllTimeCompleted,
      totalCompleted,
      incompleteExcludedCount,
      averageScore,
      highestScore,
      latestScore,
      latestInterviewDate,
      trendDelta,
      deltaFromPrevious,
      trendDirection,
      questionsAnswered,
      questionsTotal
    },
    trend,
    rubricBreakdown,
    strengths: strengths.slice(0, 6),
    weaknesses: weaknesses.slice(0, 6),
    rolePerformance,
    difficultyPerformance,
    recentInterviews,
    recommendations: recommendations.slice(0, 6),
    learningProgress: {
      totalCompleted,
      questionsAnswered,
      rolesExplored: rolePerformance.length,
      activeDaysCount: activeDays.length,
      consistencySummary,
      practiceSessionsTracked: false,
      practiceSessionsNote: 'Standalone Practice & Learn module completions are not persisted separately in the database.'
    }
  };
}

/**
 * Loads dashboard analytics for the currently authenticated student.
 * Strictly checks JWT / user identity and rejects stale responses on account switch.
 */
export async function fetchDashboardAnalytics({
  user,
  dateRange = 'all',
  forceRefresh = false,
  apiBase = '/api',
  fetchImpl = (typeof fetch !== 'undefined' ? fetch.bind(globalThis) : null),
  localInterviews = null
} = {}) {
  if (!user || !user.id) {
    throw new Error('Authentication required to load performance analytics.');
  }

  const cleanRange = VALID_RANGES.has(String(dateRange || 'all').toLowerCase())
    ? String(dateRange || 'all').toLowerCase()
    : 'all';
  const cacheKey = `${user.id}::${cleanRange}`;

  if (!forceRefresh && analyticsCache.has(cacheKey)) {
    return { data: analyticsCache.get(cacheKey), source: 'cache' };
  }

  const token = getSafeStorageItem('ai_interview_token');

  if (token && fetchImpl) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 6000) : null;
    try {
      const res = await fetchImpl(`${apiBase}/dashboard/analytics?range=${encodeURIComponent(cleanRange)}`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        signal: controller ? controller.signal : undefined
      });
      if (timeoutId) clearTimeout(timeoutId);

      if (res.ok) {
        const json = await res.json();
        if (json && json.success) {
          // Verify response belongs to active user (defend against stale responses)
          if (json.user?.id && String(json.user.id) !== String(user.id)) {
            throw new Error('Session changed while loading analytics. Please retry.');
          }
          analyticsCache.set(cacheKey, json);
          return { data: json, source: 'api' };
        }
      }

      if (res.status === 401 || res.status === 403) {
        throw new Error('Your session expired. Please sign in again.');
      }

      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson.detail || `Failed to load analytics (HTTP ${res.status}).`);
    } catch (err) {
      if (timeoutId) clearTimeout(timeoutId);
      const isNetworkFailure = err && (
        err.name === 'AbortError' ||
        err.name === 'TypeError' ||
        err.message === 'Load failed' ||
        (err.message && (err.message.includes('fetch') || err.message.includes('NetworkError')))
      );
      if (!isNetworkFailure) {
        throw err;
      }
      // Fallback ONLY on offline/network errors when local cache is passed explicitly or stored
      if (Array.isArray(localInterviews)) {
        const localComputed = computeLocalDashboardAnalytics({
          sessions: localInterviews,
          user,
          dateRange: cleanRange
        });
        analyticsCache.set(cacheKey, localComputed);
        return { data: localComputed, source: 'offline_fallback' };
      }
      throw new Error('Unable to reach the InterviewIQ analytics service. Check your connection and retry.');
    }
  }

  // Local/unauthenticated-backend fallback (e.g., offline seeded test mode)
  if (Array.isArray(localInterviews)) {
    const localComputed = computeLocalDashboardAnalytics({
      sessions: localInterviews,
      user,
      dateRange: cleanRange
    });
    analyticsCache.set(cacheKey, localComputed);
    return { data: localComputed, source: 'local' };
  }

  throw new Error('Sign-in token unavailable. Please sign out and sign in again to load your analytics.');
}
