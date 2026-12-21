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

const { evaluateAnswer, evaluateAnswerAsync } = await import('../src/modules/scoringEngine.js');
const { buildSessionFeedbackSummary, renderActiveInterview } = await import('../src/modules/activeInterview.js');
const { mergeLaunchQuestions, resolveSetupQuestions, getResumeAnchorLimit } = await import('../src/modules/interviewSetup.js');

test('InterviewIQ P3 Step 2 — Metadata, Follow-Up Context, Feedback Summary & Resume Launch Tests', async (t) => {
  await t.test('1. evaluateAnswerAsync forwards effectiveQuestionText, experienceLevel, and follow-up parent context to /api/evaluate', async () => {
    const captured = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
      captured.push({ url, body: JSON.parse(init.body) });
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            success: true,
            data: {
              overallScore: 84,
              isBenchmarkCalibrated: true,
              adaptiveFollowUpQuestion: null,
              rubric: {
                correctness: { score: 86, matchedKeywords: ['sharding'], missedKeywords: [] },
                depth: { score: 82, wordCount: 40, vocabularyRichness: 75 },
                clarity: { score: 85, toneProfile: 'Clear', fillerRatioPct: 0 },
                examples: { score: 80, starPhasesDetected: ['Action'], metricsCited: [] }
              },
              evidenceDossier: { extractedQuotes: [], quantitativeMetrics: [], starCompletenessPct: 25 },
              growthRecommendations: []
            }
          };
        }
      };
    };

    try {
      const parentQ = {
        id: 'q_cache_1',
        question: 'How do you use caching in microservices?',
        role: 'Backend Engineer',
        category: 'System Design',
        level: 'Senior',
        idealKeywords: ['cache', 'redis']
      };
      const followUpPrompt = 'How would you handle cache invalidation across sharded Redis nodes?';

      await evaluateAnswerAsync({
        questionObj: parentQ,
        answerText: 'Using short TTLs, key versioning, and pub/sub invalidation hooks across consistent hashing shards.',
        deliveryTelemetry: { avgPaceWpm: 130, fillerWordsCount: 0 },
        experienceLevel: 'Senior',
        effectiveQuestionText: followUpPrompt,
        isFollowUp: true,
        parentQuestion: parentQ.question,
        parentAnswer: 'We deployed Redis Cluster in front of our database.'
      });

      assert.equal(captured.length, 1);
      assert.equal(captured[0].body.question, followUpPrompt);
      assert.equal(captured[0].body.experienceLevel, 'Senior');
      assert.equal(captured[0].body.isFollowUp, true);
      assert.equal(captured[0].body.parentQuestion, parentQ.question);
      assert.equal(captured[0].body.parentAnswer, 'We deployed Redis Cluster in front of our database.');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  await t.test('2. Offline evaluateAnswer grades follow-ups without chaining followUp and calibrates depth by experienceLevel', () => {
    const parentQ = {
      question: 'Explain database indexing.',
      idealKeywords: ['b-tree', 'index', 'lookup']
    };
    const fuEval = evaluateAnswer({
      questionObj: parentQ,
      answerText: 'Composite indexes order columns left-to-right so selective equality predicates match before range filters, avoiding full scans.',
      effectiveQuestionText: 'When should you create a composite index instead of separate single-column indexes?',
      isFollowUp: true,
      parentQuestion: parentQ.question,
      experienceLevel: 'Senior'
    });
    assert.equal(fuEval.adaptiveFollowUpQuestion, null);
    assert.ok(fuEval.overallScore >= 50);

    const briefAnswer = 'Indexes maintain sorted tree pointers so lookups skip scanning rows.';
    const entryDepth = evaluateAnswer({ questionObj: parentQ, answerText: briefAnswer, experienceLevel: 'Fresher / Entry' }).metrics.depth;
    const seniorDepth = evaluateAnswer({ questionObj: parentQ, answerText: briefAnswer, experienceLevel: 'Senior' }).metrics.depth;
    assert.ok(seniorDepth <= entryDepth);
  });

  await t.test('3. activeInterview.js preserves questionId, topic, level, idealKeywords and builds evidence-based summary', () => {
    const src = fs.readFileSync(path.resolve('src/modules/activeInterview.js'), 'utf8');
    assert.match(src, /questionId:\s*currentQ\?\.id\s*\|\|\s*null/);
    assert.match(src, /topic:\s*currentQ\?\.topic\s*\|\|\s*currentQ\?\.category/);
    assert.match(src, /idealKeywords:\s*Array\.isArray\(currentQ\?\.idealKeywords\)/);

    const summary = buildSessionFeedbackSummary(
      [
        { topic: 'SQL Indexing', answerText: 'B-Trees speed lookups.', evaluation: { overallScore: 84 } },
        { topic: 'Concurrency & GIL', answerText: '', evaluation: { overallScore: 0 } }
      ],
      {
        interviewerName: 'Vikram Malhotra',
        overallScore: 42,
        avgCorrectness: 48,
        avgDepth: 40,
        avgClarity: 55,
        avgExamples: 30,
        avgPace: 138,
        totalFillers: 2
      }
    );
    assert.match(summary, /Evaluated 1\/2 answered prompts/);
    assert.match(summary, /Strongest pillar: Articulation & Clarity \(55%\)/);
    assert.match(summary, /Primary growth area: Examples & Evidence \(30%\)/);
    assert.match(summary, /1 prompt was left unattempted/);
    assert.match(summary, /138 WPM \(2 filler markers\)/);

    const zeroSummary = buildSessionFeedbackSummary(
      [{ topic: 'SQL', answerText: '' }],
      { interviewerName: 'Vikram Malhotra', overallScore: 0 }
    );
    assert.match(zeroSummary, /0 attempted responses recorded/);
  });

  await t.test('4. mergeLaunchQuestions preserves 1-3 resume anchor questions when backend prepare returns bank questions or falls back', () => {
    const resumeAnchors = [
      { id: 'ai_res_1', question: 'Explain your Telemetry Router backpressure queue.', topic: 'Project Defense' },
      { id: 'ai_res_2', question: 'Why choose Redis Streams over Kafka for your service?', topic: 'Project Defense' },
      { id: 'res_proj_1', question: 'Walk through the hardest bottleneck in Telemetry Router.', topic: 'Project Defense' }
    ];
    const bankPrepared = [
      { id: 'py_1', question: 'Explain Python GIL.', topic: 'Concurrency' },
      { id: 'py_2', question: 'Explain generators vs lists.', topic: 'Memory' },
      { id: 'py_3', question: 'How do decorators work?', topic: 'Language' },
      { id: 'py_4', question: 'Explain async event loop.', topic: 'Async' },
      { id: 'py_5', question: 'Explain pytest fixtures.', topic: 'Testing' }
    ];

    // 15-min round -> 5 total: preserves 3 resume anchors + 2 deduplicated bank questions
    const merged15 = mergeLaunchQuestions({
      targetCount: 5,
      questionSource: 'resume',
      anchorQuestions: resumeAnchors,
      preparedQuestions: bankPrepared,
      fallbackQuestions: bankPrepared
    });
    assert.equal(merged15.length, 5);
    assert.equal(merged15[0].id, 'ai_res_1');
    assert.equal(merged15[1].id, 'ai_res_2');
    assert.equal(merged15[2].id, 'res_proj_1');
    assert.equal(merged15[3].id, 'py_1');
    assert.equal(merged15[4].id, 'py_2');

    // Duplicate prevention: matching text in preparedQuestions is skipped
    const dupPrepared = [
      { id: 'other_id', question: 'Explain your Telemetry Router backpressure queue.' },
      ...bankPrepared
    ];
    const deduped = mergeLaunchQuestions({
      targetCount: 5,
      questionSource: 'resume',
      anchorQuestions: resumeAnchors.slice(0, 2),
      preparedQuestions: dupPrepared
    });
    assert.equal(deduped.length, 5);
    assert.equal(new Set(deduped.map((q) => q.question)).size, 5);

    // Built-in mode uses preparedQuestions without injecting resume anchors
    const builtin = mergeLaunchQuestions({
      targetCount: 3,
      questionSource: 'builtin',
      anchorQuestions: resumeAnchors,
      preparedQuestions: bankPrepared
    });
    assert.deepEqual(builtin.map((q) => q.id), ['py_1', 'py_2', 'py_3']);

    // 5-minute resume interview (3 questions) caps anchors at 2 so 1 role-bank slot is preserved
    assert.equal(getResumeAnchorLimit(3), 2);
    assert.equal(getResumeAnchorLimit(5), 3);
    assert.equal(getResumeAnchorLimit(9), 3);
    assert.equal(getResumeAnchorLimit(13), 3);

    const merged5 = mergeLaunchQuestions({
      targetCount: 3,
      questionSource: 'resume',
      anchorQuestions: resumeAnchors,
      preparedQuestions: bankPrepared,
      fallbackQuestions: bankPrepared
    });
    assert.equal(merged5.length, 3);
    assert.deepEqual(merged5.map((q) => q.id), ['ai_res_1', 'ai_res_2', 'py_1']);

    const resolved5 = resolveSetupQuestions({
      roleCategoryKey: 'Python Developer',
      level: 'Mid Level',
      durationMinutes: 5,
      questionSource: 'resume',
      resumeQuestions: resumeAnchors
    });
    assert.equal(resolved5.length, 3);
    assert.equal(resolved5[0].id, 'ai_res_1');
    assert.equal(resolved5[1].id, 'ai_res_2');
    assert.notEqual(resolved5[2].id, 'res_proj_1');
  });

  await t.test('5. activeInterview.js escapes qText, setupConfig.role, setupConfig.level, setupConfig.category and currentUser.name', (t) => {
    const origDoc = globalThis.document;
    const origWin = globalThis.window;
    t.after(() => {
      globalThis.document = origDoc;
      globalThis.window = origWin;
    });

    const noopEl = () => ({
      id: '',
      textContent: '',
      value: '',
      innerHTML: '',
      className: '',
      style: {},
      classList: { add() {}, remove() {}, contains() { return false; } },
      addEventListener() {},
      removeEventListener() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
      appendChild() {}
    });

    const styleEl = noopEl();
    const doc = {
      hidden: false,
      body: noopEl(),
      documentElement: noopEl(),
      head: noopEl(),
      getElementById(id) { return id === 'logged-in-interview-format-styles' ? styleEl : null; },
      createElement() { return noopEl(); },
      addEventListener() {},
      removeEventListener() {}
    };
    const fakeSubEl = noopEl();
    let capturedHtml = '';
    const container = {
      set innerHTML(val) { capturedHtml = String(val); },
      get innerHTML() { return capturedHtml; },
      querySelector(sel) {
        return sel === '#active-actions-container' ? fakeSubEl : null;
      },
      querySelectorAll() { return []; }
    };

    globalThis.document = doc;
    globalThis.window = {
      addEventListener() {},
      removeEventListener() {},
      requestAnimationFrame() { return 0; },
      cancelAnimationFrame() {}
    };

    const session = renderActiveInterview(
      container,
      {
        interviewId: 'inv_xss_check',
        role: '<script>alert("role")</script>Backend',
        level: '<img src=x onerror=alert(1)>Senior',
        category: '<b>System</b>',
        timerMinutes: 5,
        answerMode: 'manual',
        _recoveryState: {
          currentQIndex: 0,
          isAskingFollowUp: false,
          remainingSeconds: 300,
          roundAnswers: []
        },
        questions: [
          {
            id: 'q_xss_1',
            question: '<img src=x onerror="window.__xss=1">Explain Redis caching?'
          }
        ]
      },
      { id: 'u_xss', name: '<svg onload=alert(3)>Swayam' },
      () => {}
    );

    try {
      assert.doesNotMatch(capturedHtml, /<script>alert\(/);
      assert.doesNotMatch(capturedHtml, /<img src=x onerror=/);
      assert.doesNotMatch(capturedHtml, /<svg onload=/);
      assert.doesNotMatch(capturedHtml, /<b>System<\/b>/);
      assert.match(capturedHtml, /&lt;script&gt;alert\(&quot;role&quot;\)&lt;\/script&gt;Backend/);
      assert.match(capturedHtml, /&lt;img src=x onerror=&quot;window\.__xss=1&quot;&gt;Explain Redis caching\?/);
      assert.match(capturedHtml, /Vision Sensor • &lt;svg onload=alert\(3\)&gt;Swayam/);
      assert.match(fakeSubEl.innerHTML, /Speak Your Answer/);

      const src = fs.readFileSync(path.resolve('src/modules/activeInterview.js'), 'utf8');
      assert.match(src, /escapeHtml\(qText\)/);
      assert.match(src, /escapeHtml\(setupConfig\.role\)/);
      assert.match(src, /escapeHtml\(currentDifficultyLevel\)/);
      assert.match(src, /escapeHtml\(setupConfig\.category\)/);
      assert.match(src, /escapeHtml\(currentUser\?\.name/);
    } finally {
      session.cleanup();
    }
  });
});
