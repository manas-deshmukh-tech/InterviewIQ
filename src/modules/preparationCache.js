/**
 * User-scoped in-memory cache and in-flight request deduplication
 * for My Preparation roadmap and summary endpoints.
 */

export const PREPARATION_CACHE_TTL_MS = 30000;

const roadmapCache = new Map();
const summaryCache = new Map();
const inFlightRoadmap = new Map();
const inFlightSummary = new Map();
let cacheGeneration = 0;

function deleteByUserPrefix(map, userId) {
  if (!userId) {
    map.clear();
    return;
  }
  const prefix = `${userId}::`;
  for (const key of Array.from(map.keys())) {
    if (key.startsWith(prefix)) {
      map.delete(key);
    }
  }
}

export function getPreparationCacheGeneration() {
  return cacheGeneration;
}

export function clearPreparationSummaryCache(userId = null) {
  cacheGeneration += 1;
  deleteByUserPrefix(summaryCache, userId);
  deleteByUserPrefix(inFlightSummary, userId);
}

export function clearPreparationCache(userId = null) {
  cacheGeneration += 1;
  deleteByUserPrefix(roadmapCache, userId);
  deleteByUserPrefix(summaryCache, userId);
  deleteByUserPrefix(inFlightRoadmap, userId);
  deleteByUserPrefix(inFlightSummary, userId);
}

export function getCachedPreparationEntry(type, key, ttlMs = PREPARATION_CACHE_TTL_MS) {
  if (!key) return null;
  const store = type === 'summary' ? summaryCache : roadmapCache;
  const entry = store.get(key);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt > ttlMs) {
    store.delete(key);
    return null;
  }
  return entry.data;
}

export function setCachedPreparationEntry(type, key, data, startGeneration) {
  if (!key || startGeneration !== cacheGeneration) return;
  const store = type === 'summary' ? summaryCache : roadmapCache;
  store.set(key, { data, fetchedAt: Date.now() });
}

export function getInFlightPreparation(type, key) {
  const map = type === 'summary' ? inFlightSummary : inFlightRoadmap;
  return map.get(key) || null;
}

export function setInFlightPreparation(type, key, promise) {
  const map = type === 'summary' ? inFlightSummary : inFlightRoadmap;
  map.set(key, promise);
}

export function deleteInFlightPreparation(type, key, promise) {
  const map = type === 'summary' ? inFlightSummary : inFlightRoadmap;
  if (map.get(key) === promise) {
    map.delete(key);
  }
}
