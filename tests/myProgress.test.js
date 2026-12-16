import test from 'node:test';
import assert from 'node:assert/strict';

if (!globalThis.localStorage) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

const {
  normalizeInterviews,
  filterInterviews,
  computeOverviewKPIs,
  compareAttempts,
  analyzeStrengthsAndWeaknesses,
  generateRecommendations,
  computeGroupBreakdowns,
  collectQuestionBreakdown,
} = await import('../src/modules/myProgress.js');

const SAMPLE_RAW = [
  {
    id: 'demo-1',
    is_demo: true,
    category: 'Technical',
    role: 'Software Developer',
    difficulty: 'Easy',
    overallScore: 95,
    date: '2026-12-01T10:00:00Z',
  },
  {
    id: 'inc-1',
    status: 'in_progress',
    category: 'Technical',
    role: 'Software Developer',
    difficulty: 'Medium',
    overallScore: 50,
    date: '2026-12-02T10:00:00Z',
  },
  {
    id: 'iv-1',
    category: 'Technical',
    role: 'Software Engineer',
    difficulty: 'Medium',
    overallScore: 60,
    date: '2026-12-03T10:00:00Z',
    rubricScores: { correctness: 62, problemSolving: 55, communication: 78 },
  },
  {
    id: 'iv-2',
    category: 'Technical',
    role: 'Software Developer',
    difficulty: 'Medium',
    overallScore: 76,
    date: '2026-12-05T10:00:00Z',
    rubricScores: { correctness: 81, problemSolving: 60, communication: 82 },
  },
  {
    id: 'iv-3',
    category: 'HR',
    role: 'Rust Systems Engineer',
    difficulty: 'Easy',
    overallScore: 84,
    date: '2026-12-06T10:00:00Z',
  },
];

test('My Progress — normalization excludes demo and incomplete interviews and normalizes canonical roles', () => {
  const normalized = normalizeInterviews(SAMPLE_RAW);
  assert.equal(normalized.length, 3);
  assert.equal(normalized[0].id, 'iv-1');
  assert.equal(normalized[0].role, 'Software Developer');
  assert.equal(normalized[2].role, 'Rust Systems Engineer');
});

test('My Progress — filters by category, role, difficulty, and period', () => {
  const normalized = normalizeInterviews(SAMPLE_RAW);
  const techSoft = filterInterviews(normalized, { category: 'Technical', role: 'Software Developer', difficulty: 'Medium', period: 'all' });
  assert.equal(techSoft.length, 2);

  const last1 = filterInterviews(normalized, { period: 'last_3' });
  assert.equal(last1.length, 3);

  const none = filterInterviews(normalized, { difficulty: 'Hard' });
  assert.equal(none.length, 0);
});

test('My Progress — KPIs, rubric comparison, strengths/weaknesses, and recommendations', () => {
  const normalized = normalizeInterviews(SAMPLE_RAW);
  const techSoft = filterInterviews(normalized, { category: 'Technical', role: 'Software Developer' });

  const kpis = computeOverviewKPIs(techSoft);
  assert.equal(kpis.count, 2);
  assert.equal(kpis.avgScore, 68);
  assert.equal(kpis.firstScore, 60);
  assert.equal(kpis.latestScore, 76);
  assert.equal(kpis.delta, 16);

  const cmp = compareAttempts(techSoft[0], techSoft[1]);
  assert.equal(cmp.compatible, true);
  assert.equal(cmp.overallDiff, 16);
  const correctness = cmp.metrics.find((m) => m.dimension === 'Technical Correctness');
  assert.equal(correctness.diff, 19);
  assert.equal(correctness.status, 'improved');

  const insights = analyzeStrengthsAndWeaknesses(techSoft);
  assert.ok(insights.strengths.some((s) => s.dimension === 'Communication'));
  assert.ok(insights.weaknesses.some((w) => w.dimension === 'Problem Solving'));

  const recs = generateRecommendations(techSoft, insights);
  assert.ok(recs.some((r) => r.title.includes('Problem Solving')));
});

test('My Progress — incompatible attempt comparison warns and handles missing rubric', () => {
  const normalized = normalizeInterviews(SAMPLE_RAW);
  const cmp = compareAttempts(normalized[0], normalized[2]);
  assert.equal(cmp.compatible, false);
  assert.ok(cmp.warning.includes('differ'));
  const emptyKpis = computeOverviewKPIs([]);
  assert.equal(emptyKpis.count, 0);
  assert.equal(emptyKpis.avgScore, null);
});

test('My Progress — role-wise and difficulty-wise breakdowns & question-level analysis', () => {
  const withQuestions = [
    {
      id: 'q-iv-1',
      category: 'Technical',
      role: 'Software Developer',
      difficulty: 'Medium',
      overallScore: 70,
      date: '2026-12-03T10:00:00Z',
      answers: [
        { question: 'Explain event loop', topic: 'JavaScript', score: 80, feedback: 'Clear explanation' },
        { question: 'Design URL shortener', topic: 'System Design', feedback: '' },
      ],
    },
    {
      id: 'q-iv-2',
      category: 'HR',
      role: 'Data Analyst',
      difficulty: 'Easy',
      overallScore: 90,
      date: '2026-12-04T10:00:00Z',
    },
  ];

  const normalized = normalizeInterviews(withQuestions);
  const breakdowns = computeGroupBreakdowns(normalized);
  assert.equal(breakdowns.byRole.length, 2);
  assert.equal(breakdowns.byRole[0].label, 'Software Developer');
  assert.equal(breakdowns.byRole[0].avgScore, 70);
  assert.equal(breakdowns.byDifficulty.length, 2);

  const questions = collectQuestionBreakdown(normalized);
  assert.equal(questions.length, 2);
  assert.equal(questions[0].score, 80);
  assert.equal(questions[1].score, null);
});
