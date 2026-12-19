import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INTERVIEW_ROLES,
  QUESTION_BANK,
  getDurationQuestionCount,
  getQuestionsForRole,
  normalizeQuestionText
} from '../src/data/questionBank.js';

if (!globalThis.localStorage) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(String(k), String(v)),
    removeItem: (k) => store.delete(String(k)),
    clear: () => store.clear()
  };
}

const {
  resolveSetupQuestions,
  saveSetupState,
  loadSetupState,
  clearSetupState,
  renderInterviewSetup
} = await import('../src/modules/interviewSetup.js');

test('getDurationQuestionCount handles valid, boundary, and invalid durations consistently', () => {
  const expected = [
    [-5, 5],
    [0, 5],
    [1, 3],
    [5, 3],
    [7, 3],
    [8, 5],
    [15, 5],
    [20, 5],
    [21, 9],
    [30, 9],
    [35, 9],
    [36, 13],
    [45, 13],
    [60, 13],
    [null, 5],
    [undefined, 5],
    ['abc', 5],
    [false, 5]
  ];
  for (const [input, count] of expected) {
    assert.equal(getDurationQuestionCount(input), count, `Failed for duration=${String(input)}`);
  }
});

test('all 12 built-in career tracks contain >= 13 unique questions and return 3/5/9/13 unique questions by duration', () => {
  const builtInRoles = INTERVIEW_ROLES.filter(r => r.id !== 'custom_role');
  assert.equal(builtInRoles.length, 12);

  for (const role of builtInRoles) {
    const pool = QUESTION_BANK[role.categoryKey];
    assert.ok(Array.isArray(pool) && pool.length >= 13, `${role.title} pool too small: ${pool?.length}`);

    for (const [mins, expectedCount] of [[5, 3], [15, 5], [30, 9], [45, 13]]) {
      const qs = getQuestionsForRole(role.categoryKey, '', 'Mid Level', mins);
      assert.equal(qs.length, expectedCount, `${role.title} @ ${mins}m returned ${qs.length}`);
      const uniqueIds = new Set(qs.map(q => q.id));
      const uniqueTexts = new Set(qs.map(q => normalizeQuestionText(q.question)));
      assert.equal(uniqueIds.size, expectedCount, `${role.title} @ ${mins}m has duplicate IDs`);
      assert.equal(uniqueTexts.size, expectedCount, `${role.title} @ ${mins}m has duplicate question text`);
    }
  }
});

test('custom role pool returns 13 unique role-parameterized questions without text cloning', () => {
  for (const [mins, expectedCount] of [[5, 3], [15, 5], [30, 9], [45, 13]]) {
    const qs = getQuestionsForRole('Other / Custom Role', 'Site Reliability Engineer', 'Senior', mins);
    assert.equal(qs.length, expectedCount);
    const uniqueIds = new Set(qs.map(q => q.id));
    const uniqueTexts = new Set(qs.map(q => normalizeQuestionText(q.question)));
    assert.equal(uniqueIds.size, expectedCount);
    assert.equal(uniqueTexts.size, expectedCount);
    assert.ok(qs.some(q => q.question.includes('Site Reliability Engineer')));
  }
});

test('resolveSetupQuestions pads short resume/custom question lists without duplicates', () => {
  const resumeQs = [
    { id: 'res_1', question: 'Walk me through your Event-Driven Kafka Ledger project.' },
    { id: 'res_2', question: 'How did you optimize PostgreSQL indexing in your internship?' }
  ];

  const resolved45 = resolveSetupQuestions({
    roleCategoryKey: 'Software Developer',
    level: 'Mid Level',
    durationMinutes: 45,
    questionSource: 'resume',
    resumeQuestions: resumeQs
  });
  assert.equal(resolved45.length, 13);
  assert.equal(resolved45[0].id, 'res_1');
  assert.equal(resolved45[1].id, 'res_2');
  assert.equal(new Set(resolved45.map(q => normalizeQuestionText(q.question))).size, 13);

  const customQs = [{ id: 'cust_1', question: 'Explain your custom distributed locking design.' }];
  const resolved30 = resolveSetupQuestions({
    roleCategoryKey: 'Python Developer',
    level: 'Senior',
    durationMinutes: 30,
    questionSource: 'custom',
    customQuestions: customQs
  });
  assert.equal(resolved30.length, 9);
  assert.equal(resolved30[0].id, 'cust_1');
  assert.equal(new Set(resolved30.map(q => normalizeQuestionText(q.question))).size, 9);
});

test('setup state persists non-sensitive selections across refresh and isolates users / invalid payloads', (t) => {
  const originalSessionStorage = globalThis.sessionStorage;
  t.after(() => {
    globalThis.sessionStorage = originalSessionStorage;
  });

  const ssMap = new Map();
  globalThis.sessionStorage = {
    getItem: (k) => (ssMap.has(k) ? ssMap.get(k) : null),
    setItem: (k, v) => ssMap.set(String(k), String(v)),
    removeItem: (k) => ssMap.delete(String(k))
  };

  saveSetupState({
    userId: 'usr_1',
    currentStep: 3,
    selectedRoleId: 'python_developer',
    customRoleTitle: '',
    selectedLevel: 'Senior',
    selectedMode: 'technical',
    selectedPersona: 'priya',
    timerMinutes: 30,
    answerMode: 'manual',
    saveRecording: false,
    activeRoleFilter: 'engineering'
  });

  const restored = loadSetupState('usr_1');
  assert.equal(restored.currentStep, 3);
  assert.equal(restored.selectedRoleId, 'python_developer');
  assert.equal(restored.selectedLevel, 'Senior');
  assert.equal(restored.timerMinutes, 30);

  // Isolated per userId
  assert.equal(loadSetupState('usr_2'), null);

  // Corrupt JSON handled gracefully
  ssMap.set('interviewiq_setup_state_v1', '{bad-json');
  assert.equal(loadSetupState('usr_1'), null);

  clearSetupState();
  assert.equal(loadSetupState('usr_1'), null);
});

test('renderInterviewSetup Step 3 spec card and readiness checklist show identical counts for all durations', (t) => {
  const originalSessionStorage = globalThis.sessionStorage;
  t.after(() => {
    globalThis.sessionStorage = originalSessionStorage;
  });

  const ssMap = new Map();
  globalThis.sessionStorage = {
    getItem: (k) => (ssMap.has(k) ? ssMap.get(k) : null),
    setItem: (k, v) => ssMap.set(String(k), String(v)),
    removeItem: (k) => ssMap.delete(String(k))
  };

  for (const [mins, expectedCount] of [[5, 3], [15, 5], [30, 9], [45, 13]]) {
    saveSetupState({
      userId: 'usr_preview',
      currentStep: 3,
      selectedRoleId: 'software_developer',
      selectedLevel: 'Mid Level',
      timerMinutes: mins,
      activeRoleFilter: 'engineering'
    });

    const container = {
      innerHTML: '',
      querySelector: () => null,
      querySelectorAll: () => []
    };

    renderInterviewSetup(container, { id: 'usr_preview', level: 'Mid Level' }, () => {});
    assert.match(container.innerHTML, new RegExp(`${expectedCount} Qs • ${mins} Mins`));
    assert.match(container.innerHTML, new RegExp(`Rubric Loaded \\(${expectedCount} Questions\\)`));
  }
});
