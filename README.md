# close-enough

**Tiny, zero-dependency semantic cache for the browser.**

Two-tier client-side caching (**exact match** + **`Float32Array` cosine similarity**) with built-in **IndexedDB persistence**, **LRU/TTL eviction**, **numeric mismatch guard**, **AbortController request cancellation**, and an optional **off-thread Web Worker embedder** powered by `@huggingface/transformers`.

- **2.80 KB gzipped** core (`0` runtime dependencies, ESM + CJS + UMD)
- **< 1 ms** Tier 1 exact hits · **~15–23 ms** Tier 2 semantic hits (WASM in a Web Worker)
- **Zero backend required** — drop it in front of any `fetch()` or search input

---

## Why client-side semantic caching?

| Scenario | Fit |
|---|---|
| Docs search, AI/RAG chat, SaaS dashboards, personal tools | **Great** — repeat and rephrased queries by the same user hit locally in `0–20ms`, persisted across reloads in `IndexedDB`. |
| Wrapping slow or rate-limited APIs (LLM endpoints, 800ms–3s search) | **Great** — zero backend changes, instant repeat hits. |
| Interactive playgrounds & static sites | **Great** — zero Docker, zero Redis/Valkey, deploy anywhere. |
| Cross-user cache for cold visitors on mobile 4G | **Not ideal** — browsers don't share caches across users, and downloading a 23 MB WASM model only pays off across multiple queries. Use a shared server cache (e.g. Valkey) or a remote embedder endpoint there. |

---

## Install

```bash
npm install @sjha2048/close-enough
```

Or drop in via UMD `<script>` tag (exposes `window.CloseEnough`):

```html
<script src="https://unpkg.com/@sjha2048/close-enough/dist/close-enough.umd.js"></script>
```

---

## Quickstart

### 1. Wrap any async fetcher (React, Vue, Svelte, vanilla JS)

```ts
import { createSemanticCache } from '@sjha2048/close-enough';
import { transformersEmbedder } from '@sjha2048/close-enough/transformers';

const cache = createSemanticCache({
  embed: transformersEmbedder(), // Xenova/all-MiniLM-L6-v2 (q8) in a Web Worker
  threshold: 0.75,               // cosine similarity threshold
  ttlMs: 3_600_000,              // 1 hour
  maxEntries: 500,               // LRU cap
  guardNumbers: true,            // prevents "iPhone 15" matching "iPhone 16"
  storage: 'indexeddb',          // persists across reloads
  namespace: 'my-app-v1',
});

// Preload the model in the background (non-blocking).
// Exact hits and origin fetches work immediately while the model downloads.
cache.warmup();

const { data, meta } = await cache.fetch(query, (q, signal) =>
  fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal }).then((r) => r.json()),
);

// meta:
// {
//   status: 'EXACT_HIT' | 'SEMANTIC_HIT' | 'MISS',
//   query: 'dish detergent',
//   matchedQuery: 'dish soap',
//   similarity: 0.80,
//   latencyMs: 18
// }
```

### 2. Attach directly to a search `<input>`

```ts
import { attachSemanticSearch } from '@sjha2048/close-enough';

const instance = attachSemanticSearch(document.querySelector('#search')!, {
  cache,
  debounceMs: 200,
  minChars: 2,
  fetcher: (q, signal) =>
    fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal }).then((r) => r.json()),
  onLoading: (isLoading) => spinner.classList.toggle('active', isLoading),
  onResults: (results, meta) => render(results, meta),
  onError: (err) => console.error(err),
});

// Programmatic search (e.g. quick-filter chip click)
await instance.search('sparkling water');

// Clean up listeners and abort any in-flight request
instance.destroy();
```

### 3. Bring your own embedder (remote API, WebGPU, or custom)

`embed` accepts any `(text: string) => Promise<Float32Array | number[]>`:

```ts
const cache = createSemanticCache({
  embed: async (text) => {
    const res = await fetch('/api/embed', {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
    return new Float32Array(await res.json());
  },
  threshold: 0.82,
});
```

---

## Architecture & Engineering Notes

1. **Two-tier lookup (no WASM needed for vector search):**
   - **Tier 1 (Exact):** Normalizes queries (`trim + lowercase + collapse whitespace`) and checks an insertion-ordered `Map` (`O(1)` lookup + `O(1)` LRU).
   - **Tier 2 (Semantic):** Vectors are L2-normalized to unit length on insert/query so cosine similarity reduces to a tight `Float32Array` dot-product loop. Scanning 1,000 × 384-dim vectors takes **< 0.5 ms** in V8/JSC—no HNSW graph overhead at browser scale.
2. **Numeric mismatch guard (`guardNumbers: true`):**
   - Sentence transformers score `"iPhone 15"` vs `"iPhone 16"` at **0.85+** cosine similarity—higher than most real synonyms. `close-enough` extracts numeric tokens from both queries and rejects semantic matches when numbers diverge (reporting `meta.guardedNumericMismatch = true`).
3. **Graceful cold-start + vector backfill:**
   - While the Web Worker model downloads (~23 MB quantized `q8`, cached by the browser after first visit), `close-enough` never blocks search. Tier 1 exact hits and origin fetches execute immediately; once `warmup()` resolves, any entries cached without vectors are backfilled in the background.

