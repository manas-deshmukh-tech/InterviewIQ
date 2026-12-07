import test from 'node:test';
import assert from 'node:assert/strict';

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

function toCamelCase(attrName) {
  return attrName
    .replace(/^data-/, '')
    .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function parseAttributes(attrString) {
  const attrs = {};
  const attrRegex = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = attrRegex.exec(attrString)) !== null) {
    const key = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[key] = val;
  }
  return attrs;
}

function matchesSimpleSelector(el, selector) {
  if (!el || !selector) return false;
  const trimmed = selector.trim();
  if (!trimmed) return false;

  const attrMatch = trimmed.match(/^([a-zA-Z0-9_-]*)\[([a-zA-Z0-9_-]+)=["']?([^"'\]]+)["']?\]$/);
  if (attrMatch) {
    const [, tag, attr, expected] = attrMatch;
    if (tag && el.tagName !== tag.toUpperCase()) return false;
    return el.attributes[attr.toLowerCase()] === expected;
  }

  if (trimmed.startsWith('#')) {
    return el.id === trimmed.slice(1);
  }
  if (trimmed.startsWith('.')) {
    const cls = trimmed.slice(1);
    return el.classList.includes(cls);
  }
  return el.tagName === trimmed.toUpperCase();
}

function createElement(tagName, attrs = {}) {
  const el = {
    tagName: tagName.toUpperCase(),
    attributes: { ...attrs },
    id: attrs.id || '',
    className: attrs.class || '',
    classList: (attrs.class || '').split(/\s+/).filter(Boolean),
    dataset: {},
    style: {},
    children: [],
    listeners: new Map(),
    _innerHTML: '',
    setAttribute(key, val) {
      const k = key.toLowerCase();
      this.attributes[k] = String(val);
      if (k === 'id') this.id = String(val);
      if (k === 'class') {
        this.className = String(val);
        this.classList = this.className.split(/\s+/).filter(Boolean);
      }
      if (k.startsWith('data-')) {
        this.dataset[toCamelCase(k)] = String(val);
      }
    },
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    click() {
      const handlers = this.listeners.get('click') || [];
      const evt = { preventDefault() {}, stopPropagation() {}, target: this, currentTarget: this };
      for (const fn of handlers) fn(evt);
    },
    contains(target) {
      if (target === this) return true;
      return this.children.some((c) => c.contains(target));
    },
    querySelectorAll(selectorString) {
      const parts = selectorString.split(',').map((s) => s.trim()).filter(Boolean);
      const found = [];
      const seen = new Set();

      const visit = (node) => {
        for (const child of node.children) {
          for (const part of parts) {
            const tokens = part.split(/\s+/).filter(Boolean);
            if (tokens.length === 1 && matchesSimpleSelector(child, tokens[0])) {
              if (!seen.has(child)) {
                seen.add(child);
                found.push(child);
              }
            }
          }
          visit(child);
        }
      };

      visit(this);
      return found;
    },
    querySelector(selectorString) {
      return this.querySelectorAll(selectorString)[0] || null;
    }
  };

  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('data-')) {
      el.dataset[toCamelCase(k)] = v;
    }
  }

  Object.defineProperty(el, 'innerHTML', {
    get() {
      return this._innerHTML;
    },
    set(html) {
      this._innerHTML = String(html);
      this.children = [];
      const stack = [this];
      const voidTags = new Set(['img', 'input', 'br', 'hr', 'meta', 'link', 'path', 'line', 'rect', 'circle', 'polygon', 'polyline']);
      const tagRegex = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9_-]+)\s*>|<([a-zA-Z0-9_-]+)([^>]*?)\s*(\/?)>/g;
      let match;
      while ((match = tagRegex.exec(this._innerHTML)) !== null) {
        if (match[1]) {
          const closing = match[1].toLowerCase();
          if (!voidTags.has(closing) && stack.length > 1) {
            stack.pop();
          }
        } else if (match[2]) {
          const tag = match[2].toLowerCase();
          const attrsObj = parseAttributes(match[3] || '');
          const child = createElement(tag, attrsObj);
          stack[stack.length - 1].children.push(child);
          const selfClosing = match[4] === '/' || voidTags.has(tag);
          if (!selfClosing) {
            stack.push(child);
          }
        }
      }
    }
  });

  return el;
}

if (typeof globalThis.localStorage === 'undefined') {
  globalThis.localStorage = createMemoryStorage();
}
if (typeof globalThis.document === 'undefined') {
  globalThis.document = {
    addEventListener() {},
    documentElement: { setAttribute() {}, classList: { add() {}, remove() {} } },
    body: { classList: { add() {}, remove() {} } }
  };
}
if (typeof globalThis.window === 'undefined') {
  globalThis.window = {
    speechSynthesis: null,
    location: { origin: 'http://localhost:5173', hostname: 'localhost' }
  };
}

