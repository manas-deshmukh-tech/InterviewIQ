import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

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
    classList: {
      contains(cls) {
        return classSet.has(cls);
      },
      add(...classes) {
        for (const cls of classes) {
          if (cls) classSet.add(cls);
        }
      },
      remove(...classes) {
        for (const cls of classes) {
          classSet.delete(cls);
        }
      },
      toggle(cls, force) {
        if (force === undefined) {
          if (classSet.has(cls)) {
            classSet.delete(cls);
            return false;
          }
          classSet.add(cls);
          return true;
        }
        if (force) {
          classSet.add(cls);
          return true;
        }
        classSet.delete(cls);
        return false;
      }
    },
    contains(target) {
      if (target === this) return true;
      return this.children.some((c) => c.contains(target));
    },
    setAttribute(k, v) {
      const key = k.toLowerCase();
      this.attributes[key] = String(v);
      if (key === 'class') {
        this.className = String(v);
      }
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
            if (sel.startsWith('.')) return child.classList.contains(sel.slice(1));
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

  Object.defineProperty(el, 'className', {
    get() {
      return [...classSet].join(' ');
    },
    set(val) {
      classSet.clear();
      for (const token of String(val || '').split(/\s+/).filter(Boolean)) {
        classSet.add(token);
      }
    }
  });

  Object.defineProperty(el, 'innerHTML', {
    get() {
      return this._innerHTML;
    },
    set(html) {
      this._innerHTML = String(html);
      this.children = [];
      const tagRegex = /<(div|section|article|button|input|select|option|span|h1|h2|h3|h4|p|strong|a|nav|aside|main|header|svg)\b([^>]*)>/gi;
      let match;
      while ((match = tagRegex.exec(this._innerHTML)) !== null) {
        const parsedAttrs = parseAttributes(match[2]);
        this.children.push(createElement(match[1], parsedAttrs));
      }
    }
  });

  return el;
}

const origStorage = globalThis.localStorage;
const origDocument = globalThis.document;
const origWindow = globalThis.window;
const origFetch = globalThis.fetch;

globalThis.localStorage = createMemoryStorage();
globalThis.document = {
  addEventListener() {}
};
globalThis.window = globalThis.window || {};
globalThis.window.SpeechRecognition = undefined;
globalThis.window.webkitSpeechRecognition = undefined;
globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });

const {
  renderAppLayout,
  STORAGE_SIDEBAR_COLLAPSED,
  readSidebarCollapsedPref,
  writeSidebarCollapsedPref
} = await import('../src/modules/appLayout.js');

const TEST_USER = {
  id: 'usr_sidebar_1',
  name: 'Rohan Sharma',
  email: 'rohan@example.com',
  role: 'Candidate'
};

