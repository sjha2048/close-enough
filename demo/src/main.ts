import '@demo/style.css';
import {
  attachSemanticSearch,
  createSemanticCache,
  type CacheMeta,
} from '@sjha2048/close-enough';
import { transformersEmbedder } from '@sjha2048/close-enough/transformers';
import { simulatedSlowSearch, type SearchResponse } from '@demo/search';

const searchInput = document.getElementById('search-input') as HTMLInputElement;
const clearInputBtn = document.getElementById('clear-input-btn') as HTMLButtonElement;
const statusText = document.getElementById('status-text') as HTMLSpanElement;
const modelStatus = document.getElementById('model-status') as HTMLSpanElement;

const thresholdSlider = document.getElementById('threshold-slider') as HTMLInputElement;
const thresholdValue = document.getElementById('threshold-value') as HTMLElement;
const guardToggle = document.getElementById('guard-toggle') as HTMLInputElement;
const latencySelect = document.getElementById('latency-select') as HTMLSelectElement;

const resultsList = document.getElementById('results-list') as HTMLDivElement;
const cacheSummary = document.getElementById('cache-summary') as HTMLSpanElement;
const cacheEntriesEl = document.getElementById('cache-entries') as HTMLDivElement;
const clearCacheBtn = document.getElementById('clear-cache-btn') as HTMLButtonElement;

const copyInstallBtn = document.getElementById('copy-install') as HTMLButtonElement;
const copyLabel = document.getElementById('copy-label') as HTMLSpanElement;

const embedder = transformersEmbedder({
  model: 'Xenova/all-MiniLM-L6-v2',
  dtype: 'q8',
  device: 'wasm',
  onProgress: (info) => {
    if (info.status === 'progress' && typeof info.progress === 'number') {
      modelStatus.textContent = `loading MiniLM-L6-v2 (${Math.round(info.progress)}%)`;
    }
  },
  onStateChange: (state) => {
    modelStatus.dataset.state = state;
    if (state === 'ready') {
      modelStatus.textContent = 'MiniLM-L6-v2 · local wasm';
    } else if (state === 'error') {
      modelStatus.textContent = 'exact-only mode';
    }
  },
});

const cache = createSemanticCache<SearchResponse>({
  embed: embedder,
  threshold: Number(thresholdSlider.value),
  guardNumbers: guardToggle.checked,
  ttlMs: 3_600_000,
  maxEntries: 200,
  storage: 'indexeddb',
  namespace: 'demo-v1',
});

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderStatus(meta: CacheMeta | null, loading = false): void {
  if (loading) {
    statusText.dataset.status = 'LOADING';
    statusText.textContent = 'searching…';
    return;
  }

  if (!meta) {
    statusText.dataset.status = 'IDLE';
    statusText.textContent = 'Type a query or pick an example below.';
    return;
  }

  statusText.dataset.status = meta.status;

  if (meta.status === 'EXACT_HIT') {
    statusText.innerHTML = `<span class="k">exact hit</span> · ${meta.latencyMs}ms`;
  } else if (meta.status === 'SEMANTIC_HIT') {
    statusText.innerHTML = `<span class="k">semantic hit</span> · ${meta.similarity.toFixed(2)} sim · matched “${escapeHtml(meta.matchedQuery ?? '')}” · ${meta.latencyMs}ms`;
  } else if (meta.guardedNumericMismatch) {
    statusText.innerHTML = `<span class="k">miss</span> · numeric mismatch guarded · ${meta.latencyMs}ms`;
  } else {
    statusText.innerHTML = `<span class="k">miss</span> · origin ${meta.latencyMs}ms`;
  }
}

function renderResults(response: SearchResponse): void {
  if (response.items.length === 0) {
    resultsList.innerHTML = `<div class="empty-note">No matching items.</div>`;
    return;
  }

  resultsList.innerHTML = response.items
    .map(
      (item) => `
      <div class="result-row">
        <div>
          <div class="result-title">${escapeHtml(item.name)}</div>
          <div class="result-sub">${escapeHtml(item.category)} · ${escapeHtml(item.unit)}</div>
        </div>
        <div class="result-price">$${item.price.toFixed(2)}</div>
      </div>`,
    )
    .join('');
}

function renderCacheBar(): void {
  const stats = cache.stats();
  const entries = cache.entries().slice().reverse();

  clearCacheBtn.hidden = entries.length === 0;

  if (entries.length === 0) {
    cacheSummary.textContent = 'Cache empty (persists in IndexedDB)';
    cacheEntriesEl.innerHTML = '';
    return;
  }

  cacheSummary.textContent = `Cached (${stats.size}) · ${stats.exactHits} exact, ${stats.semanticHits} semantic, ${stats.misses} miss`;
  cacheEntriesEl.innerHTML = entries
    .map(
      (entry) =>
        `<button class="cache-item" type="button" data-entry-q="${escapeHtml(entry.query)}">${escapeHtml(entry.query)}${entry.hits > 0 ? ` <span>×${entry.hits}</span>` : ''}</button>`,
    )
    .join('');
}

const search = attachSemanticSearch<SearchResponse>(searchInput, {
  cache,
  debounceMs: 200,
  minChars: 2,
  fetcher: (q, signal) => simulatedSlowSearch(q, Number(latencySelect.value), signal),
  onLoading: (isLoading) => {
    if (isLoading) renderStatus(null, true);
  },
  onResults: (data, meta) => {
    renderStatus(meta);
    renderResults(data);
    renderCacheBar();
  },
  onEmpty: () => {
    renderStatus(null);
    resultsList.innerHTML = '';
  },
  onError: (err) => {
    statusText.dataset.status = 'MISS';
    statusText.textContent = err instanceof Error ? err.message : String(err);
  },
});

searchInput.addEventListener('input', () => {
  clearInputBtn.hidden = searchInput.value.length === 0;
});

clearInputBtn.addEventListener('click', () => {
  searchInput.value = '';
  clearInputBtn.hidden = true;
  search.abort();
  renderStatus(null);
  resultsList.innerHTML = '';
  searchInput.focus();
});

thresholdSlider.addEventListener('input', () => {
  const val = Number(thresholdSlider.value);
  thresholdValue.textContent = val.toFixed(2);
  cache.setThreshold(val);
});

guardToggle.addEventListener('change', () => {
  cache.setGuardNumbers(guardToggle.checked);
});

clearCacheBtn.addEventListener('click', async () => {
  await cache.clear();
  renderStatus(null);
  renderCacheBar();
});

document.querySelectorAll<HTMLButtonElement>('.example').forEach((btn) => {
  btn.addEventListener('click', () => {
    const q = btn.dataset.q;
    if (!q) return;
    clearInputBtn.hidden = false;
    void search.search(q);
  });
});

cacheEntriesEl.addEventListener('click', (event) => {
  const btn = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-entry-q]');
  if (!btn?.dataset.entryQ) return;
  clearInputBtn.hidden = false;
  void search.search(btn.dataset.entryQ);
});

let copyTimer: number | undefined;
copyInstallBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText('npm i @sjha2048/close-enough');
    copyLabel.textContent = 'copied';
  } catch {
    copyLabel.textContent = 'failed';
  }
  window.clearTimeout(copyTimer);
  copyTimer = window.setTimeout(() => {
    copyLabel.textContent = 'copy';
  }, 1500);
});

void cache.ready().then(() => renderCacheBar());
void cache.warmup().then(() => renderCacheBar()).catch(() => {});
