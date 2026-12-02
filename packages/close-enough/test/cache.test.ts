import { describe, expect, it, vi } from 'vitest';
import {
  cosineSimilarity,
  createSemanticCache,
  hasNumericMismatch,
  type EmbedderAdapter,
} from '@core/index';

// Deterministic toy embedding space for unit tests:
// Basis 0: dairy/cheese, Basis 1: soy, Basis 2: herb, Basis 3: phone
const VECTORS: Record<string, number[]> = {
  'cottage cheese': [0.95, 0.2, 0.0, 0.0],
  paneer: [0.92, 0.3, 0.0, 0.0], // cosine with cottage cheese ~ 0.994
  tofu: [0.65, 0.76, 0.0, 0.0], // cosine with cottage cheese ~ 0.788
  cilantro: [0.0, 0.0, 1.0, 0.0],
  coriander: [0.0, 0.0, 0.99, 0.05], // cosine ~ 0.998
  'iphone 15': [0.0, 0.0, 0.0, 1.0],
  'iphone 16': [0.0, 0.0, 0.05, 0.998], // cosine ~ 0.998, must be blocked by numeric guard
};

function mockEmbed(text: string): Float32Array {
  const vec = VECTORS[text.trim().toLowerCase()];
  if (!vec) return new Float32Array([0, 0, 0, 0]);
  return new Float32Array(vec);
}