### Measured `Xenova/all-MiniLM-L6-v2` (q8, WASM) scores

Observed in Chromium via the included demo:

| Query A | Query B | Cosine similarity | Semantic latency | Behavior (`threshold: 0.68`, `guardNumbers: true`) |
|---|---|---:|---:|---|
| `dish soap` | `dish detergent` | **0.80** | 18 ms | `SEMANTIC_HIT` |
| `sparkling water` | `fizzy water` | **0.76** | 16 ms | `SEMANTIC_HIT` |
| `baking soda` | `bicarbonate of soda` | **0.71** | 23 ms | `SEMANTIC_HIT` |
| `wireless earbuds` | `earphones` | **0.69** | 16 ms | `SEMANTIC_HIT` |
| `bell pepper` | `capsicum` | **0.59** | 15 ms | `MISS` (hits if threshold ≤ 0.59) |
| `cilantro` | `coriander` | **0.51** | 22 ms | `MISS` (hits if threshold ≤ 0.51) |
| `iPhone 15` | `iPhone 16` | **0.85** | 16 ms | **`MISS · GUARDED`** (blocked by numeric guard) |

---

## Bundle Sizes

Measured with `gzip -9` on minified production builds:

| Artifact | Raw | Gzip |
|---|---:|---:|
| `dist/index.js` (ESM core) | 6.29 KB | **2.80 KB** |
| `dist/index.cjs` (CJS core) | 6.34 KB | **2.81 KB** |
| `dist/close-enough.umd.js` (UMD global) | 6.41 KB | **2.84 KB** |
| `dist/transformers.js` (Web Worker adapter) | 3.67 KB | **1.50 KB** |

---

## API Reference

### `createSemanticCache<T>(options?)`

| Option | Type | Default | Description |
|---|---|---|---|
| `embed` | `EmbedFn \| EmbedderAdapter` | `undefined` | Embedding function/adapter. If omitted, runs as an exact-match cache. |
| `threshold` | `number` | `0.82` | Minimum cosine similarity (`0..1`) for Tier 2 semantic hits. |
| `ttlMs` | `number` | `3_600_000` | Entry time-to-live in milliseconds. |
| `maxEntries` | `number` | `500` | Maximum cached entries (LRU eviction). |
| `guardNumbers` | `boolean` | `true` | Reject semantic hits when numeric tokens differ (`iPhone 15` ≠ `iPhone 16`). |
| `storage` | `'memory' \| 'indexeddb'` | `'memory'` | Persistence backend. Falls back to memory if `indexedDB` is unavailable. |
| `namespace` | `string` | `'default'` | IndexedDB database suffix (`close-enough:<namespace>`). |
| `normalize` | `(q: string) => string` | trim/lower/collapse | Custom Tier 1 exact-match normalizer. |
| `onEvent` | `(meta: CacheMeta) => void` | `undefined` | Structured telemetry callback fired on every `EXACT_HIT`, `SEMANTIC_HIT`, or `MISS`. |

**Per-query options (`fetch` / `get` / `set`):**
- `scope?: string` — partition exact & semantic lookups by provider/endpoint so results never collide across sources.
- `ttlMs?: number` — override entry TTL per query (e.g. short TTL for recency-sensitive queries, long TTL for stable lookups).
- `threshold?: number` / `guardNumbers?: boolean` — override matching behavior per call.

**Methods:** `fetch(query, fetcher, opts?)`, `get(query, opts?)`, `set(query, data, opts?)`, `delete(query, scope?)`, `clear(scope?)`, `entries(scope?)`, `stats()`, `setThreshold(n)`, `setGuardNumbers(bool)`, `warmup()`, `isModelReady()`, `ready()`, `dispose()`.
### `attachSemanticSearch<T>(input, options)`

Attaches debounced input + `Enter` listeners with `AbortController` cancellation for in-flight requests so stale responses never overwrite newer queries.

Returns `{ search(query?), abort(), destroy() }`.

### `transformersEmbedder(options?)` (`close-enough/transformers`)

Runs `@huggingface/transformers` inside an inline module Web Worker (no bundler worker configuration required).

| Option | Type | Default | Description |
|---|---|---|---|
| `model` | `string` | `'Xenova/all-MiniLM-L6-v2'` | Hugging Face feature-extraction model ID. |
| `dtype` | `'q8' \| 'fp32' \| 'fp16' \| 'q4'` | `'q8'` | Quantization precision. |
| `device` | `'wasm' \| 'webgpu'` | `'wasm'` | Inference backend. |
| `useWorker` | `boolean` | `true` | Offload inference to a Web Worker when supported. |
| `moduleUrl` | `string` | jsDelivr `@huggingface/transformers@3.5.1` | ESM module URL loaded inside the worker. |
| `onProgress` | `(event) => void` | `undefined` | Model download progress callback. |
| `onStateChange` | `(state) => void` | `undefined` | `'idle' \| 'loading' \| 'ready' \| 'error'` transitions. |

---

## Local Development & Interactive Demo

```bash
# Install workspace dependencies
npm install

# Run the interactive demo site (http://localhost:5173)
npm run dev

# Run unit tests
npm test

# Typecheck & build library + demo
npm run typecheck
npm run build
```

## License

MIT
