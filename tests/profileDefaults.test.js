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
  const el = {
    tagName: tagName.toUpperCase(),
    attributes: { ...attrs },
    id: attrs.id || '',
    className: attrs.class || '',
    value: attrs.value || '',
    textContent: '',
    style: {},
    children: [],
    listeners: new Map(),
    _innerHTML: '',
    remove() {
      this.removed = true;
    },
    setAttribute(key, val) {
      const k = key.toLowerCase();
      this.attributes[k] = String(val);
      if (k === 'id') this.id = String(val);
      if (k === 'class') this.className = String(val);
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
      const trimmed = selector.trim();
      const results = [];
      const visit = (node) => {
        for (const child of node.children) {
          if (trimmed.startsWith('#') && child.id === trimmed.slice(1)) {
            results.push(child);
          } else if (trimmed.startsWith('.') && child.className.split(/\s+/).includes(trimmed.slice(1))) {
            results.push(child);
          }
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
            const closed = stack.pop();
            if (closed.tagName === 'SELECT') {
              const selectedOpt = closed.children.find((o) => 'selected' in o.attributes);
              closed.value = selectedOpt ? (selectedOpt.attributes.value ?? '') : (closed.children[0]?.attributes.value ?? '');
            }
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
const appendedElements = [];
globalThis.document = {
  body: {
    appendChild(el) {
      appendedElements.push(el);
      return el;
    },
    classList: { add() {}, remove() {} }
  },
  documentElement: { setAttribute() {}, classList: { add() {}, remove() {} } },
  createElement(tag) {
    return createElement(tag);
  },
  getElementById(id) {
    return appendedElements.find((e) => !e.removed && e.id === id) || null;
  },
  addEventListener() {}
};

const { authState, STORAGE_AUTH_TOKEN } = await import('../src/modules/auth.js');
const { renderEditProfileModal } = await import('../src/modules/editProfileModal.js');

test('InterviewIQ — Optional Profile Track & Experience Level Suite', async (t) => {
  await t.test('1. authState.setCurrentUser and getCurrentUser preserve null instead of inventing defaults', () => {
    globalThis.localStorage.clear();
    authState.setCurrentUser({
      id: 'usr_unset_1',
      name: 'New Student',
      email: 'newstudent@example.com',
      role: 'Candidate',
      target_role: null,
      level: null
    });

    const cached = authState.getCurrentUser();
    assert.equal(cached.targetRole, null);
    assert.equal(cached.target_role, null);
    assert.equal(cached.level, null);

    // Explicit whitespace must also normalize to null
    authState.setCurrentUser({
      id: 'usr_unset_2',
      name: 'Blank Student',
      email: 'blank@example.com',
      role: 'Candidate',
      target_role: '   ',
      level: ''
    });
    const blankCached = authState.getCurrentUser();
    assert.equal(blankCached.targetRole, null);
    assert.equal(blankCached.level, null);
  });

  await t.test('2. My Profile displays Not set and Edit Profile renders empty inputs when unset', () => {
    appendedElements.length = 0;
    renderEditProfileModal({
      id: 'usr_profile_1',
      name: 'Aarav',
      email: 'aarav@example.com',
      role: 'Candidate',
      targetRole: null,
      level: null
    });

    const root = appendedElements.at(-1);
    assert.ok(root);
    const bodyHtml = root.innerHTML;
    const notSetMatches = bodyHtml.match(/>Not set</g) || [];
    assert.equal(notSetMatches.length, 2, 'Both Target Engineering Track and Experience Level must show Not set');
    assert.equal(bodyHtml.includes('Full Stack Engineer'), false);
    assert.equal(bodyHtml.includes('Mid Level'), false);

    // Switch to Edit Profile
    root.querySelector('#tab-edit-profile').listeners.get('click')[0]();
    const trackInput = root.querySelector('#edit-profile-target-role');
    const levelSelect = root.querySelector('#edit-profile-level');
    assert.equal(trackInput.value, '');
    assert.equal(levelSelect.value, '');
  });

  await t.test('3. Explicit profile values display accurately and clearing persists null', async () => {
    appendedElements.length = 0;
    globalThis.localStorage.clear();
    globalThis.localStorage.setItem(STORAGE_AUTH_TOKEN, 'jwt_test_token');

    const initialUser = {
      id: 'usr_edit_1',
      name: 'Maya Verma',
      email: 'maya@example.com',
      role: 'Candidate',
      targetRole: 'ML Engineer',
      target_role: 'ML Engineer',
      level: 'Senior Level'
    };
    globalThis.localStorage.setItem('ai_interview_users', JSON.stringify([initialUser]));
    authState.setCurrentUser(initialUser);

    const apiBodies = [];
    globalThis.fetch = async (url, options = {}) => {
      if (String(url).includes('/api/auth/user/usr_edit_1')) {
        const body = JSON.parse(options.body);
        apiBodies.push(body);
        const merged = { ...initialUser, ...body };
        return {
          ok: true,
          json: async () => ({ success: true, user: merged })
        };
      }
      return { ok: false, json: async () => ({}) };
    };

    let callbackUser = null;
    renderEditProfileModal(initialUser, (u) => { callbackUser = u; });
    const root = appendedElements.at(-1);
    assert.ok(root.innerHTML.includes('ML Engineer'));
    assert.ok(root.innerHTML.includes('Senior Level'));

    // Open Edit Profile, clear Target Engineering Track & Experience Level, and save
    root.querySelector('#tab-edit-profile').listeners.get('click')[0]();
    root.querySelector('#edit-profile-target-role').value = '';
    root.querySelector('#edit-profile-level').value = '';

    await root.querySelector('#edit-profile-form').dispatch('submit');

    assert.equal(apiBodies.length, 1);
    assert.equal(apiBodies[0].targetRole, null);
    assert.equal(apiBodies[0].target_role, null);
    assert.equal(apiBodies[0].level, null);
    assert.equal(callbackUser.targetRole, null);
    assert.equal(callbackUser.level, null);
    assert.equal(authState.getCurrentUser().targetRole, null);
    assert.equal(authState.getCurrentUser().level, null);
    const updatedBody = root.innerHTML;
    assert.equal((updatedBody.match(/>Not set</g) || []).length, 2);
    assert.equal(root.querySelector('#profile-modal-alert').textContent, 'Profile updated successfully!');
  });

  await t.test('4. Failed API save shows error and does not falsely update displayed profile', async () => {
    appendedElements.length = 0;
    globalThis.localStorage.clear();
    globalThis.localStorage.setItem(STORAGE_AUTH_TOKEN, 'jwt_test_token');

    const originalUser = {
      id: 'usr_fail_1',
      name: 'Dev Patel',
      email: 'dev@example.com',
      role: 'Candidate',
      targetRole: null,
      level: null
    };
    globalThis.localStorage.setItem('ai_interview_users', JSON.stringify([originalUser]));
    authState.setCurrentUser(originalUser);

    globalThis.fetch = async () => ({
      ok: false,
      json: async () => ({ detail: 'Server failed to save profile changes.' })
    });

    let callbackCalled = false;
    renderEditProfileModal(originalUser, () => { callbackCalled = true; }, 'edit');
    const root = appendedElements.at(-1);
    root.querySelector('#edit-profile-target-role').value = 'Software Developer';
    root.querySelector('#edit-profile-level').value = 'Mid Level';

    await root.querySelector('#edit-profile-form').dispatch('submit');

    assert.equal(callbackCalled, false, 'onProfileUpdated must NOT be called when save fails');
    assert.ok(root.querySelector('#edit-profile-form'), 'Modal must stay on edit form on failure');
    assert.equal(authState.getCurrentUser().targetRole, null);
    assert.equal(authState.getCurrentUser().level, null);
    assert.equal(root.querySelector('#profile-modal-alert').textContent, 'Server failed to save profile changes.');
  });

  await t.test('5. appLayout.js and candidateDashboard.js use Not set fallback instead of Full Stack Engineer / Mid Level', () => {
    const appLayoutSrc = fs.readFileSync(path.resolve('src/modules/appLayout.js'), 'utf8');
    const candDashSrc = fs.readFileSync(path.resolve('src/modules/candidateDashboard.js'), 'utf8');

    assert.equal(appLayoutSrc.includes("user.targetRole || 'Not set'"), true);
    assert.equal(appLayoutSrc.includes("user.level || 'Not set'"), true);
    assert.equal(candDashSrc.includes("currentUser.targetRole || 'Not set'"), true);
    assert.equal(candDashSrc.includes("currentUser.level || 'Not set'"), true);
  });

  await t.test('6. Experience Level dropdown uses input-select without inline dark override and preserves options', async () => {
    appendedElements.length = 0;
    globalThis.localStorage.clear();
    globalThis.localStorage.setItem(STORAGE_AUTH_TOKEN, 'jwt_level_theme');

    const user = {
      id: 'usr_level_1',
      name: 'Meera Nair',
      email: 'meera@example.com',
      role: 'Candidate',
      targetRole: 'Data Analyst',
      level: 'Entry Level'
    };
    globalThis.localStorage.setItem('ai_interview_users', JSON.stringify([user]));
    authState.setCurrentUser(user);

    globalThis.fetch = async (url, options = {}) => {
      if (String(url).includes('/api/auth/user/usr_level_1')) {
        const body = JSON.parse(options.body);
        return {
          ok: true,
          json: async () => ({ success: true, user: { ...user, ...body } })
        };
      }
      return { ok: false, json: async () => ({}) };
    };

    renderEditProfileModal(user, null, 'edit');
    const root = appendedElements.at(-1);
    const levelSelect = root.querySelector('#edit-profile-level');
    assert.ok(levelSelect);
    assert.equal(levelSelect.className, 'input-select');
    assert.equal(levelSelect.attributes.style, undefined, 'Must not hardcode inline dark background/color on #edit-profile-level');
    assert.equal(root.innerHTML.includes('#1e293b'), false);

    // Selecting Senior Level saves and stays selected on reopening Edit Profile
    levelSelect.value = 'Senior Level';
    await root.querySelector('#edit-profile-form').dispatch('submit');
    assert.equal(authState.getCurrentUser().level, 'Senior Level');
    assert.equal(root.innerHTML.includes('Senior Level'), true);

    root.querySelector('#tab-edit-profile').listeners.get('click')[0]();
    const reopenedHtml = root.innerHTML;
    assert.equal(reopenedHtml.includes('value="Senior Level" selected'), true);
    assert.equal(reopenedHtml.includes('>Not set</option>'), true);

    const cssSrc = fs.readFileSync(path.resolve('src/styles/main.css'), 'utf8');
    assert.equal(cssSrc.includes('[data-theme="light"] .input-select'), true);
    assert.equal(cssSrc.includes('[data-theme="light"] .input-select option'), true);
    assert.equal(cssSrc.includes('color-scheme: light;'), true);
    assert.equal(cssSrc.includes('color-scheme: dark;'), true);
  });

  await t.test('7. My Profile summary card removes hardcoded dark background and defines Light Mode contrast rules', () => {
    appendedElements.length = 0;
    renderEditProfileModal({
      id: 'usr_summary_1',
      name: 'Swayam Kadam',
      email: 'swayam.very.long.candidate.email.address@interviewiq.example.com',
      role: 'Candidate',
      targetRole: 'Software Developer',
      level: 'Entry Level'
    });

    const root = appendedElements.at(-1);
    const summaryCard = root.querySelector('.profile-summary-card');
    assert.ok(summaryCard);
    assert.equal(summaryCard.attributes.style, undefined);
    assert.equal(root.innerHTML.includes('rgba(15,23,42,0.5)'), false);
    assert.ok(root.querySelector('.profile-summary-name'));
    assert.ok(root.querySelector('.profile-summary-email'));
    assert.ok(root.querySelector('.profile-verified-badge'));
    assert.equal(root.innerHTML.includes('swayam.very.long.candidate.email.address@interviewiq.example.com'), true);

    const cssSrc = fs.readFileSync(path.resolve('src/styles/main.css'), 'utf8');
    assert.equal(cssSrc.includes('.profile-summary-card {'), true);
    assert.equal(cssSrc.includes('[data-theme="light"] .profile-summary-card'), true);
    assert.equal(cssSrc.includes('[data-theme="light"] .profile-summary-name'), true);
    assert.equal(cssSrc.includes('[data-theme="light"] .profile-summary-email'), true);
    assert.equal(cssSrc.includes('[data-theme="light"] .profile-summary-card .role-pill.Candidate'), true);
    assert.equal(cssSrc.includes('[data-theme="light"] .profile-summary-card .profile-verified-badge'), true);
    assert.equal(cssSrc.includes('overflow-wrap: anywhere;'), true);
  });
});
