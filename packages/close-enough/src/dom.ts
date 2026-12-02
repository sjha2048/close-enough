import type { AttachedSearch, AttachSemanticSearchOptions } from '@core/types';

export function attachSemanticSearch<T>(
  input: HTMLInputElement,
  options: AttachSemanticSearchOptions<T>,
): AttachedSearch {
  const {
    cache,
    fetcher,
    debounceMs = 200,
    minChars = 2,
    threshold,
    guardNumbers,
    scope,
    ttlMs,
    onLoading,
    onResults,
    onError,
    onEmpty,
  } = options;

  let timer: number | undefined;
  let controller: AbortController | null = null;
  let seq = 0;

  function abort(): void {
    clearTimeout(timer);
    timer = undefined;
    if (controller) {
      controller.abort();
      controller = null;
    }
  }

  async function run(rawQuery: string): Promise<void> {
    abort();
    const query = rawQuery.trim();
    const id = ++seq;

    if (query.length < minChars) {
      onLoading?.(false);
      onEmpty?.();
      return;
    }

    const currentController = new AbortController();
    controller = currentController;
    onLoading?.(true);

    try {
      const { data, meta } = await cache.fetch(query, fetcher, {
        threshold,
        guardNumbers,
        scope,
        ttlMs,
        signal: currentController.signal,
      });
      if (id !== seq) return;
      onLoading?.(false);
      onResults(data, meta);
    } catch (err) {
      if (id !== seq || currentController.signal.aborted) return;
      onLoading?.(false);
      onError?.(err);
    } finally {
      if (controller === currentController) {
        controller = null;
      }
    }
  }

  const handleInput = (): void => {
    clearTimeout(timer);
    const val = input.value;
    if (val.trim().length < minChars) {
      abort();
      onLoading?.(false);
      onEmpty?.();
      return;
    }
    timer = setTimeout(() => {
      timer = undefined;
      void run(val);
    }, debounceMs) as unknown as number;
  };

  const handleKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void run(input.value);
    }
  };

  input.addEventListener('input', handleInput);
  input.addEventListener('keydown', handleKeyDown);

  return {
    async search(query?: string): Promise<void> {
      const target = query !== undefined ? query : input.value;
      if (query !== undefined && input.value !== query) {
        input.value = query;
      }
      await run(target);
    },
    abort,
    destroy(): void {
      abort();
      input.removeEventListener('input', handleInput);
      input.removeEventListener('keydown', handleKeyDown);
    },
  };
}