const { renderAppLayout } = await import('../src/modules/appLayout.js');

test('InterviewIQ — My Interviews "Start Your First Interview" Navigation Suite', async (t) => {
  const testUser = {
    id: 'usr_empty_test',
    name: 'Test Candidate',
    email: 'candidate@example.com',
    role: 'Candidate'
  };

  await t.test('1. Empty-state button #empty-history-start-btn navigates to Start Interview setup view', () => {
    globalThis.localStorage.clear();
    const container = createElement('div', { id: 'app' });
    const tabChanges = [];
    let startedConfig = null;

    renderAppLayout(container, {
      currentUser: testUser,
      activeTab: 'my_interviews',
      onTabChange: (tab) => tabChanges.push(tab),
      onStartActiveInterview: (cfg) => { startedConfig = cfg; }
    });

    assert.ok(container.innerHTML.includes('No Completed Interviews Yet'));
    const headerNewBtn = container.querySelector('#history-start-btn');
    const emptyStartBtn = container.querySelector('#empty-history-start-btn');
    assert.ok(headerNewBtn, 'Header New Interview button must exist');
    assert.ok(emptyStartBtn, 'Empty-state Start Your First Interview button must exist');
    assert.equal(
      (emptyStartBtn.listeners.get('click') || []).length,
      1,
      'Empty-state button must have exactly one click listener bound'
    );

    emptyStartBtn.click();

    assert.deepEqual(tabChanges, ['start_interview']);
    const setupContainer = container.querySelector('#subview-interview-setup');
    assert.ok(setupContainer, 'Start Interview subview container must render');
    assert.ok(
      setupContainer.innerHTML.includes('Software') || setupContainer.innerHTML.includes('role-selection-card'),
      'Interview setup configuration UI must mount inside #subview-interview-setup'
    );
    assert.equal(startedConfig, null);
  });

  await t.test('2. Header #history-start-btn and Sidebar Start Interview both open the same setup flow', () => {
    globalThis.localStorage.clear();
    const container = createElement('div', { id: 'app' });
    const tabChanges = [];

    renderAppLayout(container, {
      currentUser: testUser,
      activeTab: 'my_interviews',
      onTabChange: (tab) => tabChanges.push(tab)
    });

    // Entry point A: Header "New Interview" button
    const headerNewBtn = container.querySelector('#history-start-btn');
    assert.ok(headerNewBtn);
    headerNewBtn.click();
    assert.equal(tabChanges.at(-1), 'start_interview');
    assert.ok(container.querySelector('#subview-interview-setup'));

    // Navigate back to My Interviews via sidebar, then open Start Interview via sidebar
    const sidebarMyInterviews = container.querySelector('[data-tab="my_interviews"]');
    assert.ok(sidebarMyInterviews);
    sidebarMyInterviews.click();
    assert.equal(tabChanges.at(-1), 'my_interviews');
    assert.ok(container.querySelector('#empty-history-start-btn'));

    const sidebarStartInterview = container.querySelector('[data-tab="start_interview"]');
    assert.ok(sidebarStartInterview);
    sidebarStartInterview.click();
    assert.equal(tabChanges.at(-1), 'start_interview');
    assert.ok(container.querySelector('#subview-interview-setup'));
  });

  await t.test('3. Navigating away, re-rendering, and repeated clicks preserve single-fire behavior', () => {
    globalThis.localStorage.clear();
    const container = createElement('div', { id: 'app' });
    const tabChanges = [];

    renderAppLayout(container, {
      currentUser: testUser,
      activeTab: 'my_interviews',
      onTabChange: (tab) => tabChanges.push(tab)
    });

    // Navigate to Practice & Learn and back to My Interviews
    container.querySelector('[data-tab="practice_learn"]').click();
    container.querySelector('[data-tab="my_interviews"]').click();

    const emptyStartBtn = container.querySelector('#empty-history-start-btn');
    assert.ok(emptyStartBtn);
    assert.equal((emptyStartBtn.listeners.get('click') || []).length, 1);

    // Click twice rapidly on the captured button reference — should navigate only once
    emptyStartBtn.click();
    emptyStartBtn.click();

    assert.deepEqual(tabChanges, ['practice_learn', 'my_interviews', 'start_interview']);
    assert.ok(container.querySelector('#subview-interview-setup'));
  });
});
