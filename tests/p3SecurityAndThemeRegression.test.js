import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

if (typeof globalThis.localStorage === 'undefined') {
  const mem = new Map();
  globalThis.localStorage = {
    getItem(k) { return mem.has(k) ? mem.get(k) : null; },
    setItem(k, v) { mem.set(String(k), String(v)); },
    removeItem(k) { mem.delete(String(k)); },
    clear() { mem.clear(); }
  };
}

if (typeof globalThis.window === 'undefined') {
  globalThis.window = globalThis;
}

if (typeof globalThis.document === 'undefined') {
  globalThis.document = {
    createElement(tag) {
      return { tagName: tag.toUpperCase(), style: {}, setAttribute() {}, appendChild() {}, click() {} };
    },
    body: { appendChild() {}, removeChild() {} }
  };
}

const { renderCandidateDashboard } = await import('../src/modules/candidateDashboard.js');
const { renderFeedbackReport } = await import('../src/modules/feedbackReport.js');
const { interviewStore } = await import('../src/modules/auth.js');

function createMockContainer() {
  return {
    innerHTML: '',
    querySelector() { return null; },
    querySelectorAll() { return []; }
  };
}

test('InterviewIQ P3 Step 1 — XSS & Theme Regression Suite', async (t) => {
  await t.test('1. candidateDashboard escapes HTML/script payloads in user profile, recommendation, and interview rows', () => {
    const xssName = '<script>window.__xss=1</script>';
    const xssTrack = '<img src=x onerror="alert(1)">Full Stack';
    const xssLevel = '<svg onload=alert(2)>Senior';
    const xssProject = '"><script>alert("proj")</script>';
    const xssTitle = '<b onmouseover=alert(3)>Round 1</b>';
    const xssPersona = '<iframe src="javascript:alert(4)">';

    const origGetUser = interviewStore.getUserInterviews;
    const origSync = interviewStore.syncWithBackend;
    interviewStore.getUserInterviews = () => [
      {
        id: 'inv_"xss',
        title: xssTitle,
        category: '<script>c</script>',
        projectName: xssProject,
        persona: xssPersona,
        overallScore: 76,
        date: '2026-12-20T10:00:00Z',
        metrics: { avgPaceWpm: 135, fillerWordsCount: 1 },
        recordingOptIn: false
      }
    ];
    interviewStore.syncWithBackend = async () => false;

    try {
      const container = createMockContainer();
      renderCandidateDashboard(container, {
        id: 'u_xss_1',
        role: '<b>Candidate</b>',
        name: xssName,
        targetRole: xssTrack,
        level: xssLevel
      });

      assert.doesNotMatch(container.innerHTML, /<script>window\.__xss/);
      assert.doesNotMatch(container.innerHTML, /<img src=x onerror=/);
      assert.doesNotMatch(container.innerHTML, /<svg onload=/);
      assert.doesNotMatch(container.innerHTML, /<iframe src=/);
      assert.match(container.innerHTML, /&lt;script&gt;window\.__xss=1&lt;\/script&gt;/);
      assert.match(container.innerHTML, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;Full Stack/);
      assert.match(container.innerHTML, /&lt;svg onload=alert\(2\)&gt;Senior/);
      assert.match(container.innerHTML, /&lt;iframe src=&quot;javascript:alert\(4\)&quot;&gt;/);
    } finally {
      interviewStore.getUserInterviews = origGetUser;
      interviewStore.syncWithBackend = origSync;
    }
  });

  await t.test('2. feedbackReport escapes XSS payloads across topics, learning plan, rubrics, and progression', () => {
    const container = createMockContainer();
    const xssTopic = '<script>alert("topic")</script>SQL Indexing';
    const xssPlanTask = '<img src=x onerror=alert("task")>Study B-Trees';
    const xssPracticeQ = '<svg onload=alert("pq")>Explain clustered index';
    const xssRubricExpl = '<script>alert("rubric")</script>Good answer';
    const xssProgressionHeadline = '<b onfocus=alert(1)>Improved</b>';

    renderFeedbackReport(container, {
      title: 'Technical Round',
      category: '<script>cat</script>',
      overallScore: 78,
      metrics: { correctness: 80, depth: 75, clarity: 78, examples: 76, avgPaceWpm: 140, fillerWordsCount: 0, pausesCount: 0 },
      topicBreakdown: {
        topics: {
          sql: { topic: xssTopic, averageScore: 45, band: '<img onerror=1>Priority', questionCount: 1 }
        }
      },
      attemptNumber: 2,
      attemptProgression: {
        scenario: 'C',
        headline: xssProgressionHeadline,
        actionMessage: '<script>msg</script>Keep going',
        a1Score: 60,
        retryRecommended: false,
        resolvedWeaknesses: [{ topic: '<script>rw</script>Cache', improvement: 18 }],
        recurringWeaknesses: [{ topic: xssTopic, currentScore: 45 }]
      },
      learningPlan: [
        {
          topic: xssTopic,
          urgency: '<script>High</script>',
          currentScore: 45,
          conceptExplanation: '<img src=x onerror=alert(5)>B-Tree mechanics',
          recommendedTasks: [xssPlanTask],
          practiceQuestions: [xssPracticeQ]
        }
      ],
      answers: [
        {
          question: 'Explain indexing',
          category: '<script>db</script>',
          answerText: 'Indexes speed up reads',
          evaluation: {
            overallScore: 78,
            explainableRubric: {
              correctness: { score: 80, benchmark: '<b>82%</b>', explanation: xssRubricExpl, evidence: '<svg onload=1>Proof' },
              depth: { score: 75, explanation: '<script>d</script>Depth text' },
              clarity: { score: 78, explanation: 'Clear' },
              examples: { score: 76, explanation: 'Concrete example' }
            }
          }
        }
      ]
    });

    assert.doesNotMatch(container.innerHTML, /<script>alert\(/);
    assert.doesNotMatch(container.innerHTML, /<img src=x onerror=/);
    assert.doesNotMatch(container.innerHTML, /<svg onload=/);
    assert.doesNotMatch(container.innerHTML, /<b onfocus=/);
    assert.match(container.innerHTML, /&lt;script&gt;alert\(&quot;topic&quot;\)&lt;\/script&gt;SQL Indexing/);
    assert.match(container.innerHTML, /&lt;img src=x onerror=alert\(&quot;task&quot;\)&gt;Study B-Trees/);
    assert.match(container.innerHTML, /&lt;svg onload=alert\(&quot;pq&quot;\)&gt;Explain clustered index/);
    assert.match(container.innerHTML, /&lt;script&gt;alert\(&quot;rubric&quot;\)&lt;\/script&gt;Good answer/);
  });

  await t.test('3. feedbackReport uses semantic theme-aware classes with Light Mode and Dark Mode CSS parity', () => {
    const reportSrc = fs.readFileSync(path.resolve('src/modules/feedbackReport.js'), 'utf8');
    // Hardcoded dark inline card backgrounds removed from feedbackReport cards
    assert.doesNotMatch(reportSrc, /background:\s*rgba\(0,\s*0,\s*0,\s*0\.(25|3|35)\)/);
    assert.doesNotMatch(reportSrc, /background:\s*linear-gradient\(135deg,\s*rgba\(15,\s*23,\s*42,\s*0\.6\)/);
    assert.match(reportSrc, /iq-report-subcard/);
    assert.match(reportSrc, /iq-report-progression-card/);
    assert.match(reportSrc, /iq-report-plan-card/);

    const cssSrc = fs.readFileSync(path.resolve('src/styles/main.css'), 'utf8').replace(/\r\n/g, '\n');
    for (const selector of [
      '.iq-report-subcard',
      '.iq-report-progression-card',
      '.iq-report-plan-card',
      '[data-theme="light"] .iq-report-subcard',
      '[data-theme="light"] .iq-report-progression-card',
      '[data-theme="light"] .iq-report-evidence-note.is-correctness',
      '[data-theme="light"] .iq-report-plan-subbox'
    ]) {
      assert.ok(cssSrc.includes(selector), `Expected CSS selector: ${selector}`);
    }
  });

  await t.test('4. Sidebar CSS rule matcher handles both CRLF and LF line endings cleanly', () => {
    const rawCss = fs.readFileSync(path.resolve('src/styles/main.css'), 'utf8');
    const lfCss = rawCss.replace(/\r\n/g, '\n');
    const crlfCss = lfCss.replace(/\n/g, '\r\n');

    for (const variant of [lfCss, crlfCss]) {
      const normalized = variant.replace(/\r\n/g, '\n');
      assert.ok(normalized.includes('.app-sidebar,\n  .app-sidebar-collapse-btn'));
      assert.ok(normalized.includes('@media (max-width: 768px) {\n  .app-sidebar-layout'));
    }
  });
});
