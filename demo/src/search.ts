import { CATALOG, type CatalogItem } from '@demo/catalog';

export interface SearchResponse {
  items: CatalogItem[];
  total: number;
}

function scoreItem(item: CatalogItem, tokens: string[], fullQuery: string): number {
  const name = item.name.toLowerCase();
  const category = item.category.toLowerCase();
  const desc = item.description.toLowerCase();
  const aliases = item.aliases.map((a) => a.toLowerCase());

  let score = 0;

  if (name === fullQuery || aliases.includes(fullQuery)) {
    score += 100;
  } else if (name.includes(fullQuery)) {
    score += 60;
  } else if (aliases.some((a) => a.includes(fullQuery) || fullQuery.includes(a))) {
    score += 50;
  }

  for (const token of tokens) {
    if (token.length < 2) continue;
    if (name.includes(token)) score += 20;
    if (aliases.some((a) => a.includes(token))) score += 18;
    if (category.includes(token)) score += 8;
    if (desc.includes(token)) score += 5;
  }

  return score;
}

/**
 * Simulated slow backend search (database / Elasticsearch / LLM API) with AbortSignal support.
 */
export async function simulatedSlowSearch(
  query: string,
  delayMs: number,
  signal: AbortSignal,
): Promise<SearchResponse> {
  await new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(resolve, delayMs);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      },
      { once: true },
    );
  });

  const normalized = query.trim().toLowerCase();
  const tokens = normalized.split(/\s+/).filter(Boolean);

  const scored = CATALOG.map((item) => ({
    item,
    score: scoreItem(item, tokens, normalized),
  }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map((entry) => entry.item);

  return {
    items: scored,
    total: scored.length,
  };
}
