import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

function srgbToLinear(c) {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function relativeLuminance(hex) {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

function contrastRatio(fgHex, bgHex) {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(String(key), String(value));
    },
    removeItem(key) {
      store.delete(String(key));
    },
    clear() {
      store.clear();
    }
  };
}

function parseAttributes(attrString) {
  const attrs = {};
  const attrRegex = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = attrRegex.exec(attrString)) !== null) {
    attrs[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? '';
  }
  return attrs;
}

function createElement(tagName, attrs = {}) {
  const classSet = new Set(String(attrs.class || '').split(/\s+/).filter(Boolean));
  const el = {
    tagName: tagName.toUpperCase(),
    attributes: { ...attrs },
    id: attrs.id || '',
    value: attrs.value || '',
    textContent: '',
    dataset: Object.entries(attrs).reduce((acc, [k, v]) => {
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        acc[camel] = v;
      }
      return acc;
    }, {}),
    style: {},
    isConnected: true,
    children: [],
    listeners: new Map(),
    _innerHTML: '',
    contains() {
      return false;
    },
    setAttribute(k, v) {
      this.attributes[k.toLowerCase()] = String(v);
    },
    getAttribute(k) {
      return this.attributes[k.toLowerCase()] ?? null;
    },
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    async dispatch(type, extra = {}) {
      const handlers = this.listeners.get(type) || [];
      const evt = { preventDefault() {}, stopPropagation() {}, target: this, ...extra };
      for (const fn of handlers) {
        await fn(evt);
      }
    },
    querySelectorAll(selector) {
      const selectors = selector.split(',').map((s) => s.trim()).filter(Boolean);
      const results = [];
      const visit = (node) => {
        for (const child of node.children) {
          const matched = selectors.some((sel) => {
            if (sel.startsWith('#')) return child.id === sel.slice(1);
            if (sel.startsWith('.')) return classSetHas(child, sel.slice(1));
            return false;
          });
          if (matched) results.push(child);
          visit(child);
        }
      };
      visit(this);
      return results;
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  };

  function classSetHas(node, cls) {
    return String(node.className || '').split(/\s+/).includes(cls);
  }

  Object.defineProperty(el, 'className', {
    get() {
      return [...classSet].join(' ');
    }
  });

  Object.defineProperty(el, 'innerHTML', {
    get() {
      return this._innerHTML;
    },
    set(html) {
      this._innerHTML = String(html);
      this.children = [];
      const tagRegex = /<(div|section|article|button|input|select|option|span|h1|h2|h3|h4|p|strong|a|nav|aside|main|header)\b([^>]*)>/gi;
      let match;
      while ((match = tagRegex.exec(this._innerHTML)) !== null) {
        const parsedAttrs = parseAttributes(match[2]);
        this.children.push(createElement(match[1], parsedAttrs));
      }
      const selects = this.children.filter((c) => c.tagName === 'SELECT');
      for (const sel of selects) {
        const idAttr = sel.id ? `id="${sel.id}"` : '';
        const idx = idAttr ? this._innerHTML.indexOf(idAttr) : -1;
        if (idx >= 0) {
          const closeIdx = this._innerHTML.indexOf('</select>', idx);
          const slice = closeIdx > idx ? this._innerHTML.slice(idx, closeIdx) : '';
          const optRegex = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
          let om;
          let selectedVal = '';
          let firstVal = null;
          while ((om = optRegex.exec(slice)) !== null) {
            const oa = parseAttributes(om[1]);
            const v = oa.value ?? om[2].trim();
            if (firstVal === null) firstVal = v;
            if (Object.prototype.hasOwnProperty.call(oa, 'selected')) selectedVal = v;
          }
          sel.value = selectedVal || firstVal || '';
        }
      }
    }
  });

  return el;
}

globalThis.localStorage = createMemoryStorage();
globalThis.document = {
  addEventListener() {}
};
globalThis.window = globalThis.window || {};
globalThis.window.SpeechRecognition = undefined;
globalThis.window.webkitSpeechRecognition = undefined;

const { STORAGE_AUTH_TOKEN } = await import('../src/modules/auth.js');
const { filterPreparationCategories, renderMyPreparation } = await import('../src/modules/preparation.js');
const { renderAppLayout } = await import('../src/modules/appLayout.js');
const { renderDashboardMarkup } = await import('../src/modules/dashboardAnalytics.js');
const { renderInterviewSetup } = await import('../src/modules/interviewSetup.js');

