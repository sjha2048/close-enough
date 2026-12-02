export type CacheStatus = 'EXACT_HIT' | 'SEMANTIC_HIT' | 'MISS';

export type Vector = Float32Array | readonly number[];

export type EmbedFn = (text: string) => Promise<Vector> | Vector;

export interface EmbedderAdapter {
  embed: EmbedFn;
  /** Returns false while the underlying model is still downloading/initializing. */
  isReady?: () => boolean;
  /** Preload the embedding model in the background. */
  warmup?: () => Promise<void>;
  /** Release worker/model resources. */
  dispose?: () => void;
}

export type Embedder = EmbedFn | EmbedderAdapter;

export interface CacheMeta {
  status: CacheStatus;
  query: string;
  matchedQuery: string | null;
  similarity: number;
  latencyMs: number;
  /** Optional partition scope (e.g. provider or endpoint name). */
  scope?: string;
  /** True when a semantic candidate exceeded threshold but was rejected due to differing numbers (e.g. "iPhone 15" vs "iPhone 16"). */
  guardedNumericMismatch?: boolean;
}

export interface CacheResult<T> {
  data: T;
  meta: CacheMeta;
}

export interface CacheEntrySnapshot<T> {
  key: string;
  query: string;
  scope?: string;
  data: T;
  createdAt: number;
  expiresAt: number;
  hasVector: boolean;
  hits: number;
}

export interface CacheStats {
  size: number;
  embeddedCount: number;
  exactHits: number;
  semanticHits: number;
  misses: number;
  hitRate: number;
}

export interface SemanticCacheOptions {
  /** Embedding function or adapter (e.g. transformersEmbedder()). If omitted, operates as an exact-match cache. */
  embed?: Embedder;
  /** Cosine similarity threshold in [0, 1] for Tier 2 semantic hits. Default: 0.82 */
  threshold?: number;
  /** Entry time-to-live in milliseconds. Default: 3_600_000 (1 hour) */
  ttlMs?: number;
  /** Maximum entries retained (LRU eviction). Default: 500 */
  maxEntries?: number;
  /** Reject semantic hits when numeric tokens differ (e.g. "iPhone 15" vs "iPhone 16"). Default: true */
  guardNumbers?: boolean;
  /** Persistence backend. Default: 'memory' */
  storage?: 'memory' | 'indexeddb';
  /** Namespace / IndexedDB store key prefix. Default: 'close-enough:v1' */
  namespace?: string;
  /** Query normalizer for Tier 1 exact matching. Default: trim + lowercase + collapse whitespace */
  normalize?: (query: string) => string;
  /** Telemetry callback invoked on every cache lookup outcome (EXACT_HIT, SEMANTIC_HIT, MISS). */
  onEvent?: (meta: CacheMeta) => void;
}

export interface LookupOptions {
  threshold?: number;
  guardNumbers?: boolean;
  /** Isolate lookups to a specific provider/endpoint scope. */
  scope?: string;
}

export interface FetchOptions extends LookupOptions {
  signal?: AbortSignal;
  /** Override entry TTL for this query in milliseconds (e.g. short TTL for recency-sensitive queries). */
  ttlMs?: number;
}

export interface SetOptions {
  vector?: Vector;
  ttlMs?: number;
  scope?: string;
}
export interface SemanticCache<T = unknown> {
  /** Look up in Tier 1 (exact) -> Tier 2 (semantic), falling back to `fetcher` on miss and caching the result. */
  fetch(
    query: string,
    fetcher: (query: string, signal: AbortSignal) => Promise<T>,
    options?: FetchOptions,
  ): Promise<CacheResult<T>>;
  /** Look up a cached result without triggering a fetch. Returns null on miss. */
  get(query: string, options?: LookupOptions): Promise<CacheResult<T> | null>;
  /** Manually insert or update a cache entry. */
  set(query: string, data: T, options?: Vector | SetOptions): Promise<void>;
  /** Delete a single entry by query (and optional scope). */
  delete(query: string, scope?: string): Promise<boolean>;
  /** Flush all entries (or only entries in `scope`) and reset stats when clearing all. */
  clear(scope?: string): Promise<void>;
  /** Snapshot of all non-expired entries (optionally filtered by `scope`, most recently used last). */
  entries(scope?: string): CacheEntrySnapshot<T>[];
  stats(): CacheStats;
  /** Update the default similarity threshold at runtime. */
  setThreshold(threshold: number): void;
  /** Update the numeric mismatch guard at runtime. */
  setGuardNumbers(enabled: boolean): void;
  /** Preload the embedder and backfill vectors for any entries cached during cold start. */
  warmup(): Promise<void>;
  /** True when no embedder is configured or the embedder reports ready. */
  isModelReady(): boolean;
  /** Wait for initial IndexedDB hydration (resolves immediately for memory storage). */
  ready(): Promise<void>;
  /** Release embedder/worker resources. */
  dispose(): void;
}

export interface AttachSemanticSearchOptions<T> {
  cache: SemanticCache<T>;
  fetcher: (query: string, signal: AbortSignal) => Promise<T>;
  debounceMs?: number;
  minChars?: number;
  threshold?: number;
  guardNumbers?: boolean;
  scope?: string;
  ttlMs?: number;
  onLoading?: (isLoading: boolean) => void;
  onResults: (data: T, meta: CacheMeta) => void;
  onError?: (error: unknown) => void;
  onEmpty?: () => void;
}

export interface AttachedSearch {
  /** Trigger a search immediately (optionally updating the input value). */
  search(query?: string): Promise<void>;
  /** Abort any in-flight request. */
  abort(): void;
  /** Remove event listeners, clear timers, and abort in-flight requests. */
  destroy(): void;
}
