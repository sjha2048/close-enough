import { defaultNormalize, dotProduct, hasNumericMismatch, toUnitFloat32 } from '@core/math';
import { createIndexedDBStorage, type StorageBackend, type StoredEntry } from '@core/storage';
import type {
  CacheEntrySnapshot,
  CacheResult,
  CacheStats,
  Embedder,
  EmbedderAdapter,
  FetchOptions,
  LookupOptions,
  SemanticCache,
  SemanticCacheOptions,
  SetOptions,
  Vector,
} from '@core/types';

const nowMs = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function toAdapter(embed?: Embedder): EmbedderAdapter | null {
  if (!embed) return null;
  return typeof embed === 'function' ? { embed } : embed;
}

export function createSemanticCache<T = unknown>(
  options: SemanticCacheOptions = {},
): SemanticCache<T> {
  const adapter = toAdapter(options.embed);
  let defaultThreshold = options.threshold ?? 0.82;
  const defaultTtlMs = options.ttlMs ?? 3_600_000;
  const maxEntries = Math.max(1, options.maxEntries ?? 500);
  let defaultGuardNumbers = options.guardNumbers ?? true;
  const normalize = options.normalize ?? defaultNormalize;
  const namespace = options.namespace ?? 'default';
  const onEvent = options.onEvent;

  const toMapKey = (normalized: string, scope?: string): string =>
    scope ? `${scope}\0${normalized}` : normalized;
  const map = new Map<string, StoredEntry<T>>();
  const storage: StorageBackend<T> | null =
    options.storage === 'indexeddb' ? createIndexedDBStorage<T>(namespace) : null;

  let exactHits = 0;
  let semanticHits = 0;
  let misses = 0;
  let backfilling = false;

  const readyPromise: Promise<void> = storage
    ? storage.loadAll().then((rows) => {
        const now = Date.now();
        for (const row of rows) {
          if (row.expiresAt > now) {
            map.set(row.key, row);
          } else {
            void storage.delete(row.key);
          }
        }
        enforceMaxEntries();
      })
    : Promise.resolve();

  function enforceMaxEntries(): void {
    while (map.size > maxEntries) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
      void storage?.delete(oldestKey);
    }
  }

  function touchLRU(entry: StoredEntry<T>): void {
    map.delete(entry.key);
    map.set(entry.key, entry);
  }

  function pruneExpired(key: string, entry: StoredEntry<T>, now: number): boolean {
    if (entry.expiresAt <= now) {
      map.delete(key);
      void storage?.delete(key);
      return true;
    }
    return false;
  }

  function isModelReady(): boolean {
    if (!adapter) return true;
    return adapter.isReady ? adapter.isReady() : true;
  }

  async function safeEmbed(text: string): Promise<Float32Array | null> {
    if (!adapter || !isModelReady()) return null;
    try {
      const raw = await adapter.embed(text);
      return toUnitFloat32(raw);
    } catch {
      return null;
    }
  }

  async function backfillVectors(): Promise<void> {
    if (!adapter || !isModelReady() || backfilling) return;
    backfilling = true;
    try {
      const pending = Array.from(map.values()).filter((e) => e.vector === null);
      for (const entry of pending) {
        if (!map.has(entry.key)) continue;
        const vec = await safeEmbed(normalize(entry.query));
        if (vec && map.has(entry.key)) {
          entry.vector = vec;
          void storage?.put(entry);
        }
      }
    } finally {
      backfilling = false;
    }
  }

  async function lookupInternal(
    query: string,
    opts?: LookupOptions,
  ): Promise<{
    hit: CacheResult<T> | null;
    key: string;
    normalized: string;
    scope?: string;
    queryVector: Float32Array | null;
    guardedNumericMismatch: boolean;
  }> {
    await readyPromise;
    const t0 = nowMs();
    const normalized = normalize(query);
    const scope = opts?.scope;
    const key = toMapKey(normalized, scope);
    const now = Date.now();

    // Tier 1: Exact match (scoped)
    const exact = map.get(key);
    if (exact && !pruneExpired(key, exact, now)) {
      exact.hits += 1;
      touchLRU(exact);
      void storage?.put(exact);
      exactHits += 1;
      const meta = {
        status: 'EXACT_HIT' as const,
        query,
        matchedQuery: exact.query,
        similarity: 1,
        latencyMs: roundMs(nowMs() - t0),
        ...(scope !== undefined ? { scope } : {}),
      };
      onEvent?.(meta);
      return {
        hit: { data: exact.data, meta },
        key,
        normalized,
        scope,
        queryVector: exact.vector,
        guardedNumericMismatch: false,
      };
    }

    // Tier 2: Semantic match (skipped gracefully if embedder not ready)
    const queryVector = await safeEmbed(normalized);
    if (!queryVector) {
      return { hit: null, key, normalized, scope, queryVector: null, guardedNumericMismatch: false };
    }

    const threshold = opts?.threshold ?? defaultThreshold;
    const guardNumbers = opts?.guardNumbers ?? defaultGuardNumbers;

    let bestEntry: StoredEntry<T> | null = null;
    let bestScore = -1;
    let guardedNumericMismatch = false;

    for (const [entryKey, entry] of map) {
      if (pruneExpired(entryKey, entry, now)) continue;
      if (entry.scope !== scope) continue;
      if (!entry.vector) continue;

      const score = dotProduct(queryVector, entry.vector);
      if (score >= threshold && score > bestScore) {
        if (guardNumbers && hasNumericMismatch(normalized, normalize(entry.query))) {
          guardedNumericMismatch = true;
          continue;
        }
        bestScore = score;
        bestEntry = entry;
      }
    }

    if (bestEntry) {
      bestEntry.hits += 1;
      touchLRU(bestEntry);
      void storage?.put(bestEntry);
      semanticHits += 1;
      const meta = {
        status: 'SEMANTIC_HIT' as const,
        query,
        matchedQuery: bestEntry.query,
        similarity: roundScore(bestScore),
        latencyMs: roundMs(nowMs() - t0),
        ...(scope !== undefined ? { scope } : {}),
      };
      onEvent?.(meta);
      return {
        hit: { data: bestEntry.data, meta },
        key,
        normalized,
        scope,
        queryVector,
        guardedNumericMismatch,
      };
    }

    return { hit: null, key, normalized, scope, queryVector, guardedNumericMismatch };
  }

  async function storeEntry(
    key: string,
    query: string,
    data: T,
    vector: Float32Array | null,
    entryTtlMs: number,
    scope?: string,
  ): Promise<void> {
    const now = Date.now();
    const entry: StoredEntry<T> = {
      key,
      query,
      ...(scope !== undefined ? { scope } : {}),
      data,
      vector,
      createdAt: now,
      expiresAt: now + entryTtlMs,
      hits: 0,
    };
    map.delete(key);
    map.set(key, entry);
    enforceMaxEntries();
    void storage?.put(entry);
  }
  return {
    async fetch(query, fetcher, fetchOpts?: FetchOptions): Promise<CacheResult<T>> {
      const t0 = nowMs();
      const { hit, key, normalized, scope, queryVector, guardedNumericMismatch } =
        await lookupInternal(query, fetchOpts);
      if (hit) return hit;

      const controller = new AbortController();
      const extSignal = fetchOpts?.signal;
      const onAbort = () => controller.abort(extSignal?.reason);
      if (extSignal) {
        if (extSignal.aborted) {
          controller.abort(extSignal.reason);
        } else {
          extSignal.addEventListener('abort', onAbort, { once: true });
        }
      }

      let data: T;
      try {
        data = await fetcher(query, controller.signal);
      } finally {
        extSignal?.removeEventListener('abort', onAbort);
      }

      if (controller.signal.aborted) {
        throw controller.signal.reason ?? new DOMException('Aborted', 'AbortError');
      }

      misses += 1;
      const vec = queryVector ?? (await safeEmbed(normalized));
      const entryTtl = fetchOpts?.ttlMs ?? defaultTtlMs;
      await storeEntry(key, query, data, vec, entryTtl, scope);

      const meta = {
        status: 'MISS' as const,
        query,
        matchedQuery: null,
        similarity: 0,
        latencyMs: roundMs(nowMs() - t0),
        ...(scope !== undefined ? { scope } : {}),
        ...(guardedNumericMismatch ? { guardedNumericMismatch: true } : {}),
      };
      onEvent?.(meta);

      return { data, meta };
    },

    async get(query, opts?: LookupOptions): Promise<CacheResult<T> | null> {
      const { hit } = await lookupInternal(query, opts);
      return hit;
    },

    async set(query: string, data: T, setOpts?: Vector | SetOptions): Promise<void> {
      await readyPromise;
      const isVector =
        setOpts instanceof Float32Array || Array.isArray(setOpts);
      const opts: SetOptions = isVector ? { vector: setOpts as Vector } : (setOpts as SetOptions) ?? {};
      const normalized = normalize(query);
      const key = toMapKey(normalized, opts.scope);
      const vec = opts.vector ? toUnitFloat32(opts.vector) : await safeEmbed(normalized);
      await storeEntry(key, query, data, vec, opts.ttlMs ?? defaultTtlMs, opts.scope);
    },

    async delete(query: string, scope?: string): Promise<boolean> {
      await readyPromise;
      const key = toMapKey(normalize(query), scope);
      const deleted = map.delete(key);
      if (deleted) {
        void storage?.delete(key);
      }
      return deleted;
    },

    async clear(scope?: string): Promise<void> {
      await readyPromise;
      if (scope === undefined) {
        map.clear();
        exactHits = 0;
        semanticHits = 0;
        misses = 0;
        await storage?.clear();
        return;
      }
      for (const [key, entry] of map) {
        if (entry.scope === scope) {
          map.delete(key);
          void storage?.delete(key);
        }
      }
    },

    entries(scope?: string): CacheEntrySnapshot<T>[] {
      const now = Date.now();
      const out: CacheEntrySnapshot<T>[] = [];
      for (const [key, entry] of map) {
        if (pruneExpired(key, entry, now)) continue;
        if (scope !== undefined && entry.scope !== scope) continue;
        out.push({
          key: entry.key,
          query: entry.query,
          ...(entry.scope !== undefined ? { scope: entry.scope } : {}),
          data: entry.data,
          createdAt: entry.createdAt,
          expiresAt: entry.expiresAt,
          hasVector: entry.vector !== null,
          hits: entry.hits,
        });
      }
      return out;
    },

    stats(): CacheStats {
      const now = Date.now();
      let embeddedCount = 0;
      for (const [key, entry] of map) {
        if (pruneExpired(key, entry, now)) continue;
        if (entry.vector) embeddedCount += 1;
      }
      const total = exactHits + semanticHits + misses;
      return {
        size: map.size,
        embeddedCount,
        exactHits,
        semanticHits,
        misses,
        hitRate: total === 0 ? 0 : roundScore((exactHits + semanticHits) / total),
      };
    },

    setThreshold(threshold: number): void {
      defaultThreshold = threshold;
    },

    setGuardNumbers(enabled: boolean): void {
      defaultGuardNumbers = enabled;
    },

    async warmup(): Promise<void> {
      await readyPromise;
      if (adapter?.warmup) {
        await adapter.warmup();
      }
      await backfillVectors();
    },

    isModelReady,

    ready(): Promise<void> {
      return readyPromise;
    },

    dispose(): void {
      adapter?.dispose?.();
    },
  };
}

function roundMs(ms: number): number {
  return Math.round(ms * 10) / 10;
}

function roundScore(score: number): number {
  return Math.round(score * 1000) / 1000;
}