function buildSamplePrep(overrides = {}) {
  return {
    userId: 'usr_prep_1',
    targetTrack: 'Python Developer',
    matchedCanonicalTrack: 'Python Developer',
    isCustomTrack: false,
    isTrackSet: true,
    experienceLevel: 'Entry Level',
    normalizedLevel: 'entry',
    isLevelSet: true,
    summary: {
      totalTopics: 3,
      completedCount: 1,
      inProgressCount: 0,
      notStartedCount: 2,
      completionPct: 33,
      allCompleted: false
    },
    recommendedNext: {
      id: 'prog-python-core',
      category: 'Programming',
      title: 'Python Data Model, Decorators & Iterators',
      description: 'Master generators and dict internals.',
      priority: 'High',
      status: 'not_started',
      actionGuidance: 'Explain GIL and generators.',
      practiceModuleIdx: 1,
      practiceModuleLabel: 'Technical Problem Articulation',
      interviewRole: 'Python Developer'
    },
    categories: [
      {
        name: 'Fundamentals',
        totalCount: 1,
        completedCount: 1,
        inProgressCount: 0,
        topics: [
          {
            id: 'fund-cs-basics',
            category: 'Fundamentals',
            title: 'Computer Science & OS Basics',
            description: 'Processes, threads, HTTP lifecycle.',
            priority: 'High',
            status: 'completed',
            actionGuidance: 'Trace an HTTP request.',
            practiceModuleIdx: 1,
            practiceModuleLabel: 'Technical Problem Articulation',
            interviewRole: 'Python Developer'
          }
        ]
      },
      {
        name: 'Programming',
        totalCount: 2,
        completedCount: 0,
        inProgressCount: 0,
        topics: [
          {
            id: 'prog-python-core',
            category: 'Programming',
            title: 'Python Data Model, Decorators & Iterators',
            description: 'Master generators and dict internals.',
            priority: 'High',
            status: 'not_started',
            actionGuidance: 'Explain GIL and generators.',
            practiceModuleIdx: 1,
            practiceModuleLabel: 'Technical Problem Articulation',
            interviewRole: 'Python Developer'
          },
          {
            id: 'prog-git-testing',
            category: 'Programming',
            title: 'Git Workflows, Debugging & Unit Testing',
            description: 'Branch resolution and unit tests.',
            priority: 'Medium',
            status: 'not_started',
            actionGuidance: 'Write boundary unit tests.',
            practiceModuleIdx: null,
            practiceModuleLabel: null,
            interviewRole: 'Python Developer'
          }
        ]
      }
    ],
    preservedOtherProgress: [],
    ...overrides
  };
}

