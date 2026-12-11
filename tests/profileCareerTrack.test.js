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

function parseAttributes(attrString) {
  const attrs = {};
  const attrRegex = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = attrRegex.exec(attrString)) !== null) {
    attrs[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? '';
  }
  return attrs;
}

function parseStyleString(styleStr = '') {
  const styleObj = {};
  String(styleStr)
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .forEach((decl) => {
      const idx = decl.indexOf(':');
      if (idx > 0) {
        const prop = decl.slice(0, idx).trim();
        const val = decl.slice(idx + 1).trim();
        styleObj[prop] = val;
      }
    });
  return styleObj;
}

function createElement(tagName, attrs = {}) {
  const el = {
    tagName: tagName.toUpperCase(),
    attributes: { ...attrs },
    id: attrs.id || '',
    className: attrs.class || '',
    value: attrs.value || '',
    textContent: '',
    style: parseStyleString(attrs.style || ''),
    hidden: Object.prototype.hasOwnProperty.call(attrs, 'hidden'),
    focused: false,
    children: [],
    listeners: new Map(),
    _innerHTML: '',
    focus() {
      this.focused = true;
    },
    remove() {
      this.removed = true;
    },
    setAttribute(key, val) {
      const k = key.toLowerCase();
      this.attributes[k] = String(val);
      if (k === 'id') this.id = String(val);
      if (k === 'class') this.className = String(val);
    },
    getAttribute(key) {
      const k = key.toLowerCase();
      return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null;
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
          } else if (trimmed.toUpperCase() === child.tagName) {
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
      const tagRegex = /<(input|select|option|button|form|div|label|span|textarea)\b([^>]*)(?:\/>|>([\s\S]*?)<\/\1>)?/gi;
      const voidOrSimple = /<(input|select|button|form|div|label|span|textarea|option)\b([^>]*)>/gi;
      let match;
      while ((match = voidOrSimple.exec(this._innerHTML)) !== null) {
        const tag = match[1].toLowerCase();
        const parsedAttrs = parseAttributes(match[2]);
        const child = createElement(tag, parsedAttrs);
        if (tag === 'option') {
          child.selected = Object.prototype.hasOwnProperty.call(parsedAttrs, 'selected');
        }
        this.children.push(child);
      }
      void tagRegex;
      const selects = this.children.filter((c) => c.tagName === 'SELECT');
      for (const selectEl of selects) {
        const idx = this._innerHTML.indexOf(`id="${selectEl.id}"`);
        if (idx >= 0) {
          const closeIdx = this._innerHTML.indexOf('</select>', idx);
          const slice = closeIdx > idx ? this._innerHTML.slice(idx, closeIdx) : '';
          const optRegex = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
          let optMatch;
          let selectedVal = '';
          let firstVal = null;
          const options = [];
          while ((optMatch = optRegex.exec(slice)) !== null) {
            const optAttrs = parseAttributes(optMatch[1]);
            const val = optAttrs.value ?? optMatch[2].trim();
            if (firstVal === null) firstVal = val;
            const isSelected = Object.prototype.hasOwnProperty.call(optAttrs, 'selected');
            if (isSelected) selectedVal = val;
            options.push({ value: val, label: optMatch[2].trim(), selected: isSelected });
          }
          selectEl.options = options;
          selectEl.value = selectedVal || firstVal || '';
        }
      }
    }
  });

  return el;
}

const appendedElements = [];
globalThis.localStorage = createMemoryStorage();
globalThis.document = {
  getElementById: (id) => appendedElements.find((el) => el.id === id) || null,
  createElement: (tag) => createElement(tag),
  body: {
    appendChild(el) {
      appendedElements.push(el);
      return el;
    }
  }
};
globalThis.alert = () => {};

const { authState, STORAGE_AUTH_TOKEN } = await import('../src/modules/auth.js');
const { INTERVIEW_ROLES } = await import('../src/data/questionBank.js');
const {
  CAREER_TRACK_OPTIONS,
  OTHER_CAREER_TRACK_VALUE,
  MAX_CAREER_TRACK_LENGTH,
  resolveCareerTrackSelection,
  resolveCareerTrackSubmitValue,
  renderEditProfileModal
} = await import('../src/modules/editProfileModal.js');

