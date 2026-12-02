import type { EmbedderAdapter } from '@core/types';

export type EmbedderState = 'idle' | 'loading' | 'ready' | 'error';

export interface EmbedderProgress {
  status: string;
  file?: string;
  progress?: number;
  loaded?: number;
  total?: number;
}

export interface TransformersEmbedderOptions {
  /** Hugging Face model ID. Default: 'Xenova/all-MiniLM-L6-v2' */
  model?: string;
  /** Quantization precision. Default: 'q8' (~23 MB) */
  dtype?: 'q8' | 'fp32' | 'fp16' | 'q4';
  /** Inference device. Default: 'wasm' */
  device?: 'wasm' | 'webgpu';
  /** ESM CDN URL used inside the Web Worker. Default: jsDelivr @huggingface/transformers@3.5.1 */
  moduleUrl?: string;
  /** Run inference off the main thread in a Web Worker when available. Default: true */
  useWorker?: boolean;
  /** Progress callback during initial model download/init. */
  onProgress?: (event: EmbedderProgress) => void;
  /** State transition callback ('idle' -> 'loading' -> 'ready' | 'error'). */
  onStateChange?: (state: EmbedderState) => void;
}

export interface TransformersEmbedder extends EmbedderAdapter {
  state(): EmbedderState;
}

const DEFAULT_MODEL = 'Xenova/all-MiniLM-L6-v2';
const DEFAULT_MODULE_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1';

function buildWorkerSource(moduleUrl: string): string {
  return `
let extractor = null;
let initPromise = null;

async function ensureModel({ model, dtype, device }) {
  if (extractor) return extractor;
  if (!initPromise) {
    initPromise = (async () => {
      const { pipeline, env } = await import(${JSON.stringify(moduleUrl)});
      env.allowLocalModels = false;
      extractor = await pipeline('feature-extraction', model, {
        dtype,
        device,
        progress_callback: (info) => {
          self.postMessage({ type: 'progress', progress: info });
        },
      });
      return extractor;
    })();
  }
  return initPromise;
}

self.onmessage = async (event) => {
  const msg = event.data;
  if (msg.type === 'init') {
    try {
      await ensureModel(msg);
      self.postMessage({ type: 'ready' });
    } catch (err) {
      initPromise = null;
      self.postMessage({
        type: 'init-error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (msg.type === 'embed') {
    try {
      const fn = await ensureModel(msg);
      const output = await fn(msg.text, { pooling: 'mean', normalize: true });
      const vector = new Float32Array(output.data);
      self.postMessage({ type: 'result', id: msg.id, vector }, [vector.buffer]);
    } catch (err) {
      self.postMessage({
        type: 'embed-error',
        id: msg.id,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
};
`;
}

