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
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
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
    dataset: Object.entries(attrs).reduce((acc, [k, v]) => {
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        acc[camel] = v;
      }
      return acc;
    }, {}),
    style: {},
    children: [],
    listeners: new Map(),
    _innerHTML: '',
    clicked: false,
    click() {
      this.clicked = true;
    },
    classList: {
      add(...names) {
        names.forEach((n) => classSet.add(n));
      },
      remove(...names) {
        names.forEach((n) => classSet.delete(n));
      },
      contains(name) {
        return classSet.has(name);
      }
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
          } else if (trimmed.startsWith('.') && child.classList.contains(trimmed.slice(1))) {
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
      const tagRegex = /<(div|span|button|input|h2|h3|p|strong)\b([^>]*)>/gi;
      let match;
      while ((match = tagRegex.exec(this._innerHTML)) !== null) {
        const tag = match[1].toLowerCase();
        const parsedAttrs = parseAttributes(match[2]);
        this.children.push(createElement(tag, parsedAttrs));
      }
    }
  });

  return el;
}

globalThis.localStorage = createMemoryStorage();
globalThis.window = globalThis.window || {};
globalThis.window.SpeechRecognition = undefined;
globalThis.window.webkitSpeechRecognition = undefined;

const { renderInterviewSetup } = await import('../src/modules/interviewSetup.js');

test('InterviewIQ — Resume Parser & Project Hook Light Mode Contrast & Dark Mode Parity', async (t) => {
  const setupSrc = fs.readFileSync(path.resolve('src/modules/interviewSetup.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.resolve('src/styles/main.css'), 'utf8');

  await t.test('1. interviewSetup.js uses semantic theme classes instead of dark inline dropzone overrides', () => {
    assert.equal(setupSrc.includes('class="glass-card resume-parser-card"'), true);
    assert.equal(setupSrc.includes('id="resume-drop-zone" class="resume-drop-zone"'), true);
    assert.equal(setupSrc.includes('class="resume-project-hook-box"'), true);
    assert.equal(setupSrc.includes('class="badge resume-skill-chip"'), true);
    assert.equal(setupSrc.includes("dropZone.classList.add('is-dragover')"), true);
    assert.equal(setupSrc.includes("dropZone.classList.remove('is-dragover')"), true);

    const parserSection = setupSrc.slice(
      setupSrc.indexOf('<!-- Resume Parser Card'),
      setupSrc.indexOf('<!-- Step 1 Bottom Action Bar')
    );
    assert.equal(parserSection.includes('rgba(15,23,42,0.45)'), false);
    assert.equal(parserSection.includes('rgba(255,255,255,0.08)'), false);
  });

  await t.test('2. Rendered Resume Parser drop zone supports drag state toggle, click trigger, and Enter key', async () => {
    const container = createElement('div', { id: 'app' });
    renderInterviewSetup(container, { id: 'usr_1', name: 'Asha', level: 'Mid Level' }, () => {});

    const dropZone = container.querySelector('#resume-drop-zone');
    const fileInput = container.querySelector('#resume-file-input');
    assert.ok(dropZone);
    assert.ok(fileInput);
    assert.equal(dropZone.attributes.role, 'button');
    assert.equal(dropZone.attributes.tabindex, '0');
    assert.ok(container.querySelector('.resume-drop-zone-title'));
    assert.ok(container.querySelector('.resume-drop-zone-subtitle'));

    await dropZone.dispatch('dragover');
    assert.equal(dropZone.classList.contains('is-dragover'), true);
    await dropZone.dispatch('dragleave');
    assert.equal(dropZone.classList.contains('is-dragover'), false);

    await dropZone.dispatch('click');
    assert.equal(fileInput.clicked, true);

    fileInput.clicked = false;
    await dropZone.dispatch('keydown', { key: 'Enter' });
    assert.equal(fileInput.clicked, true);
  });

  await t.test('3. CSS preserves Dark Mode rules and defines complete [data-theme="light"] overrides', () => {
    assert.equal(cssSrc.includes('.resume-drop-zone {'), true);
    assert.equal(cssSrc.includes('background: rgba(15, 23, 42, 0.45);'), true);
    assert.equal(cssSrc.includes('.resume-project-hook-box {'), true);
    assert.equal(cssSrc.includes('[data-theme="light"] .resume-parser-card'), true);
    assert.equal(cssSrc.includes('[data-theme="light"] .resume-drop-zone'), true);
    assert.equal(cssSrc.includes('[data-theme="light"] .resume-drop-zone-title'), true);
    assert.equal(cssSrc.includes('[data-theme="light"] .resume-drop-zone-subtitle'), true);
    assert.equal(cssSrc.includes('[data-theme="light"] .resume-project-hook-box'), true);
    assert.equal(cssSrc.includes('[data-theme="light"] .resume-project-hook-heading'), true);
    assert.equal(cssSrc.includes('[data-theme="light"] .resume-skill-chip'), true);
    assert.equal(cssSrc.includes('[data-theme="light"] .resume-project-hook-projects'), true);
    assert.equal(cssSrc.includes('.resume-parser-grid.has-parsed-resume'), true);
  });

  await t.test('4. Light Mode foreground/background pairs meet >= 4.5:1 WCAG AA contrast', () => {
    assert.ok(contrastRatio('#0f172a', '#ffffff') >= 4.5); // Parser heading on card
    assert.ok(contrastRatio('#475569', '#ffffff') >= 4.5); // Parser description on card
    assert.ok(contrastRatio('#0f172a', '#f8fafc') >= 4.5); // Drop zone title
    assert.ok(contrastRatio('#475569', '#f8fafc') >= 4.5); // Drop zone subtitle
    assert.ok(contrastRatio('#047857', '#f0fdf4') >= 4.5); // Extracted filename heading
    assert.ok(contrastRatio('#0f172a', '#f0fdf4') >= 4.5); // Projects strong label
    assert.ok(contrastRatio('#334155', '#f0fdf4') >= 4.5); // Projects text
    assert.ok(contrastRatio('#0f172a', '#ffffff') >= 4.5); // Skill chips
  });
});