describe('createSemanticCache', () => {
  it('handles MISS -> SEMANTIC_HIT -> EXACT_HIT lifecycle', async () => {
    const fetcher = vi.fn(async (q: string) => [`result:${q}`]);
    const cache = createSemanticCache<string[]>({
      embed: mockEmbed,
      threshold: 0.85,
    });

    // 1. Cold miss
    const r1 = await cache.fetch('Cottage Cheese', fetcher);
    expect(r1.meta.status).toBe('MISS');
    expect(r1.data).toEqual(['result:Cottage Cheese']);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // 2. Semantic hit on synonym
    const r2 = await cache.fetch('paneer', fetcher);
    expect(r2.meta.status).toBe('SEMANTIC_HIT');
    expect(r2.meta.matchedQuery).toBe('Cottage Cheese');
    expect(r2.meta.similarity).toBeGreaterThan(0.95);
    expect(r2.data).toEqual(['result:Cottage Cheese']);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // 3. Exact hit (case/whitespace normalized)
    const r3 = await cache.fetch('  cottage   cheese  ', fetcher);
    expect(r3.meta.status).toBe('EXACT_HIT');
    expect(r3.meta.similarity).toBe(1);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // 4. Below threshold misses
    const r4 = await cache.fetch('tofu', fetcher);
    expect(r4.meta.status).toBe('MISS');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('blocks false-positive numeric mismatches when guardNumbers is enabled', async () => {
    const fetcher = vi.fn(async (q: string) => q);
    const cache = createSemanticCache<string>({
      embed: mockEmbed,
      threshold: 0.82,
      guardNumbers: true,
    });

    await cache.fetch('iPhone 15', fetcher);

    // Despite ~0.998 cosine similarity, "iPhone 16" must MISS when guardNumbers is true
    const guarded = await cache.fetch('iPhone 16', fetcher);
    expect(guarded.meta.status).toBe('MISS');
    expect(guarded.meta.guardedNumericMismatch).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);

    // Disabling guardNumbers allows the semantic match
    await cache.clear();
    await cache.fetch('iPhone 15', fetcher);
    cache.setGuardNumbers(false);
    const unguarded = await cache.fetch('iPhone 16', fetcher);
    expect(unguarded.meta.status).toBe('SEMANTIC_HIT');
    expect(unguarded.meta.matchedQuery).toBe('iPhone 15');
  });

  it('degrades gracefully during model cold start and backfills vectors on warmup', async () => {
    let ready = false;
    const adapter: EmbedderAdapter = {
      isReady: () => ready,
      warmup: async () => {
        ready = true;
      },
      embed: mockEmbed,
    };

    const fetcher = vi.fn(async (q: string) => q);
    const cache = createSemanticCache<string>({
      embed: adapter,
      threshold: 0.85,
    });

    // While model is loading, exact cache still works without blocking
    const r1 = await cache.fetch('cilantro', fetcher);
    expect(r1.meta.status).toBe('MISS');
    expect(cache.stats().embeddedCount).toBe(0);

    const r2 = await cache.fetch('cilantro', fetcher);
    expect(r2.meta.status).toBe('EXACT_HIT');

    // Warmup finishes and backfills vectors for previously cached entries
    await cache.warmup();
    expect(cache.stats().embeddedCount).toBe(1);

    // Now synonym hits semantically
    const r3 = await cache.fetch('coriander', fetcher);
    expect(r3.meta.status).toBe('SEMANTIC_HIT');
    expect(r3.meta.matchedQuery).toBe('cilantro');
  });

  it('enforces LRU maxEntries and TTL expiration', async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi.fn(async (q: string) => q);
      const cache = createSemanticCache<string>({
        maxEntries: 2,
        ttlMs: 1000,
      });

      await cache.fetch('a', fetcher);
      await cache.fetch('b', fetcher);
      await cache.fetch('a', fetcher); // touch 'a' so 'b' becomes LRU
      await cache.fetch('c', fetcher); // evicts 'b'

      expect(cache.entries().map((e) => e.key)).toEqual(['a', 'c']);

      vi.advanceTimersByTime(1500);
      const expired = await cache.get('a');
      expect(expired).toBeNull();
      expect(cache.entries()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not cache aborted fetches', async () => {
    const controller = new AbortController();
    const cache = createSemanticCache<string>();

    let releaseFetcher!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFetcher = resolve;
    });

    const promise = cache.fetch(
      'slow query',
      async (_q, signal) => {
        await gate;
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        return 'ok';
      },
      { signal: controller.signal },
    );
    controller.abort();
    releaseFetcher();

    await expect(promise).rejects.toThrow();
    expect(cache.entries()).toHaveLength(0);
  });

  it('isolates exact and semantic lookups by scope and supports scoped clear/entries', async () => {
    const fetcher = vi.fn(async (q: string) => q);
    const cache = createSemanticCache<string>({
      embed: mockEmbed,
      threshold: 0.85,
    });

    await cache.fetch('cottage cheese', async () => 'docs:dairy', { scope: 'docs' });
    await cache.fetch('cottage cheese', async () => 'catalog:dairy', { scope: 'catalog' });

    // Semantic lookup stays isolated to its scope
    const fromDocs = await cache.fetch('paneer', fetcher, { scope: 'docs' });
    expect(fromDocs.meta.status).toBe('SEMANTIC_HIT');
    expect(fromDocs.meta.scope).toBe('docs');
    expect(fromDocs.data).toBe('docs:dairy');

    const fromCatalog = await cache.fetch('paneer', fetcher, { scope: 'catalog' });
    expect(fromCatalog.meta.status).toBe('SEMANTIC_HIT');
    expect(fromCatalog.data).toBe('catalog:dairy');

    // Unscoped lookup misses
    const unscoped = await cache.fetch('paneer', fetcher);
    expect(unscoped.meta.status).toBe('MISS');

    expect(cache.entries('docs')).toHaveLength(1);
    await cache.clear('docs');
    expect(cache.entries('docs')).toHaveLength(0);
    expect(cache.entries('catalog')).toHaveLength(1);
  });

  it('supports per-query ttlMs overrides and emits telemetry via onEvent', async () => {
    vi.useFakeTimers();
    try {
      const events: string[] = [];
      const cache = createSemanticCache<string>({
        ttlMs: 10_000,
        onEvent: (meta) => events.push(`${meta.status}:${meta.query}`),
      });

      await cache.fetch('fresh', async () => 'v1', { ttlMs: 500 });
      await cache.fetch('stable', async () => 's1');
      await cache.fetch('fresh', async () => 'v2'); // exact hit before 500ms

      vi.advanceTimersByTime(600);

      // 'fresh' expired after 500ms, 'stable' is still warm
      expect(await cache.get('fresh')).toBeNull();
      const stableHit = await cache.get('stable');
      expect(stableHit?.meta.status).toBe('EXACT_HIT');
      expect(events).toEqual([
        'MISS:fresh',
        'MISS:stable',
        'EXACT_HIT:fresh',
        'EXACT_HIT:stable',
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('math helpers', () => {
  it('computes cosineSimilarity and hasNumericMismatch accurately', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
    expect(hasNumericMismatch('iPhone 15', 'iPhone 16')).toBe(true);
    expect(hasNumericMismatch('iPhone 15 Pro', 'iphone 15')).toBe(false);
    expect(hasNumericMismatch('paneer', 'cottage cheese')).toBe(false);
    expect(hasNumericMismatch('USB 3.0 cable', 'USB cable')).toBe(true);
  });
});