export function transformersEmbedder(
  options: TransformersEmbedderOptions = {},
): TransformersEmbedder {
  const model = options.model ?? DEFAULT_MODEL;
  const dtype = options.dtype ?? 'q8';
  const device = options.device ?? 'wasm';
  const moduleUrl = options.moduleUrl ?? DEFAULT_MODULE_URL;
  const canUseWorker =
    (options.useWorker ?? true) &&
    typeof Worker !== 'undefined' &&
    typeof Blob !== 'undefined' &&
    typeof URL !== 'undefined';

  let currentState: EmbedderState = 'idle';
  let worker: Worker | null = null;
  let workerUrl: string | null = null;
  let warmupPromise: Promise<void> | null = null;
  let directExtractor: ((text: string, opts: Record<string, unknown>) => Promise<{ data: Float32Array }>) | null = null;
  let reqSeq = 0;

  const pending = new Map<
    number,
    { resolve: (vec: Float32Array) => void; reject: (err: Error) => void }
  >();

  function setState(next: EmbedderState): void {
    if (currentState === next) return;
    currentState = next;
    options.onStateChange?.(next);
  }

  function startWorker(): Promise<void> {
    if (warmupPromise) return warmupPromise;
    setState('loading');

    warmupPromise = new Promise<void>((resolve, reject) => {
      try {
        const blob = new Blob([buildWorkerSource(moduleUrl)], { type: 'text/javascript' });
        workerUrl = URL.createObjectURL(blob);
        worker = new Worker(workerUrl, { type: 'module' });
      } catch (err) {
        setState('error');
        warmupPromise = null;
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }

      let settled = false;

      worker.onmessage = (event: MessageEvent) => {
        const msg = event.data;
        if (msg.type === 'progress') {
          options.onProgress?.(msg.progress as EmbedderProgress);
        } else if (msg.type === 'ready') {
          setState('ready');
          if (!settled) {
            settled = true;
            resolve();
          }
        } else if (msg.type === 'init-error') {
          setState('error');
          warmupPromise = null;
          if (!settled) {
            settled = true;
            reject(new Error(msg.message || 'Failed to initialize embedding model'));
          }
        } else if (msg.type === 'result') {
          const entry = pending.get(msg.id);
          if (entry) {
            pending.delete(msg.id);
            entry.resolve(msg.vector as Float32Array);
          }
        } else if (msg.type === 'embed-error') {
          const entry = pending.get(msg.id);
          if (entry) {
            pending.delete(msg.id);
            entry.reject(new Error(msg.message || 'Embedding failed'));
          }
        }
      };

      worker.onerror = (event) => {
        const err = new Error(event.message || 'Embedding worker error');
        setState('error');
        warmupPromise = null;
        if (!settled) {
          settled = true;
          reject(err);
        }
        for (const entry of pending.values()) {
          entry.reject(err);
        }
        pending.clear();
      };

      worker.postMessage({ type: 'init', model, dtype, device });
    });

    return warmupPromise;
  }

  function startDirect(): Promise<void> {
    if (warmupPromise) return warmupPromise;
    setState('loading');

    warmupPromise = (async () => {
      try {
        // Optional peer dependency / CDN URL resolved at runtime when Web Workers are disabled.
        const specifier = typeof window !== 'undefined' ? moduleUrl : '@huggingface/transformers';
        const mod = (await import(/* @vite-ignore */ specifier)) as {
          pipeline: (
            task: string,
            model: string,
            opts: Record<string, unknown>,
          ) => Promise<(text: string, opts: Record<string, unknown>) => Promise<{ data: Float32Array }>>;
          env: { allowLocalModels: boolean };
        };
        mod.env.allowLocalModels = false;
        directExtractor = await mod.pipeline('feature-extraction', model, {
          dtype,
          device,
          progress_callback: (info: EmbedderProgress) => options.onProgress?.(info),
        });
        setState('ready');
      } catch (err) {
        setState('error');
        warmupPromise = null;
        throw err;
      }
    })();

    return warmupPromise;
  }

  function warmup(): Promise<void> {
    return canUseWorker ? startWorker() : startDirect();
  }

  async function embed(text: string): Promise<Float32Array> {
    await warmup();
    if (canUseWorker && worker) {
      const id = ++reqSeq;
      return new Promise<Float32Array>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        worker!.postMessage({ type: 'embed', id, text, model, dtype, device });
      });
    }
    if (!directExtractor) {
      throw new Error('Embedding model is not initialized');
    }
    const output = await directExtractor(text, { pooling: 'mean', normalize: true });
    return new Float32Array(output.data);
  }

  function dispose(): void {
    if (worker) {
      worker.terminate();
      worker = null;
    }
    if (workerUrl) {
      URL.revokeObjectURL(workerUrl);
      workerUrl = null;
    }
    for (const entry of pending.values()) {
      entry.reject(new Error('Embedder disposed'));
    }
    pending.clear();
    directExtractor = null;
    warmupPromise = null;
    setState('idle');
  }

  return {
    embed,
    warmup,
    isReady: () => currentState === 'ready',
    state: () => currentState,
    dispose,
  };
}
