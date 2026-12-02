# close-enough

**Tiny, zero-dependency semantic cache for the browser.**

See the [root repository README](../../README.md) for full documentation, benchmarks, and interactive demo instructions.

## Install

```bash
npm install close-enough
```

## Quickstart

```ts
import { createSemanticCache, attachSemanticSearch } from 'close-enough';
import { transformersEmbedder } from 'close-enough/transformers';

const cache = createSemanticCache({
  embed: transformersEmbedder(),
  threshold: 0.75,
  guardNumbers: true,
  storage: 'indexeddb',
});

cache.warmup();

const search = attachSemanticSearch(document.querySelector('#search')!, {
  cache,
  fetcher: (q, signal) => fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal }).then((r) => r.json()),
  onResults: (items, meta) => console.log(meta.status, meta.similarity, meta.latencyMs),
});
```

## License

MIT