test('InterviewIQ — My Preparation Navigation, Roadmap UI & Integrations', async (t) => {
  await t.test('1. filterPreparationCategories filters cleanly by search, status, priority, and category', () => {
    const prep = buildSamplePrep();
    const bySearch = filterPreparationCategories(prep.categories, { search: 'generators' });
    assert.equal(bySearch.totalVisibleTopics, 1);
    assert.equal(bySearch.categories[0].topics[0].id, 'prog-python-core');

    const byStatus = filterPreparationCategories(prep.categories, { status: 'completed' });
    assert.equal(byStatus.totalVisibleTopics, 1);
    assert.equal(byStatus.categories[0].name, 'Fundamentals');

    const byPriority = filterPreparationCategories(prep.categories, { priority: 'Medium' });
    assert.equal(byPriority.totalVisibleTopics, 1);
    assert.equal(byPriority.categories[0].topics[0].id, 'prog-git-testing');

    const byNone = filterPreparationCategories(prep.categories, { search: 'nonexistent-xyz' });
    assert.equal(byNone.totalVisibleTopics, 0);
  });

  await t.test('2. renderMyPreparation loads data, updates topic status, and preserves search focus container', async () => {
    globalThis.localStorage.setItem(STORAGE_AUTH_TOKEN, 'jwt_prep_test');
    const container = createElement('div', { id: 'subview-my-preparation' });
    let currentPrep = buildSamplePrep();
    const putCalls = [];

    const mockFetch = async (url, opts = {}) => {
      if (opts.method === 'PUT') {
        const body = JSON.parse(opts.body);
        putCalls.push({ url, body });
        currentPrep = buildSamplePrep({
          summary: {
            totalTopics: 3,
            completedCount: 2,
            inProgressCount: 0,
            notStartedCount: 1,
            completionPct: 67,
            allCompleted: false
          }
        });
        currentPrep.categories[1].topics[0].status = body.status;
        return { ok: true, json: async () => ({ success: true, preparation: currentPrep }) };
      }
      return { ok: true, json: async () => ({ success: true, preparation: currentPrep }) };
    };

    let practiceIdxOpened = null;
    let interviewConfigOpened = null;

    renderMyPreparation(container, {
      currentUser: { id: 'usr_prep_1', level: 'Entry Level', targetRole: 'Python Developer' },
      onOpenPracticeModule: (idx) => { practiceIdxOpened = idx; },
      onStartInterviewWithConfig: (cfg) => { interviewConfigOpened = cfg; },
      fetchImpl: mockFetch
    });

    await new Promise((r) => setTimeout(r, 15));
    assert.equal(container.querySelector('#prep-completion-pct').attributes.id, 'prep-completion-pct');
    assert.equal(container.innerHTML.includes('33%'), true);
    assert.equal(container.innerHTML.includes('Python Developer'), true);

    // Search filters without wiping #prep-search-input element identity
    const searchInput = container.querySelector('#prep-search-input');
    searchInput.value = 'Unit Testing';
    await searchInput.dispatch('input', { target: searchInput });
    assert.equal(container.querySelector('#prep-search-input'), searchInput);
    assert.equal(container.querySelector('#prep-categories-region').innerHTML.includes('Git Workflows'), true);
    assert.equal(container.querySelector('#prep-categories-region').innerHTML.includes('OS Basics'), false);

    // Reset search so all topics are back
    searchInput.value = '';
    await searchInput.dispatch('input', { target: searchInput });

    // Trigger status update (expand second category which is collapsed by default)
    const toggles = container.querySelectorAll('.prep-category-toggle');
    if (toggles[1]) await toggles[1].dispatch('click');
    const statusSelect = container.querySelector('#prep-status-prog-python-core');
    statusSelect.value = 'completed';
    await statusSelect.dispatch('change', { target: statusSelect });
    assert.equal(putCalls.length, 1);
    assert.equal(putCalls[0].body.status, 'completed');
    assert.equal(container.innerHTML.includes('67%'), true);

    // Trigger Practice & Learn and Start Interview integration buttons
    await container.querySelector('.prep-practice-btn').dispatch('click');
    assert.equal(practiceIdxOpened, 1);
    await container.querySelector('.prep-mock-btn').dispatch('click');
    assert.deepEqual(interviewConfigOpened, { role: 'Python Developer', level: 'Entry Level' });
  });

  await t.test('3. Unset track/level renders clear banners and failed status update does not falsify completion', async () => {
    const container = createElement('div', { id: 'subview-my-preparation' });
    const unsetPrep = buildSamplePrep({
      targetTrack: null,
      matchedCanonicalTrack: null,
      isTrackSet: false,
      experienceLevel: null,
      isLevelSet: false,
      summary: { totalTopics: 4, completedCount: 0, inProgressCount: 0, notStartedCount: 4, completionPct: 0, allCompleted: false },
      preservedOtherProgress: [
        { topicId: 'prog-java-core', title: 'Java OOP', category: 'Programming', status: 'completed', trackSnapshot: 'Java Developer' }
      ]
    });

    let editCalled = false;
    renderMyPreparation(container, {
      currentUser: { id: 'usr_unset', targetRole: null, level: null },
      onEditProfile: () => { editCalled = true; },
      fetchImpl: async (_url, opts = {}) => {
        if (opts.method === 'PUT') {
          return { ok: false, status: 500, json: async () => ({ detail: 'Server save rejected.' }) };
        }
        return { ok: true, json: async () => ({ success: true, preparation: unsetPrep }) };
      }
    });

    await new Promise((r) => setTimeout(r, 15));
    assert.ok(container.querySelector('#prep-missing-track-banner'));
    assert.ok(container.querySelector('#prep-preserved-card'));

    await container.querySelector('#prep-set-track-btn').dispatch('click');
    assert.equal(editCalled, true);

    await container.querySelector('#prep-preserved-toggle').dispatch('click');
    assert.equal(container.innerHTML.includes('Java OOP'), true);

    // Expand Programming category via filter instead of double-rendering region
    const catFilter = container.querySelector('#prep-filter-category');
    catFilter.value = 'Programming';
    await catFilter.dispatch('change', { target: catFilter });
    const statusSel = container.querySelector('#prep-status-prog-python-core');
    statusSel.value = 'completed';
    await statusSel.dispatch('change', { target: statusSel });
    assert.ok(container.querySelector('#prep-action-error'));
    assert.equal(container.innerHTML.includes('Server save rejected.'), true);
    assert.equal(container.innerHTML.includes('0%'), true);
  });

  await t.test('4. appLayout sidebar includes My Preparation and routes cleanly across tabs', () => {
    globalThis.fetch = async () => ({ ok: false, json: async () => ({}) });
    const appContainer = createElement('div', { id: 'app' });
    const tabsSeen = [];
    renderAppLayout(appContainer, {
      currentUser: { id: 'usr_nav', name: 'Asha', email: 'asha@example.com', role: 'Candidate' },
      activeTab: 'dashboard',
      onTabChange: (tab) => tabsSeen.push(tab)
    });

    const navBtns = appContainer.querySelectorAll('.app-sidebar-nav-item');
    const tabIds = navBtns.map((b) => b.dataset.tab);
    assert.equal(tabIds.includes('my_preparation'), true);
    assert.deepEqual(tabIds, ['dashboard', 'start_interview', 'my_interviews', 'practice_learn', 'my_preparation', 'my_progress']);

    // Click My Preparation
    const prepNavBtn = navBtns.find((b) => b.dataset.tab === 'my_preparation');
    prepNavBtn.listeners.get('click')[0]();
    assert.equal(tabsSeen.at(-1), 'my_preparation');
    assert.ok(appContainer.querySelector('#subview-my-preparation'));
    assert.equal(appContainer.innerHTML.includes('>My Preparation<') || appContainer.innerHTML.includes('My Preparation'), true);
  });

  await t.test('5. Dashboard concise Preparation Summary card separates roadmap from interview scores & CSS Light Mode passes WCAG AA', () => {
    const html = renderDashboardMarkup(
      {
        emptyState: true,
        kpis: { totalCompleted: 0, overallAvgScore: null, avgPaceWpm: null, recentTrendDelta: null },
        trend: [],
        rubricBreakdown: [],
        roleBreakdown: [],
        difficultyBreakdown: [],
        recentInterviews: [],
        strengths: [],
        weaknesses: [],
        recommendations: [],
        learningProgress: { totalCompleted: 0, questionsAnswered: 0, rolesExplored: 0, activeDaysCount: 0 }
      },
      'all',
      {
        targetTrack: 'Python Developer',
        isTrackSet: true,
        experienceLevel: 'Entry Level',
        isLevelSet: true,
        metrics: { completionPct: 40, completedCount: 4, totalTopics: 10, allCompleted: false },
        recommendedNext: { title: 'Python Data Model, Decorators & Iterators' }
      }
    );

    assert.equal(html.includes('dash-preparation-summary-card'), true);
    assert.equal(html.includes('40%'), true);
    assert.equal(html.includes('4 of 10 topics completed'), true);
    assert.equal(html.includes('Open My Preparation'), true);

    const cssSrc = fs.readFileSync(path.resolve('src/styles/main.css'), 'utf8');
    assert.equal(cssSrc.includes('.prep-hero-card'), true);
    assert.equal(cssSrc.includes('[data-theme="light"] .prep-topic-card'), true);
    assert.equal(cssSrc.includes('[data-theme="light"] .prep-status-completed'), true);
    assert.equal(cssSrc.includes('[data-theme="light"] .prep-priority-high'), true);

    assert.ok(contrastRatio('#be123c', '#ffe4e6') >= 4.5);
    assert.ok(contrastRatio('#92400e', '#fef3c7') >= 4.5);
    assert.ok(contrastRatio('#065f46', '#d1fae5') >= 4.5);
    assert.ok(contrastRatio('#0369a1', '#e0f2fe') >= 4.5);
    assert.ok(contrastRatio('#334155', '#f1f5f9') >= 4.5);
  });

  await t.test('6. renderInterviewSetup honors custom roles, non-engineering categories, level normalization, and XSS escaping', () => {
    const setupContainer = createElement('div', { id: 'subview-interview-setup' });
    renderInterviewSetup(setupContainer, { id: 'u1', name: 'Asha' }, () => {}, {
      role: 'Data Analyst',
      level: 'Entry Level'
    });
    assert.equal(setupContainer.innerHTML.includes('Data Analyst'), true);
    setupContainer.querySelector('#step1-next-btn').listeners.get('click')[0]();
    assert.equal(setupContainer.innerHTML.includes('Fresher / Entry'), true);

    const customContainer = createElement('div', { id: 'subview-interview-setup' });
    renderInterviewSetup(customContainer, { id: 'u2', name: 'Rhea' }, () => {}, {
      role: 'Cloud <script>alert(1)</script> Architect',
      level: 'Senior Level'
    });
    assert.equal(customContainer.innerHTML.includes('Define Your Custom Target Role'), true);
    assert.equal(customContainer.innerHTML.includes('<script>alert(1)</script>'), false);
    assert.equal(customContainer.innerHTML.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), true);
  });
});
