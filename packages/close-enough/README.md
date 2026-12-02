# @sjha2048/close-enough

**Tiny, zero-dependency semantic cache for the browser.**

Live demo: [close-enough.straystream.com](https://close-enough.straystream.com) · Source & full docs: [github.com/sjha2048/close-enough](https://github.com/sjha2048/close-enough)

## Install

```bash
npm install @sjha2048/close-enough
```

## Quickstart

```ts
import { createSemanticCache, attachSemanticSearch } from '@sjha2048/close-enough';
import { transformersEmbedder } from '@sjha2048/close-enough/transformers';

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
