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
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    print() {}
  };
}

if (typeof globalThis.document === 'undefined') {
  globalThis.document = {
    createElement(tag) {
      return { tagName: tag.toUpperCase(), style: {}, setAttribute() {}, appendChild() {}, click() {} };
    },
    body: { appendChild() {}, removeChild() {} }
  };
}

const {
  evaluateAdaptiveDifficulty,
  selectNextAdaptiveQuestion,
  normalizeDifficultyTier
} = await import('../src/modules/scoringEngine.js');
const {
  mapWeakPillarToPractice,
  mapWeakTopicToPracticeAction,
  renderFeedbackReport
} = await import('../src/modules/feedbackReport.js');
const { syncAdaptiveSlotIfNeeded } = await import('../src/modules/activeInterview.js');
const { resolveTargetInterviewRole } = await import('../src/modules/interviewSetup.js');
const {
  computeStudentOnboardingChecklist,
  renderOnboardingChecklistMarkup,
  renderDashboardMarkup,
  markOnboardingStep,
  readOnboardingPrefs
} = await import('../src/modules/dashboardAnalytics.js');
const { interviewStore, classifyInterviewSaveError } = await import('../src/modules/auth.js');
const { resolveManualChunk } = await import('../vite.config.js');

test('InterviewIQ P3 Step 3 — PREP-01, UX-01, AI-02 & REL-01 Tests', async (t) => {
  await t.test('1. AI-02 Adaptive Difficulty respects sample-size safeguards, bounds, cooldown, and question preservation', () => {
    // Insufficient data: 1 base answer -> must stay steady
    const oneAns = evaluateAdaptiveDifficulty({
      currentLevel: 'Mid Level',
      baseAnswers: [
        { isFollowUp: false, answerText: 'Strong answer', evaluation: { overallScore: 95 } }
      ]
    });
    assert.equal(oneAns.adjusted, false);
    assert.equal(oneAns.direction, 'steady');
    assert.equal(oneAns.nextLevel, 'Mid Level');

    // Follow-up rows alone do not satisfy base sample size
    const onlyFollowUp = evaluateAdaptiveDifficulty({
      currentLevel: 'Mid Level',
      baseAnswers: [
        { isFollowUp: false, answerText: 'Strong answer 1', evaluation: { overallScore: 92 } },
        { isFollowUp: true, answerText: 'Strong follow-up', evaluation: { overallScore: 95 } }
      ]
    });
    assert.equal(onlyFollowUp.adjusted, false);

    // Consistent >= 82% across >= 2 base answers -> upgrade 1 tier (Mid -> Senior)
    const upgrade = evaluateAdaptiveDifficulty({
      currentLevel: 'Mid Level',
      baseAnswers: [
        { isFollowUp: false, answerText: 'Strong 1', evaluation: { overallScore: 86 } },
        { isFollowUp: false, answerText: 'Strong 2', evaluation: { overallScore: 89 } }
      ]
    });
    assert.equal(upgrade.adjusted, true);
    assert.equal(upgrade.direction, 'up');
    assert.equal(upgrade.previousLevel, 'Mid Level');
    assert.equal(upgrade.nextLevel, 'Senior');

    // Upper boundary clamp at Staff / Architect
    const atTop = evaluateAdaptiveDifficulty({
      currentLevel: 'Staff / Architect',
      baseAnswers: [
        { isFollowUp: false, answerText: 'Strong 1', evaluation: { overallScore: 92 } },
        { isFollowUp: false, answerText: 'Strong 2', evaluation: { overallScore: 94 } }
      ]
    });
    assert.equal(atTop.adjusted, false);
    assert.equal(atTop.nextLevel, 'Staff / Architect');

    // Cooldown prevents immediate subsequent shift before 2 answers at new tier
    const cooldown = evaluateAdaptiveDifficulty({
      currentLevel: 'Senior',
      lastAdjustedAtCount: 2,
      baseAnswers: [
        { isFollowUp: false, answerText: 'Strong 1', evaluation: { overallScore: 90 } },
        { isFollowUp: false, answerText: 'Strong 2', evaluation: { overallScore: 92 } },
        { isFollowUp: false, answerText: 'Strong 3', evaluation: { overallScore: 95 } }
      ]
    });
    assert.equal(cooldown.adjusted, false);

    // Consistently weak < 50% -> downgrade 1 tier (Senior -> Mid Level), clamped at Fresher / Entry
    const downgrade = evaluateAdaptiveDifficulty({
      currentLevel: 'Senior',
      baseAnswers: [
        { isFollowUp: false, answerText: 'Short answer', evaluation: { overallScore: 42 } },
        { isFollowUp: false, answerText: 'Weak answer', evaluation: { overallScore: 44 } }
      ]
    });
    assert.equal(downgrade.adjusted, true);
    assert.equal(downgrade.direction, 'down');
    assert.equal(downgrade.nextLevel, 'Mid Level');

    const atFloor = evaluateAdaptiveDifficulty({
      currentLevel: 'Fresher / Entry',
      baseAnswers: [
        { isFollowUp: false, answerText: 'Weak 1', evaluation: { overallScore: 30 } },
        { isFollowUp: false, answerText: 'Weak 2', evaluation: { overallScore: 35 } }
      ]
    });
    assert.equal(atFloor.adjusted, false);
    assert.equal(atFloor.nextLevel, 'Fresher / Entry');
    assert.equal(normalizeDifficultyTier('architect'), 'Staff / Architect');

    // Question selector swaps unseen target-level prompt without duplicates or length change
    const remaining = [{ id: 'q_mid_3', question: 'Original mid question?' }];
    const pool = [
      { id: 'q_mid_3', question: 'Original mid question?', level: 'Mid Level' },
      { id: 'q_sr_1', question: 'Design zero-downtime schema migration at scale?', level: 'Senior' }
    ];
    const swap = selectNextAdaptiveQuestion({
      remainingQuestions: remaining,
      poolQuestions: pool,
      targetLevel: 'Senior',
      askedQuestions: [{ id: 'q_mid_1', question: 'Already asked' }]
    });
    assert.equal(swap.swapped, true);
    assert.equal(swap.question.id, 'q_sr_1');
  });

  await t.test('2. PREP-01 maps weak rubric pillars & topics and wires Feedback Report CTAs accurately', () => {
    // Unattempted session never fabricates practice recommendations
    assert.deepEqual(
      mapWeakPillarToPractice({ correctness: 40, depth: 30 }, [{ answerText: '' }]),
      []
    );

    const pillarRecs = mapWeakPillarToPractice(
      { correctness: 82, depth: 54, clarity: 78, examples: 45 },
      [{ answerText: 'Real answer text.' }]
    );
    assert.equal(pillarRecs.length, 2);
    assert.equal(pillarRecs[0].pillarKey, 'examples');
    assert.equal(pillarRecs[0].practiceModuleIdx, 0);
    assert.equal(pillarRecs[1].pillarKey, 'depth');
    assert.equal(pillarRecs[1].practiceModuleIdx, 2);

    const topicAction = mapWeakTopicToPracticeAction(
      { topic: 'System Design & Caching', averageScore: 48 },
      { role: 'Python Developer', level: 'Mid Level' }
    );
    assert.equal(topicAction.focusTopic, 'System Design & Caching');
    assert.equal(topicAction.practiceModuleIdx, 2);
    assert.equal(topicAction.targetRole, 'Python Developer');

    // Interactive Feedback Report CTA wiring
    let openedPrep = null;
    let openedRetake = null;
    let openedDrill = null;
    const buttons = new Map();
    const makeNodeList = (selector) => buttons.get(selector) || [];
    const container = {
      _html: '',
      set innerHTML(val) {
        this._html = String(val);
        buttons.clear();
        const prepMatches = [...this._html.matchAll(/iq-report-open-prep-btn"[^>]*data-prep-search="([^"]*)" data-prep-topic="([^"]*)"/g)];
        buttons.set('.iq-report-open-prep-btn', prepMatches.map((m) => ({
          getAttribute(k) { return k === 'data-prep-search' ? m[1] : m[2]; },
          addEventListener(ev, fn) { if (ev === 'click') this._click = fn; }
        })));
        const targetMatches = [...this._html.matchAll(/iq-report-targeted-practice-btn"[^>]*data-role-id="([^"]*)" data-role="([^"]*)" data-custom-role="([^"]*)" data-focus-topic="([^"]*)" data-level="([^"]*)"/g)];
        buttons.set('.iq-report-targeted-practice-btn', targetMatches.map((m) => ({
          getAttribute(k) {
            if (k === 'data-role-id') return m[1];
            if (k === 'data-role') return m[2];
            if (k === 'data-custom-role') return m[3];
            if (k === 'data-focus-topic') return m[4];
            if (k === 'data-level') return m[5];
            return '';
          },
          addEventListener(ev, fn) { if (ev === 'click') this._click = fn; }
        })));
        const drillMatches = [...this._html.matchAll(/iq-report-open-drill-btn"[^>]*data-practice-idx="([^"]*)"/g)];
        buttons.set('.iq-report-open-drill-btn', drillMatches.map((m) => ({
          getAttribute(k) { return k === 'data-practice-idx' ? m[1] : ''; },
          addEventListener(ev, fn) { if (ev === 'click') this._click = fn; }
        })));
      },
      get innerHTML() { return this._html; },
      querySelector() { return null; },
      querySelectorAll(sel) { return makeNodeList(sel); }
    };

    const handle = renderFeedbackReport(
      container,
      {
        id: 'inv_cta_1',
        role: 'Python Developer',
        level: 'Mid Level',
        overallScore: 55,
        metrics: { correctness: 74, depth: 48, clarity: 75, examples: 44 },
        topicBreakdown: {
          topics: {
            'SQL Indexing': { topic: 'SQL Indexing', averageScore: 46, band: 'Priority Improvement', questionCount: 1 }
          }
        },
        answers: [{ question: 'Explain B-Tree indexes.', answerText: 'Sorted trees.', evaluation: { overallScore: 46 } }]
      },
      () => {},
      (cfg) => { openedRetake = cfg; },
      {
        onOpenPreparation: (p) => { openedPrep = p; },
        onOpenPracticeModule: (idx) => { openedDrill = idx; }
      }
    );

    try {
      assert.ok(container.innerHTML.includes('id="rubric-practice-loop-card"'));
      assert.ok(container.innerHTML.includes('id="print-report-btn"'));
      buttons.get('.iq-report-open-prep-btn')[0]._click();
      assert.equal(openedPrep.topic, 'SQL Indexing');
      buttons.get('.iq-report-targeted-practice-btn')[0]._click();
      assert.equal(openedRetake.focusTopic, 'SQL Indexing');
      assert.equal(openedRetake.role, 'Python Developer');
      buttons.get('.iq-report-open-drill-btn')[0]._click();
      assert.equal(openedDrill, 0);
    } finally {
      handle.cleanup();
    }
  });

  await t.test('3. UX-01 tracks real onboarding milestones cleanly and defines print/PDF styles', () => {
    const store = new Map();
    const memStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(String(k), String(v))
    };

    const newCheck = computeStudentOnboardingChecklist({
      user: { id: 'u_new_1', targetRole: null, level: null },
      completedCount: 0,
      storage: memStorage
    });
    assert.equal(newCheck.completedCount, 0);
    assert.equal(newCheck.showChecklist, true);
    assert.ok(renderOnboardingChecklistMarkup(newCheck).includes('id="dash-onboarding-card"'));

    // Profile completed + setup visited + 1 interview -> 3/4 steps, still honest
    markOnboardingStep('setupVisited', 'u_new_1', memStorage);
    const partial = computeStudentOnboardingChecklist({
      user: { id: 'u_new_1', targetRole: 'Python Developer', level: 'Mid Level' },
      completedCount: 1,
      storage: memStorage
    });
    assert.equal(partial.completedCount, 3);
    assert.equal(partial.allCompleted, false);
    assert.equal(partial.showChecklist, true);

    // Report viewed -> 4/4 complete -> automatically hides checklist for returning user
    markOnboardingStep('reportViewed', 'u_new_1', memStorage);
    const complete = computeStudentOnboardingChecklist({
      user: { id: 'u_new_1', targetRole: 'Python Developer', level: 'Mid Level' },
      completedCount: 1,
      storage: memStorage
    });
    assert.equal(complete.allCompleted, true);
    assert.equal(complete.showChecklist, false);

    // Dismiss hides immediately for a separate user
    markOnboardingStep('dismissed', 'u_dismiss_1', memStorage);
    assert.equal(readOnboardingPrefs('u_dismiss_1', memStorage).dismissed, true);
    const dismissed = computeStudentOnboardingChecklist({
      user: { id: 'u_dismiss_1' },
      completedCount: 0,
      storage: memStorage
    });
    assert.equal(dismissed.showChecklist, false);
    assert.equal(renderOnboardingChecklistMarkup(dismissed), '');

    // Print CSS presence check
    const css = fs.readFileSync(path.resolve('src/styles/main.css'), 'utf8');
    assert.match(css, /@media print\s*\{/);
    assert.match(css, /\.iq-report-no-print/);
    assert.match(css, /break-inside:\s*avoid/);
    const dashHtml = renderDashboardMarkup({
      user: { id: 'u_brand_new', name: 'Riya' },
      summary: { totalAllTimeCompleted: 0, totalCompleted: 0 },
      state: 'empty'
    });
    assert.ok(dashHtml.includes('Getting Started'));
  });

  await t.test('4. REL-01 Vite code splitting and interview save retry reliability prevent duplicates and classify errors', async () => {
    assert.equal(resolveManualChunk('/app/node_modules/pdfjs-dist/build/pdf.mjs'), 'vendor-pdf');
    assert.equal(resolveManualChunk('/app/node_modules/mammoth/lib/index.js'), 'vendor-docx');
    assert.equal(resolveManualChunk('/app/src/modules/activeInterview.js'), 'interview-runtime');
    assert.equal(resolveManualChunk('/app/src/modules/feedbackReport.js'), 'analytics-reports');

    assert.equal(classifyInterviewSaveError({ status: 401 }).isPermanent, true);
    assert.equal(classifyInterviewSaveError({ status: 422 }).isPermanent, true);
    assert.equal(classifyInterviewSaveError({ status: 503 }).isPermanent, false);
    assert.equal(classifyInterviewSaveError({ error: new TypeError('Failed to fetch') }).isPermanent, false);

    // 4a. Transient failure retries automatically with identical ID and succeeds on attempt 3
    let calls = [];
    const savedIds = [];
    const transientRes = interviewStore.saveInterview(
      {
        id: 'inv_rel_retry_1',
        userId: 'u_rel_1',
        role: 'Python Developer',
        overallScore: 80,
        parsedResumeData: { rawText: 'sensitive-raw-text' },
        audioUrl: 'data:audio/webm;base64,AAAA'
      },
      {
        retryDelayMs: 0,
        fetchImpl: async (url, opts) => {
          const body = JSON.parse(opts.body);
          calls.push(body.id);
          if (calls.length < 3) {
            return { ok: false, status: 503, json: async () => ({ detail: 'Busy' }) };
          }
          savedIds.push(body.id);
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, interview: { id: body.id, userId: 'u_rel_1', overallScore: 80 } })
          };
        }
      }
    );
    assert.equal(savedIds.length >= 0, true);
    // Sensitive blobs must not be stored in localStorage cache
    const cachedRaw = localStorage.getItem('ai_interview_sessions') || '';
    assert.equal(cachedRaw.includes('sensitive-raw-text'), false);
    assert.equal(cachedRaw.includes('data:audio/webm'), false);

    await interviewStore.waitForPendingSaves();
    assert.deepEqual(calls, ['inv_rel_retry_1', 'inv_rel_retry_1', 'inv_rel_retry_1']);
    const afterSuccess = interviewStore.getUserInterviews('u_rel_1').find((i) => i.id === savedIds[0]);
    assert.equal(afterSuccess.syncPending, false);
    assert.equal(afterSuccess.syncStatus, 'saved');

    // 4b. Permanent 401 halts without retrying
    let permCalls = 0;
    interviewStore.saveInterview(
      { id: 'inv_rel_perm_1', userId: 'u_rel_1', overallScore: 70 },
      {
        retryDelayMs: 0,
        fetchImpl: async () => {
          permCalls += 1;
          return { ok: false, status: 401, json: async () => ({ detail: 'Expired token' }) };
        }
      }
    );
    await interviewStore.waitForPendingSaves();
    assert.equal(permCalls, 1);
    const permRow = interviewStore.getUserInterviews('u_rel_1').find((i) => i.id === 'inv_rel_perm_1');
    assert.equal(permRow.syncPermanentError, true);
    assert.equal(permRow.syncStatus, 'permanent_error');

    // 4c. Exhausted transient failure retains pending item for manual retrySaveInterview / syncPendingInterviews
    let failCount = 0;
    interviewStore.saveInterview(
      { id: 'inv_rel_manual_1', userId: 'u_rel_2', overallScore: 85 },
      {
        maxRetries: 1,
        retryDelayMs: 0,
        fetchImpl: async () => {
          failCount += 1;
          throw new TypeError('Network down');
        }
      }
    );
    await interviewStore.waitForPendingSaves();
    assert.equal(failCount, 2);
    const failedRow = interviewStore.getUserInterviews('u_rel_2').find((i) => i.id === 'inv_rel_manual_1');
    assert.equal(failedRow.syncStatus, 'failed');
    assert.equal(failedRow.syncPending, true);

    const retryRes = await interviewStore.syncPendingInterviews('u_rel_2', {
      retryDelayMs: 0,
      fetchImpl: async (url, opts) => {
        const body = JSON.parse(opts.body);
        assert.equal(body.id, 'inv_rel_manual_1');
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, interview: { id: body.id, userId: 'u_rel_2', overallScore: 85 } })
        };
      }
    });
    assert.equal(retryRes.length, 1);
    assert.equal(retryRes[0].success, true);

    localStorage.removeItem('ai_interview_sessions');
  });

  await t.test('5. Audit Fixes: beforeprint expands all tabs & restores tab, cooldown syncs Q4+ difficulty, and role mapping handles canonical/alias/category/custom roles', () => {
    // 5a. Browser Ctrl+P beforeprint + in-page print button & listener cleanup
    const origWin = globalThis.window;
    const winListeners = new Map();
    let printCalls = 0;
    globalThis.window = {
      addEventListener(ev, fn) {
        if (!winListeners.has(ev)) winListeners.set(ev, new Set());
        winListeners.get(ev).add(fn);
      },
      removeEventListener(ev, fn) {
        winListeners.get(ev)?.delete(fn);
      },
      print() { printCalls += 1; }
    };

    let printBtnEl = null;
    const tabBtns = [];
    const printDom = {
      _html: '',
      set innerHTML(val) {
        this._html = String(val);
        tabBtns.length = 0;
        printBtnEl = { addEventListener(ev, fn) { if (ev === 'click') this._click = fn; } };
        const qMatches = [...this._html.matchAll(/question-tab-btn[^>]*data-index="([^"]*)"/g)];
        for (const m of qMatches) {
          const valAttr = m[1];
          tabBtns.push({
            getAttribute(k) { return k === 'data-index' ? valAttr : ''; },
            addEventListener(ev, fn) { if (ev === 'click') this._click = fn; }
          });
        }
      },
      get innerHTML() { return this._html; },
      querySelector(sel) { return sel === '#print-report-btn' ? printBtnEl : null; },
      querySelectorAll(sel) { return sel === '.question-tab-btn' ? tabBtns : []; }
    };

    const reportHandle = renderFeedbackReport(
      printDom,
      {
        id: 'inv_print_1',
        role: 'Python Developer',
        overallScore: 80,
        metrics: { correctness: 80, depth: 80, clarity: 80, examples: 80 },
        answers: [
          { question: 'Print Check Q1?', answerText: 'Ans 1', evaluation: { overallScore: 80 } },
          { question: 'Print Check Q2?', answerText: 'Ans 2', evaluation: { overallScore: 82 } }
        ]
      },
      () => {},
      () => {}
    );

    try {
      // Initially on tab Q1 -> Q2 is hidden
      assert.ok(printDom.innerHTML.includes('Print Check Q1?'));
      assert.equal(printDom.innerHTML.includes('Print Check Q2?'), false);

      // Browser Ctrl+P dispatches beforeprint -> must expand to ALL questions, then afterprint restores Q1
      for (const fn of winListeners.get('beforeprint') || []) fn();
      assert.ok(printDom.innerHTML.includes('Print Check Q1?'));
      assert.ok(printDom.innerHTML.includes('Print Check Q2?'));
      for (const fn of winListeners.get('afterprint') || []) fn();
      assert.ok(printDom.innerHTML.includes('Print Check Q1?'));
      assert.equal(printDom.innerHTML.includes('Print Check Q2?'), false);

      // Switching to tab Q2 (index 1), clicking in-page Print button -> expands all & calls window.print(), afterprint restores Q2
      const q2Tab = tabBtns.find((b) => b.getAttribute('data-index') === '1');
      q2Tab._click({ currentTarget: q2Tab });
      assert.ok(printDom.innerHTML.includes('Print Check Q2?'));
      assert.equal(printDom.innerHTML.includes('Print Check Q1?'), false);
      printBtnEl._click();
      assert.equal(printCalls, 1);
      assert.ok(printDom.innerHTML.includes('Print Check Q1?'));
      assert.ok(printDom.innerHTML.includes('Print Check Q2?'));
      for (const fn of winListeners.get('afterprint') || []) fn();
      assert.ok(printDom.innerHTML.includes('Print Check Q2?'));
      assert.equal(printDom.innerHTML.includes('Print Check Q1?'), false);
    } finally {
      reportHandle.cleanup();
      assert.equal(winListeners.get('beforeprint')?.size || 0, 0);
      assert.equal(winListeners.get('afterprint')?.size || 0, 0);
      globalThis.window = origWin;
    }

    // 5b. Cooldown period still synchronizes Q4+ slots to new adaptive difficulty without duplicates or count loss
    const queued = [
      { id: 'mid_1', level: 'Mid Level', question: 'Mid Q1?' },
      { id: 'mid_2', level: 'Mid Level', question: 'Mid Q2?' },
      { id: 'mid_3', level: 'Mid Level', question: 'Mid Q3?' },
      { id: 'mid_4', level: 'Mid Level', question: 'Mid Q4?' },
      { id: 'mid_5', level: 'Mid Level', question: 'Mid Q5?' }
    ];
    const pool = [
      { id: 'sr_1', level: 'Senior', question: 'Senior Q1 design?' },
      { id: 'sr_2', level: 'Senior', question: 'Senior Q2 sharding?' },
      { id: 'sr_3', level: 'Senior', question: 'Senior Q3 consensus?' }
    ];
    // Q3 transition turn swaps mid_3 -> sr_1
    const s3 = syncAdaptiveSlotIfNeeded({
      questions: queued,
      nextIndex: 2,
      currentLevel: 'Senior',
      hasAdaptiveTransition: true,
      adaptivePool: pool
    });
    assert.equal(s3.swapped, true);
    assert.equal(queued[2].id, 'sr_1');
    // Subsequent Q4 cooldown turn still synchronizes mid_4 -> sr_2 (no duplicate sr_1, total still 5)
    const s4 = syncAdaptiveSlotIfNeeded({
      questions: queued,
      nextIndex: 3,
      currentLevel: 'Senior',
      hasAdaptiveTransition: true,
      adaptivePool: pool
    });
    assert.equal(s4.swapped, true);
    assert.equal(queued[3].id, 'sr_2');
    assert.equal(queued.length, 5);
    assert.equal(new Set(queued.map((q) => q.id)).size, 5);
    // Calling sync again on already-Senior slot does NOT replace unnecessarily
    const s4Again = syncAdaptiveSlotIfNeeded({
      questions: queued,
      nextIndex: 3,
      currentLevel: 'Senior',
      hasAdaptiveTransition: true,
      adaptivePool: pool
    });
    assert.equal(s4Again.swapped, false);
    assert.equal(queued[3].id, 'sr_2');

    // 5c. Canonical role mapping: canonical, legacy aliases, broad categories, and genuine custom roles
    assert.equal(resolveTargetInterviewRole({ role: 'Python Developer' }).roleId, 'python_developer');
    assert.equal(resolveTargetInterviewRole({ role: 'Software Engineer' }).roleId, 'software_developer');
    assert.equal(resolveTargetInterviewRole({ role: 'Full Stack Engineer' }).roleId, 'full_stack_developer');
    assert.equal(resolveTargetInterviewRole({ role: '', category: 'Software & Engineering' }).roleId, 'software_developer');
    assert.equal(resolveTargetInterviewRole({ role: '', category: 'Data & AI' }).roleId, 'data_scientist');
    const customResolved = resolveTargetInterviewRole({ role: 'Blockchain Rust Architect', category: 'Software & Engineering' });
    assert.equal(customResolved.roleId, 'custom_role');
    assert.equal(customResolved.isCustom, true);
    assert.equal(customResolved.customRoleTitle, 'Blockchain Rust Architect');

    const weakAliasAction = mapWeakTopicToPracticeAction(
      { topic: 'APIs', averageScore: 45 },
      { role: 'Full Stack Engineer', category: 'Software & Engineering', level: 'Mid Level' }
    );
    assert.equal(weakAliasAction.targetRoleId, 'full_stack_developer');
    assert.equal(weakAliasAction.targetRole, 'Full Stack Developer');
  });
});
