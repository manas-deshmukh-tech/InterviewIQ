import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
};
globalThis.window = globalThis.window || {
  location: { hostname: 'localhost', protocol: 'http:', origin: 'http://localhost:5173' },
};

const {
  fetchPreparationRoadmap,
  fetchPreparationSummary,
  updatePreparationTopicStatus,
  clearPreparationCache,
} = await import('../src/modules/preparation.js');
const { authState, interviewStore } = await import('../src/modules/auth.js');

const sampleRoadmap = (track = 'Backend Engineer', status = 'not_started') => ({
  targetTrack: track,
  categories: [{ name: 'Core', topics: [{ id: 't1', title: 'APIs', status }] }],
});

const sampleSummary = (track = 'Backend Engineer') => ({
  targetTrack: track,
  completionPct: 25,
});

test('preparationCache deduplicates concurrent roadmap and summary requests', async () => {
  clearPreparationCache();
  let roadmapCalls = 0;
  let summaryCalls = 0;

  const mockFetch = async (url) => {
    await new Promise((r) => setTimeout(r, 15));
    if (url.endsWith('/preparation')) {
      roadmapCalls += 1;
      return { ok: true, status: 200, json: async () => ({ preparation: sampleRoadmap() }) };
    }
    summaryCalls += 1;
    return { ok: true, status: 200, json: async () => ({ summary: sampleSummary() }) };
  };

  const [r1, r2, s1, s2] = await Promise.all([
    fetchPreparationRoadmap({ userId: 'u_conc', fetchImpl: mockFetch }),
    fetchPreparationRoadmap({ userId: 'u_conc', fetchImpl: mockFetch }),
    fetchPreparationSummary({ userId: 'u_conc', fetchImpl: mockFetch }),
    fetchPreparationSummary({ userId: 'u_conc', fetchImpl: mockFetch }),
  ]);

  assert.equal(roadmapCalls, 1);
  assert.equal(summaryCalls, 1);
  assert.deepEqual(r1, r2);
  assert.deepEqual(s1, s2);
});

test('preparationCache reuses warm cache and supports forceRefresh', async () => {
  clearPreparationCache();
  let calls = 0;
  const mockFetch = async () => {
    calls += 1;
    return { ok: true, status: 200, json: async () => ({ preparation: sampleRoadmap('ML Engineer') }) };
  };

  await fetchPreparationRoadmap({ userId: 'u_nav', fetchImpl: mockFetch });
  await fetchPreparationRoadmap({ userId: 'u_nav', fetchImpl: mockFetch });
  assert.equal(calls, 1);

  await fetchPreparationRoadmap({ userId: 'u_nav', fetchImpl: mockFetch, forceRefresh: true });
  assert.equal(calls, 2);
});

test('preparationCache never caches failed requests and retries cleanly', async () => {
  clearPreparationCache();
  let attempt = 0;
  const mockFetch = async () => {
    attempt += 1;
    if (attempt === 1) {
      return { ok: false, status: 500, json: async () => ({ detail: 'Server error' }) };
    }
    return { ok: true, status: 200, json: async () => ({ preparation: sampleRoadmap('Data Scientist') }) };
  };

  await assert.rejects(
    () => fetchPreparationRoadmap({ userId: 'u_err', fetchImpl: mockFetch }),
    /Server error/
  );
  const recovered = await fetchPreparationRoadmap({ userId: 'u_err', fetchImpl: mockFetch });
  assert.equal(attempt, 2);
  assert.equal(recovered.targetTrack, 'Data Scientist');
});

test('updatePreparationTopicStatus updates roadmap cache and invalidates summary cache', async () => {
  clearPreparationCache();
  let summaryCalls = 0;
  const mockFetch = async (url, opts) => {
    if (opts?.method === 'PUT') {
      return { ok: true, status: 200, json: async () => ({ preparation: sampleRoadmap('Backend Engineer', 'completed') }) };
    }
    if (url.endsWith('/preparation/summary')) {
      summaryCalls += 1;
      return { ok: true, status: 200, json: async () => ({ summary: sampleSummary() }) };
    }
    return { ok: true, status: 200, json: async () => ({ preparation: sampleRoadmap('Backend Engineer', 'not_started') }) };
  };

  await fetchPreparationSummary({ userId: 'u_mut', fetchImpl: mockFetch });
  assert.equal(summaryCalls, 1);

  await updatePreparationTopicStatus('t1', 'completed', { userId: 'u_mut', fetchImpl: mockFetch });

  // Roadmap cache should now return updated status without extra GET
  const cachedRoadmap = await fetchPreparationRoadmap({ userId: 'u_mut', fetchImpl: mockFetch });
  assert.equal(cachedRoadmap.categories[0].topics[0].status, 'completed');

  // Summary cache should be invalidated so next read fetches fresh data
  await fetchPreparationSummary({ userId: 'u_mut', fetchImpl: mockFetch });
  assert.equal(summaryCalls, 2);
});

test('preparationCache isolates users and clears on logout and interview save/delete', async () => {
  clearPreparationCache();
  let calls = 0;
  const mockFetch = async (url) => {
    calls += 1;
    if (url.endsWith('/preparation/summary')) {
      return { ok: true, status: 200, json: async () => ({ summary: sampleSummary(`Track-${calls}`) }) };
    }
    return { ok: true, status: 200, json: async () => ({ preparation: sampleRoadmap(`Track-${calls}`) }) };
  };

  const u1 = await fetchPreparationRoadmap({ userId: 'user_A', fetchImpl: mockFetch });
  const u2 = await fetchPreparationRoadmap({ userId: 'user_B', fetchImpl: mockFetch });
  assert.equal(calls, 2);
  assert.notEqual(u1.targetTrack, u2.targetTrack);

  authState.logout();
  await fetchPreparationRoadmap({ userId: 'user_A', fetchImpl: mockFetch });
  assert.equal(calls, 3);

  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ success: true }) });
  try {
    interviewStore.saveInterview({ userId: 'user_A', role: 'Backend Engineer', answers: [] });
    await fetchPreparationRoadmap({ userId: 'user_A', fetchImpl: mockFetch });
    assert.equal(calls, 4);

    interviewStore.deleteInterview('nonexistent');
    await fetchPreparationRoadmap({ userId: 'user_A', fetchImpl: mockFetch });
    assert.equal(calls, 5);
  } finally {
    globalThis.fetch = origFetch;
  }
});
