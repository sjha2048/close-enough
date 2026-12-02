export { createSemanticCache } from '@core/cache';
export { attachSemanticSearch } from '@core/dom';
export {
  cosineSimilarity,
  defaultNormalize,
  dotProduct,
  extractNumbers,
  hasNumericMismatch,
  toUnitFloat32,
} from '@core/math';
export type {
  AttachedSearch,
  AttachSemanticSearchOptions,
  CacheEntrySnapshot,
  CacheMeta,
  CacheResult,
  CacheStats,
  CacheStatus,
  Embedder,
  EmbedderAdapter,
  EmbedFn,
  FetchOptions,
  LookupOptions,
  SemanticCache,
  SemanticCacheOptions,
  SetOptions,
  Vector,
} from '@core/types';