test('Target Career Track dropdown, Other custom option, and validation', async (t) => {
  await t.test('1. Career track options mirror canonical INTERVIEW_ROLES without custom_role', () => {
    const expected = INTERVIEW_ROLES.filter((r) => r.id !== 'custom_role').map((r) => r.title);
    assert.deepEqual(CAREER_TRACK_OPTIONS, expected);
    assert.equal(CAREER_TRACK_OPTIONS.length, 12);
    assert.equal(CAREER_TRACK_OPTIONS.includes('Software Developer'), true);
    assert.equal(CAREER_TRACK_OPTIONS.includes('AI/ML Engineer'), true);
    assert.equal(CAREER_TRACK_OPTIONS.includes('HR Interview'), true);
  });

  await t.test('2. Helper resolveCareerTrackSelection and resolveCareerTrackSubmitValue handle all states', () => {
    assert.deepEqual(resolveCareerTrackSelection(null), {
      selectedOption: '',
      customTrack: '',
      isCustom: false
    });
    assert.deepEqual(resolveCareerTrackSelection('Data Scientist'), {
      selectedOption: 'Data Scientist',
      customTrack: '',
      isCustom: false
    });
    assert.deepEqual(resolveCareerTrackSelection('Full Stack Engineer'), {
      selectedOption: OTHER_CAREER_TRACK_VALUE,
      customTrack: 'Full Stack Engineer',
      isCustom: true
    });

    assert.deepEqual(resolveCareerTrackSubmitValue('', 'Ignored'), {
      valid: true,
      value: null,
      error: null
    });
    assert.deepEqual(resolveCareerTrackSubmitValue('Python Developer', 'Stale Custom'), {
      valid: true,
      value: 'Python Developer',
      error: null
    });
    assert.equal(resolveCareerTrackSubmitValue(OTHER_CAREER_TRACK_VALUE, '   ').valid, false);
    assert.deepEqual(resolveCareerTrackSubmitValue(OTHER_CAREER_TRACK_VALUE, '  Cloud Architect  '), {
      valid: true,
      value: 'Cloud Architect',
      error: null
    });
    assert.equal(
      resolveCareerTrackSubmitValue(OTHER_CAREER_TRACK_VALUE, 'A'.repeat(MAX_CAREER_TRACK_LENGTH + 1)).valid,
      false
    );
  });

  await t.test('3. Label reads Target Career Track and unset profile shows placeholder + hidden custom field', () => {
    appendedElements.length = 0;
    renderEditProfileModal({
      id: 'usr_track_1',
      name: 'Riya Kapoor',
      email: 'riya@example.com',
      role: 'Candidate',
      targetRole: null,
      level: null
    });

    const root = appendedElements.at(-1);
    assert.equal(root.innerHTML.includes('Target Career Track'), true);
    assert.equal(root.innerHTML.includes('Target Engineering Track'), false);
    assert.equal(root.innerHTML.includes('>Not set<'), true);

    root.querySelector('#tab-edit-profile').listeners.get('click')[0]();
    assert.equal(root.innerHTML.includes('Target Career Track'), true);
    assert.equal(root.innerHTML.includes('Target Engineering Track'), false);

    const select = root.querySelector('#edit-profile-target-role');
    assert.equal(select.value, '');
    assert.equal(select.options[0].label, 'Select your target career track');
    assert.equal(select.options.at(-1).label, 'Other');
    assert.equal(select.options.at(-1).value, OTHER_CAREER_TRACK_VALUE);

    const customGroup = root.querySelector('#custom-target-role-group');
    assert.equal(customGroup.style.display, 'none');
    assert.equal(customGroup.getAttribute('aria-hidden'), 'true');
  });

  await t.test('4. Selecting Other reveals custom field, rejects empty custom input, and saves valid custom track', async () => {
    appendedElements.length = 0;
    globalThis.localStorage.clear();
    globalThis.localStorage.setItem(STORAGE_AUTH_TOKEN, 'jwt_token_1');

    const user = {
      id: 'usr_track_2',
      name: 'Arjun Mehta',
      email: 'arjun@example.com',
      role: 'Candidate',
      targetRole: null,
      level: 'Entry Level'
    };
    globalThis.localStorage.setItem('ai_interview_users', JSON.stringify([user]));
    authState.setCurrentUser(user);

    const apiPayloads = [];
    globalThis.fetch = async (url, opts = {}) => {
      if (String(url).includes('/api/auth/user/usr_track_2')) {
        const body = JSON.parse(opts.body);
        apiPayloads.push(body);
        return {
          ok: true,
          json: async () => ({
            success: true,
            user: { ...user, ...body }
          })
        };
      }
      return { ok: false, json: async () => ({}) };
    };

    renderEditProfileModal(user, null, 'edit');
    const root = appendedElements.at(-1);
    const select = root.querySelector('#edit-profile-target-role');
    const customGroup = root.querySelector('#custom-target-role-group');
    const customInput = root.querySelector('#edit-profile-target-role-custom');

    select.value = OTHER_CAREER_TRACK_VALUE;
    await select.dispatch('change');
    assert.equal(customGroup.style.display, 'flex');
    assert.equal(customGroup.getAttribute('aria-hidden'), 'false');
    assert.equal(customInput.focused, true);

    // Empty custom input must fail validation without hitting backend
    customInput.value = '   ';
    await root.querySelector('#edit-profile-form').dispatch('submit');
    assert.equal(apiPayloads.length, 0);
    assert.equal(root.querySelector('#profile-modal-alert').textContent, 'Please enter your target career track.');

    // Valid custom input persists trimmed value
    customInput.value = '  Robotics Software Engineer  ';
    await root.querySelector('#edit-profile-form').dispatch('submit');
    assert.equal(apiPayloads.length, 1);
    assert.equal(apiPayloads[0].targetRole, 'Robotics Software Engineer');
    assert.equal(authState.getCurrentUser().targetRole, 'Robotics Software Engineer');
    assert.equal(root.innerHTML.includes('Robotics Software Engineer'), true);

    // Re-opening Edit Profile pre-selects Other and populates the saved custom track
    root.querySelector('#tab-edit-profile').listeners.get('click')[0]();
    assert.equal(root.querySelector('#edit-profile-target-role').value, OTHER_CAREER_TRACK_VALUE);
    assert.equal(root.querySelector('#custom-target-role-group').style.display, 'flex');
    assert.equal(root.querySelector('#edit-profile-target-role-custom').value, 'Robotics Software Engineer');
  });

  await t.test('5. Switching from Other to predefined option hides custom input and ignores stale custom text', async () => {
    appendedElements.length = 0;
    globalThis.localStorage.clear();
    globalThis.localStorage.setItem(STORAGE_AUTH_TOKEN, 'jwt_token_2');

    const user = {
      id: 'usr_track_3',
      name: 'Naina Singh',
      email: 'naina@example.com',
      role: 'Candidate',
      targetRole: 'Full Stack Engineer',
      level: 'Mid Level'
    };
    globalThis.localStorage.setItem('ai_interview_users', JSON.stringify([user]));
    authState.setCurrentUser(user);

    const apiPayloads = [];
    globalThis.fetch = async (url, opts = {}) => {
      const body = JSON.parse(opts.body);
      apiPayloads.push(body);
      return {
        ok: true,
        json: async () => ({ success: true, user: { ...user, ...body } })
      };
    };

    renderEditProfileModal(user, null, 'edit');
    const root = appendedElements.at(-1);
    const select = root.querySelector('#edit-profile-target-role');
    const customGroup = root.querySelector('#custom-target-role-group');
    const customInput = root.querySelector('#edit-profile-target-role-custom');

    // Legacy value opens with Other selected and custom text pre-filled
    assert.equal(select.value, OTHER_CAREER_TRACK_VALUE);
    assert.equal(customGroup.style.display, 'flex');
    assert.equal(customInput.value, 'Full Stack Engineer');

    // Switch to predefined Data Analyst without clearing custom input manually
    select.value = 'Data Analyst';
    await select.dispatch('change');
    assert.equal(customGroup.style.display, 'none');
    assert.equal(customGroup.getAttribute('aria-hidden'), 'true');

    await root.querySelector('#edit-profile-form').dispatch('submit');
    assert.equal(apiPayloads.length, 1);
    assert.equal(apiPayloads[0].targetRole, 'Data Analyst');
    assert.equal(authState.getCurrentUser().targetRole, 'Data Analyst');
  });

  await t.test('6. Updating only Full Name preserves existing custom track and Cancel discards unsaved edits', async () => {
    appendedElements.length = 0;
    globalThis.localStorage.clear();
    globalThis.localStorage.setItem(STORAGE_AUTH_TOKEN, 'jwt_token_3');

    const user = {
      id: 'usr_track_4',
      name: 'Kabir Sen',
      email: 'kabir@example.com',
      role: 'Candidate',
      targetRole: 'Backend Systems Architect',
      level: 'Senior Level'
    };
    globalThis.localStorage.setItem('ai_interview_users', JSON.stringify([user]));
    authState.setCurrentUser(user);

    const apiPayloads = [];
    globalThis.fetch = async (url, opts = {}) => {
      const body = JSON.parse(opts.body);
      apiPayloads.push(body);
      return {
        ok: true,
        json: async () => ({ success: true, user: { ...user, ...body } })
      };
    };

    renderEditProfileModal(user, null, 'edit');
    const root = appendedElements.at(-1);

    // Change dropdown locally then click Cancel -> restores original state on reopen
    const select = root.querySelector('#edit-profile-target-role');
    select.value = 'Java Developer';
    await select.dispatch('change');
    root.querySelector('#btn-cancel-edit-profile').listeners.get('click')[0]();
    assert.equal(root.innerHTML.includes('Backend Systems Architect'), true);

    // Reopen Edit Profile and update only Full Name
    root.querySelector('#tab-edit-profile').listeners.get('click')[0]();
    assert.equal(root.querySelector('#edit-profile-target-role').value, OTHER_CAREER_TRACK_VALUE);
    assert.equal(root.querySelector('#edit-profile-target-role-custom').value, 'Backend Systems Architect');
    root.querySelector('#edit-profile-name').value = 'Kabir S.';

    await root.querySelector('#edit-profile-form').dispatch('submit');
    assert.equal(apiPayloads.length, 1);
    assert.equal(apiPayloads[0].name, 'Kabir S.');
    assert.equal(apiPayloads[0].targetRole, 'Backend Systems Architect');
  });
});
