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

function createElement(tagName, attrs = {}) {
  const el = {
    tagName: tagName.toUpperCase(),
    attributes: { ...attrs },
    id: attrs.id || '',
    className: attrs.class || '',
    value: attrs.value || '',
    src: attrs.src || '',
    disabled: 'disabled' in attrs,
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
const {
  renderEditProfileModal,
  buildInitialsAvatarUrl,
  validateAvatarFile,
  MAX_AVATAR_FILE_BYTES
} = await import('../src/modules/editProfileModal.js');

test('InterviewIQ — Edit Profile "Generate Avatar" Button Suite', async (t) => {
  await t.test('1. Edit Profile labels button "Generate Avatar" (not vague "Generate") alongside Upload Photo', () => {
    delete globalThis.Image;
    appendedElements.length = 0;

    renderEditProfileModal({
      id: 'usr_av_1',
      name: 'Swayam Kadam',
      email: 'swayam@example.com',
      role: 'Candidate',
      avatar: null
    }, null, 'edit');

    const root = appendedElements.at(-1);
    assert.ok(root.innerHTML.includes('Upload Photo'));
    assert.ok(root.innerHTML.includes('Generate Avatar'));
    assert.equal(/>Generate</.test(root.innerHTML), false);
    assert.ok(root.querySelector('#btn-generate-avatar'));
  });

  await t.test('2. Clicking Generate Avatar creates a valid DiceBear initials avatar URL and persists on Save', async () => {
    delete globalThis.Image;
    appendedElements.length = 0;
    globalThis.localStorage.clear();
    globalThis.localStorage.setItem(STORAGE_AUTH_TOKEN, 'jwt_avatar_test');

    const baseUser = {
      id: 'usr_av_2',
      name: 'Aarav Sharma',
      email: 'aarav@example.com',
      role: 'Candidate',
      targetRole: 'Backend Engineer',
      level: 'Mid Level',
      avatar: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150'
    };
    globalThis.localStorage.setItem('ai_interview_users', JSON.stringify([baseUser]));
    authState.setCurrentUser(baseUser);

    let putPayload = null;
    globalThis.fetch = async (url, options = {}) => {
      if (String(url).includes('/api/auth/user/usr_av_2')) {
        putPayload = JSON.parse(options.body);
        return {
          ok: true,
          json: async () => ({ success: true, user: { ...baseUser, ...putPayload } })
        };
      }
      return { ok: false, json: async () => ({}) };
    };

    let updatedCallback = null;
    renderEditProfileModal(baseUser, (u) => { updatedCallback = u; }, 'edit');
    const root = appendedElements.at(-1);

    await root.querySelector('#btn-generate-avatar').dispatch('click');
    const previewImg = root.querySelector('#profile-avatar-img');
    assert.equal(previewImg.src, buildInitialsAvatarUrl('Aarav Sharma', '0284c7'));

    // Second click rotates color cleanly while keeping pure initials seed
    await root.querySelector('#btn-generate-avatar').dispatch('click');
    assert.equal(previewImg.src, buildInitialsAvatarUrl('Aarav Sharma', '4f46e5'));

    // Save persists generated avatar without touching unrelated targetRole or level
    await root.querySelector('#edit-profile-form').dispatch('submit');
    assert.equal(putPayload.avatar, previewImg.src);
    assert.equal(putPayload.targetRole, 'Backend Engineer');
    assert.equal(putPayload.level, 'Mid Level');
    assert.equal(updatedCallback.avatar, previewImg.src);
    assert.equal(authState.getCurrentUser().avatar, previewImg.src);
  });

  await t.test('3. Uploaded custom photo requires confirmation before replacing and Cancel restores saved avatar', async () => {
    delete globalThis.Image;
    appendedElements.length = 0;

    const uploadedDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
    const userWithUpload = {
      id: 'usr_av_3',
      name: 'Neha Rao',
      email: 'neha@example.com',
      role: 'Candidate',
      avatar: uploadedDataUrl
    };

    renderEditProfileModal(userWithUpload, null, 'edit');
    const root = appendedElements.at(-1);

    // First click on Generate Avatar must ask confirmation rather than overwriting uploaded photo
    await root.querySelector('#btn-generate-avatar').dispatch('click');
    assert.ok(root.querySelector('#avatar-replace-confirm'));
    assert.equal(root.querySelector('#profile-avatar-img').src, uploadedDataUrl);

    // Keeping photo dismisses confirmation and preserves upload
    await root.querySelector('#btn-cancel-generate-avatar').dispatch('click');
    assert.equal(root.querySelector('#avatar-replace-confirm'), null);
    assert.equal(root.querySelector('#profile-avatar-img').src, uploadedDataUrl);

    // Confirm Replace generates the initials avatar preview
    await root.querySelector('#btn-generate-avatar').dispatch('click');
    await root.querySelector('#btn-confirm-generate-avatar').dispatch('click');
    const generatedSrc = root.querySelector('#profile-avatar-img').src;
    assert.ok(generatedSrc.startsWith('https://api.dicebear.com/7.x/initials/svg'));

    // Clicking Cancel reverts preview back to saved uploadedDataUrl
    await root.querySelector('#btn-cancel-edit-profile').dispatch('click');
    await root.querySelector('#tab-edit-profile').dispatch('click');
    assert.equal(root.querySelector('#profile-avatar-img').src, uploadedDataUrl);
  });

  await t.test('4. Image load failure during generation shows error alert and keeps previous avatar', async () => {
    appendedElements.length = 0;
    const origImage = globalThis.Image;

    class FailingImage {
      set src(_val) {
        queueMicrotask(() => {
          if (typeof this.onerror === 'function') this.onerror();
        });
      }
    }
    globalThis.Image = FailingImage;

    try {
      const originalAvatar = 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150';
      renderEditProfileModal({
        id: 'usr_av_4',
        name: 'Kabir Mehta',
        email: 'kabir@example.com',
        role: 'Candidate',
        avatar: originalAvatar
      }, null, 'edit');

      const root = appendedElements.at(-1);
      await root.querySelector('#btn-generate-avatar').dispatch('click');
      await new Promise((r) => setTimeout(r, 10));

      assert.equal(root.querySelector('#profile-avatar-img').src, originalAvatar);
      assert.equal(root.querySelector('#btn-generate-avatar').disabled, false);
      assert.ok(root.querySelector('#profile-modal-alert').textContent.includes('Could not generate initials avatar'));
    } finally {
      if (origImage === undefined) delete globalThis.Image;
      else globalThis.Image = origImage;
    }
  });

  await t.test('5. Upload validation rejects invalid file types and >2MB uploads cleanly while keeping PNG/JPG/WebP', () => {
    assert.equal(validateAvatarFile({ name: 'photo.png', type: 'image/png', size: 1024 }).valid, true);
    assert.equal(validateAvatarFile({ name: 'photo.jpg', type: 'image/jpeg', size: MAX_AVATAR_FILE_BYTES }).valid, true);
    assert.equal(validateAvatarFile({ name: 'photo.webp', type: 'image/webp', size: 50000 }).valid, true);

    const badGif = validateAvatarFile({ name: 'anim.gif', type: 'image/gif', size: 5000 });
    assert.equal(badGif.valid, false);
    assert.ok(badGif.error.includes('PNG, JPG, or WebP'));

    const badPdf = validateAvatarFile({ name: 'resume.pdf', type: 'application/pdf', size: 5000 });
    assert.equal(badPdf.valid, false);

    const badSvg = validateAvatarFile({ name: 'vector.svg', type: 'image/svg+xml', size: 5000 });
    assert.equal(badSvg.valid, false);

    const tooBig = validateAvatarFile({ name: 'huge.jpg', type: 'image/jpeg', size: MAX_AVATAR_FILE_BYTES + 1 });
    assert.equal(tooBig.valid, false);
    assert.ok(tooBig.error.includes('2 MB'));
  });
});
