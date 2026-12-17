import test from 'node:test';
import assert from 'node:assert/strict';

if (!globalThis.localStorage) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(String(key), String(value)),
    removeItem: (key) => store.delete(String(key)),
    clear: () => store.clear()
  };
}

const originalFetch = globalThis.fetch;
globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });

const {
  authState,
  syncWithPythonBackend,
  STORAGE_AUTH_TOKEN
} = await import('../src/modules/auth.js');

globalThis.fetch = originalFetch;

test('▶ InterviewIQ — Auth Login Error Handling, JWT Persistence & Session Sync', async (t) => {
  await t.test('1. Successful backend login stores JWT, normalized user, and returns account', async () => {
    localStorage.clear();
    const prevFetch = globalThis.fetch;
    let capturedBody = null;

    globalThis.fetch = async (url, opts = {}) => {
      assert.ok(String(url).endsWith('/auth/login'));
      capturedBody = JSON.parse(opts.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          access_token: 'jwt_test_token_123',
          token_type: 'bearer',
          user: {
            id: 'usr_cand_test',
            name: 'Test Candidate',
            email: 'testcand@interviewiq.io',
            role: 'Candidate',
            target_role: 'Python Developer',
            level: 'Mid Level'
          }
        })
      };
    };

    try {
      const user = await authState.login('  testcand@interviewiq.io  ', 'ValidPass#2026');
      assert.equal(capturedBody.email, 'testcand@interviewiq.io');
      assert.equal(user.id, 'usr_cand_test');
      assert.equal(localStorage.getItem(STORAGE_AUTH_TOKEN), 'jwt_test_token_123');
      assert.equal(authState.getCurrentUser()?.email, 'testcand@interviewiq.io');
      assert.equal(authState.getCurrentUser()?.targetRole, 'Python Developer');
    } finally {
      globalThis.fetch = prevFetch;
      authState.logout();
    }
  });

  await t.test('2. Invalid credentials and unverified email propagate exact backend messages', async () => {
    const prevFetch = globalThis.fetch;
    try {
      globalThis.fetch = async () => ({
        ok: false,
        status: 401,
        json: async () => ({ detail: 'Incorrect password provided.' })
      });
      await assert.rejects(
        () => authState.login('user@interviewiq.io', 'WrongPass'),
        /Incorrect password provided\./
      );

      globalThis.fetch = async () => ({
        ok: false,
        status: 403,
        json: async () => ({ detail: 'EMAIL_UNVERIFIED' })
      });
      await assert.rejects(
        () => authState.login('unverified@interviewiq.io', 'ValidPass#2026'),
        /EMAIL_UNVERIFIED/
      );
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  await t.test('3. Backend 502/network failure surfaces connectivity error instead of fake "No account found" fallback', async () => {
    localStorage.clear();
    const prevFetch = globalThis.fetch;

    try {
      // Proxy 502 Bad Gateway with empty non-JSON body
      globalThis.fetch = async () => ({
        ok: false,
        status: 502,
        json: async () => {
          throw new SyntaxError('Unexpected end of JSON input');
        }
      });
      await assert.rejects(
        () => authState.login('realaccount@interviewiq.io', 'RealPass#2026'),
        /Could not connect to backend server/
      );
      assert.equal(localStorage.getItem(STORAGE_AUTH_TOKEN), null);
      assert.equal(authState.getCurrentUser(), null);

      // Network failure (TypeError: Failed to fetch)
      globalThis.fetch = async () => {
        throw new TypeError('Failed to fetch');
      };
      await assert.rejects(
        () => authState.login('realaccount@interviewiq.io', 'RealPass#2026'),
        /Could not connect to backend server/
      );
      assert.equal(authState.getCurrentUser(), null);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  await t.test('4. syncWithPythonBackend clears stale session on 401 expired token, preserves on 503', async () => {
    const prevFetch = globalThis.fetch;
    try {
      localStorage.setItem(STORAGE_AUTH_TOKEN, 'expired_jwt');
      authState.setCurrentUser({ id: 'usr_1', name: 'A', email: 'a@interviewiq.io', role: 'Candidate' });

      // Transient 503 must NOT destroy user session
      globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
      await syncWithPythonBackend();
      assert.equal(localStorage.getItem(STORAGE_AUTH_TOKEN), 'expired_jwt');
      assert.equal(authState.getCurrentUser()?.id, 'usr_1');

      // Explicit 401 from /api/auth/me clears invalid/expired token and session
      globalThis.fetch = async () => ({ ok: false, status: 401, json: async () => ({ detail: 'Token expired' }) });
      await syncWithPythonBackend();
      assert.equal(localStorage.getItem(STORAGE_AUTH_TOKEN), null);
      assert.equal(authState.getCurrentUser(), null);
    } finally {
      globalThis.fetch = prevFetch;
      authState.logout();
    }
  });

  await t.test('5. logout cleans token and current user cleanly', () => {
    localStorage.setItem(STORAGE_AUTH_TOKEN, 'active_jwt');
    authState.setCurrentUser({ id: 'usr_2', name: 'B', email: 'b@interviewiq.io', role: 'Candidate' });
    authState.logout();
    assert.equal(localStorage.getItem(STORAGE_AUTH_TOKEN), null);
    assert.equal(authState.getCurrentUser(), null);
  });
});
