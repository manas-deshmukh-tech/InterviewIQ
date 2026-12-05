import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

function createLocalStorageMock() {
  const store = new Map();
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    }
  };
}

test('InterviewIQ — Candidate-Default Registration & Mentor Removal Suite', async (t) => {
  await t.test('1. Registration modal source contains no Mentor selection UI or text', () => {
    const modalSource = fs.readFileSync(
      path.resolve('src/modules/authModal.js'),
      'utf8'
    );
    assert.equal(/\bMentor\b/i.test(modalSource), false, 'authModal.js must not reference Mentor');
    assert.equal(modalSource.includes('Reviews Rubrics'), false, 'Must remove Reviews Rubrics text');
    assert.equal(modalSource.includes('Takes Interviews'), false, 'Must remove Takes Interviews card text');
    assert.equal(modalSource.includes('role-selector'), false, 'Must remove role-selector cards');
    assert.equal(modalSource.includes("const role = 'Candidate'"), true, 'Signup must assign Candidate role');
  });

  await t.test('2. authState.register rejects Mentor/Admin roles and forces Candidate payload', async () => {
    globalThis.localStorage = createLocalStorageMock();
    const calls = [];
    globalThis.fetch = async (url, options = {}) => {
      calls.push({ url, options });
      if (String(url).includes('/api/auth/register')) {
        const body = JSON.parse(options.body);
        return {
          ok: true,
          json: async () => ({
            success: true,
            user: {
              id: 'usr_test_1',
              name: body.name,
              email: body.email,
              role: body.role,
              verified: false
            }
          })
        };
      }
      return { ok: false, json: async () => ({}) };
    };

    const { authState } = await import(`../src/modules/auth.js?v=${Date.now()}`);

    await assert.rejects(
      () => authState.register({
        name: 'Test User',
        email: 'mentor_try@example.com',
        password: 'ValidPassword123!',
        role: 'Mentor',
        consent: true
      }),
      /Mentor accounts cannot be self-registered/
    );

    await assert.rejects(
      () => authState.register({
        name: 'Test User',
        email: 'admin_try@example.com',
        password: 'ValidPassword123!',
        role: 'Administrator',
        consent: true
      }),
      /Administrator accounts cannot be self-registered/
    );

    const res = await authState.register({
      name: 'Student User',
      email: 'student@example.com',
      password: 'ValidPassword123!',
      consent: true
    });
    assert.equal(res.user.role, 'Candidate');

    const regCall = calls.find(c => String(c.url).includes('/api/auth/register'));
    assert.ok(regCall, 'Register API should have been called');
    const sentPayload = JSON.parse(regCall.options.body);
    assert.equal(sentPayload.role, 'Candidate');

    await assert.rejects(
      () => authState.register({
        name: 'No Consent User',
        email: 'noconsent@example.com',
        password: 'ValidPassword123!',
        consent: false
      }),
      /consent is mandatory/
    );
  });

  await t.test('3. Candidate Consent checkbox HTML and Light/Dark CSS are accessible and unchecked by default', () => {
    const modalSource = fs.readFileSync(path.resolve('src/modules/authModal.js'), 'utf8');
    const cssSource = fs.readFileSync(path.resolve('src/styles/main.css'), 'utf8');

    assert.equal(modalSource.includes('for="auth-consent"'), true, 'Label must explicitly reference auth-consent');
    assert.equal(modalSource.includes('id="auth-consent" class="consent-checkbox-input" required'), true, 'Checkbox must be required and unchecked by default');
    assert.equal(modalSource.includes('id="auth-consent" class="consent-checkbox-input" checked'), false, 'Checkbox must NOT be pre-checked');
    assert.equal(modalSource.includes('Candidate Consent:'), true);
    assert.equal(modalSource.includes('I agree to the AI evaluation terms and privacy policy.'), true);

    assert.equal(cssSource.includes('.consent-checkbox-input'), true);
    assert.equal(cssSource.includes('width: 22px;'), true);
    assert.equal(cssSource.includes('height: 22px;'), true);
    assert.equal(cssSource.includes('.consent-checkbox-input:checked::after'), true);
    assert.equal(cssSource.includes('[data-theme="light"] .consent-checkbox-input'), true);
  });
});