test('InterviewIQ — Collapsible Student Sidebar Behavior, Persistence & Styling', async (t) => {
  t.after(() => {
    globalThis.localStorage = origStorage;
    globalThis.document = origDocument;
    globalThis.window = origWindow;
    globalThis.fetch = origFetch;
  });

  await t.test('1. Preference storage helpers handle defaults, persistence, invalid values, and errors safely', () => {
    const store = createMemoryStorage();
    assert.equal(STORAGE_SIDEBAR_COLLAPSED, 'ai_interview_sidebar_collapsed_v1');
    assert.equal(readSidebarCollapsedPref(store), false);

    assert.equal(writeSidebarCollapsedPref(true, store), true);
    assert.equal(store.getItem(STORAGE_SIDEBAR_COLLAPSED), 'true');
    assert.equal(readSidebarCollapsedPref(store), true);

    assert.equal(writeSidebarCollapsedPref(false, store), true);
    assert.equal(store.getItem(STORAGE_SIDEBAR_COLLAPSED), 'false');
    assert.equal(readSidebarCollapsedPref(store), false);

    // Invalid stored values safely fall back to expanded (false)
    for (const badVal of ['', '1', 'yes', 'collapsed', '{bad-json', 'undefined']) {
      store.setItem(STORAGE_SIDEBAR_COLLAPSED, badVal);
      assert.equal(readSidebarCollapsedPref(store), false);
    }

    // Storage failure does not crash UI or helpers
    const brokenStorage = {
      getItem() {
        throw new Error('Quota/SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      }
    };
    assert.equal(readSidebarCollapsedPref(brokenStorage), false);
    assert.equal(writeSidebarCollapsedPref(true, brokenStorage), false);
    assert.equal(readSidebarCollapsedPref(null), false);
  });

  await t.test('2. Initial expanded state renders branding, icons+labels, aria-expanded=true, and all 6 routes', () => {
    globalThis.localStorage.clear();
    const container = createElement('div', { id: 'app' });

    renderAppLayout(container, {
      currentUser: TEST_USER,
      activeTab: 'dashboard'
    });

    const sidebar = container.querySelector('#app-sidebar');
    const collapseBtn = container.querySelector('#sidebar-collapse-btn');
    const navBtns = container.querySelectorAll('.app-sidebar-nav-item');

    assert.ok(sidebar);
    assert.equal(sidebar.classList.contains('is-collapsed'), false);
    assert.ok(collapseBtn);
    assert.equal(collapseBtn.getAttribute('aria-expanded'), 'true');
    assert.equal(collapseBtn.getAttribute('aria-controls'), 'app-sidebar-nav');
    assert.equal(collapseBtn.getAttribute('aria-label'), 'Collapse sidebar');
    assert.equal(collapseBtn.getAttribute('title'), 'Collapse sidebar');

    assert.deepEqual(
      navBtns.map((b) => b.dataset.tab),
      ['dashboard', 'start_interview', 'my_interviews', 'practice_learn', 'my_preparation', 'my_progress']
    );
    assert.equal(navBtns[0].classList.contains('active'), true);
    assert.equal(navBtns[0].getAttribute('aria-current'), 'page');
    assert.ok(container.querySelector('#app-top-btn-edit-profile'));
    assert.ok(container.querySelector('#app-top-btn-dropdown-logout'));
  });

  await t.test('3. Collapsing & expanding toggles in-place, persists preference, and avoids re-rendering main view', async () => {
    globalThis.localStorage.clear();
    const container = createElement('div', { id: 'app' });

    renderAppLayout(container, {
      currentUser: TEST_USER,
      activeTab: 'dashboard'
    });

    const mainViewMarker = container.querySelector('#subview-dashboard-analytics');
    const collapseBtn = container.querySelector('#sidebar-collapse-btn');
    const sidebar = container.querySelector('#app-sidebar');

    // Collapse
    await collapseBtn.dispatch('click');
    assert.equal(sidebar.classList.contains('is-collapsed'), true);
    assert.equal(collapseBtn.getAttribute('aria-expanded'), 'false');
    assert.equal(collapseBtn.getAttribute('aria-label'), 'Expand sidebar');
    assert.equal(collapseBtn.getAttribute('title'), 'Expand sidebar');
    assert.equal(globalThis.localStorage.getItem(STORAGE_SIDEBAR_COLLAPSED), 'true');
    // Main view node was preserved in place without re-mounting
    assert.strictEqual(container.querySelector('#subview-dashboard-analytics'), mainViewMarker);
    // Stored preference contains no auth tokens or secrets
    assert.equal(globalThis.localStorage.getItem(STORAGE_SIDEBAR_COLLAPSED).includes('Bearer'), false);

    // Expand back
    await collapseBtn.dispatch('click');
    assert.equal(sidebar.classList.contains('is-collapsed'), false);
    assert.equal(collapseBtn.getAttribute('aria-expanded'), 'true');
    assert.equal(collapseBtn.getAttribute('aria-label'), 'Collapse sidebar');
    assert.equal(globalThis.localStorage.getItem(STORAGE_SIDEBAR_COLLAPSED), 'false');
    assert.strictEqual(container.querySelector('#subview-dashboard-analytics'), mainViewMarker);
  });

  await t.test('4. Reload restores collapsed state and keeps all navigation, profile, logout, and active indicators working', async () => {
    globalThis.localStorage.clear();
    globalThis.localStorage.setItem(STORAGE_SIDEBAR_COLLAPSED, 'true');

    const container = createElement('div', { id: 'app' });
    const tabsSeen = [];
    let signOutCalled = false;
    let editProfileCalled = false;

    renderAppLayout(container, {
      currentUser: TEST_USER,
      activeTab: 'dashboard',
      onTabChange: (tab) => tabsSeen.push(tab),
      onSignOut: () => { signOutCalled = true; },
      onEditProfile: () => { editProfileCalled = true; }
    });

    assert.equal(container.querySelector('#app-sidebar').classList.contains('is-collapsed'), true);
    assert.equal(container.querySelector('#sidebar-collapse-btn').getAttribute('aria-expanded'), 'false');

    // Navigate to My Preparation while collapsed
    const prepBtn = container.querySelectorAll('.app-sidebar-nav-item').find((b) => b.dataset.tab === 'my_preparation');
    await prepBtn.dispatch('click');

    assert.equal(tabsSeen.at(-1), 'my_preparation');
    // Still collapsed after tab re-render, and active state + aria-current transferred cleanly
    assert.equal(container.querySelector('#app-sidebar').classList.contains('is-collapsed'), true);
    const activePrep = container.querySelectorAll('.app-sidebar-nav-item').find((b) => b.dataset.tab === 'my_preparation');
    assert.equal(activePrep.classList.contains('active'), true);
    assert.equal(activePrep.getAttribute('aria-current'), 'page');
    assert.ok(container.querySelector('#subview-my-preparation'));

    // Brand link navigates back to dashboard and preserves collapsed state
    await container.querySelector('#sidebar-brand-btn').dispatch('click');
    assert.equal(tabsSeen.at(-1), 'dashboard');
    assert.equal(container.querySelector('#app-sidebar').classList.contains('is-collapsed'), true);

    // Top-right profile & sign out controls work in collapsed state
    await container.querySelector('#app-top-btn-edit-profile').dispatch('click');
    await container.querySelector('#app-top-btn-dropdown-logout').dispatch('click');
    assert.equal(editProfileCalled, true);
    assert.equal(signOutCalled, true);
  });

  await t.test('5. Invalid stored value falls back to expanded UI on initial render', () => {
    globalThis.localStorage.setItem(STORAGE_SIDEBAR_COLLAPSED, 'corrupted_value');
    const container = createElement('div', { id: 'app' });

    renderAppLayout(container, {
      currentUser: TEST_USER,
      activeTab: 'my_progress'
    });

    const sidebar = container.querySelector('#app-sidebar');
    assert.equal(sidebar.classList.contains('is-collapsed'), false);
    assert.equal(container.querySelector('#sidebar-collapse-btn').getAttribute('aria-expanded'), 'true');
  });

  await t.test('6. Tooltips, keyboard semantics, overflow handling, mobile reset, reduced-motion & Light/Dark CSS verified', () => {
    const container = createElement('div', { id: 'app' });
    renderAppLayout(container, {
      currentUser: TEST_USER,
      activeTab: 'dashboard'
    });

    // Native <button type="button"> supports Tab focus and Enter/Space activation
    const collapseBtn = container.querySelector('#sidebar-collapse-btn');
    assert.equal(collapseBtn.tagName, 'BUTTON');
    assert.equal(collapseBtn.getAttribute('type'), 'button');

    const navBtns = container.querySelectorAll('.app-sidebar-nav-item');
    const tooltips = container.querySelectorAll('.app-sidebar-nav-tooltip');
    assert.equal(tooltips.length, 6);
    for (let i = 0; i < navBtns.length; i += 1) {
      assert.equal(navBtns[i].tagName, 'BUTTON');
      assert.equal(navBtns[i].getAttribute('type'), 'button');
      assert.ok(navBtns[i].getAttribute('aria-label'));
      assert.ok(navBtns[i].dataset.tooltip);
      assert.equal(tooltips[i].getAttribute('role'), 'tooltip');
    }

    const cssSrc = fs.readFileSync(path.resolve('src/styles/main.css'), 'utf8').replace(/\r\n/g, '\n');
    // Collapsed geometry + z-index above header so tooltips are never clipped
    assert.ok(cssSrc.includes('.app-sidebar.is-collapsed'));
    assert.ok(cssSrc.includes('overflow: visible;'));
    assert.ok(cssSrc.includes('z-index: 40;'));
    assert.ok(cssSrc.includes('.app-sidebar.is-collapsed .app-sidebar-nav-item:hover .app-sidebar-nav-tooltip'));
    assert.ok(cssSrc.includes('.app-sidebar.is-collapsed .app-sidebar-nav-item:focus-visible .app-sidebar-nav-tooltip'));
    // Light mode contrast rules for sidebar items, collapse button, tooltip, compact brand & footer
    assert.ok(cssSrc.includes('[data-theme="light"] .app-sidebar-collapse-btn'));
    assert.ok(cssSrc.includes('[data-theme="light"] .app-sidebar-nav-item:hover'));
    assert.ok(cssSrc.includes('[data-theme="light"] .app-sidebar-nav-item.active'));
    assert.ok(cssSrc.includes('[data-theme="light"] .app-sidebar-nav-tooltip'));
    assert.ok(cssSrc.includes('[data-theme="light"] .app-sidebar-footer-badge'));
    // Reduced motion support
    assert.ok(cssSrc.includes('.app-sidebar,\n  .app-sidebar-collapse-btn'));
    // Mobile breakpoint overrides keep horizontal bar & hide collapse button/tooltips even if is-collapsed is set
    assert.ok(cssSrc.includes('.app-sidebar.is-collapsed .app-sidebar-nav-label'));
    const mobileIdx = cssSrc.indexOf('@media (max-width: 768px) {\n  .app-sidebar-layout');
    assert.ok(mobileIdx > 0);
    const mobileBlock = cssSrc.slice(mobileIdx, mobileIdx + 2200);
    assert.ok(mobileBlock.includes('.app-sidebar.is-collapsed'));
    assert.ok(mobileBlock.includes('.app-sidebar-collapse-btn'));
    assert.ok(mobileBlock.includes('display: none !important;'));
  });
});
