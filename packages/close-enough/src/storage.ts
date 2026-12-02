export interface StoredEntry<T> {
  key: string;
  query: string;
  scope?: string;
  data: T;
  vector: Float32Array | null;
  createdAt: number;
  expiresAt: number;
  hits: number;
}

export interface StorageBackend<T> {
  loadAll(): Promise<StoredEntry<T>[]>;
  put(entry: StoredEntry<T>): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
}

const STORE_NAME = 'entries';

export function createIndexedDBStorage<T>(namespace: string): StorageBackend<T> | null {
  if (typeof indexedDB === 'undefined') return null;

  const dbName = `close-enough:${namespace}`;
  let dbPromise: Promise<IDBDatabase> | null = null;

  const openDB = (): Promise<IDBDatabase> => {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      try {
        const req = indexedDB.open(dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: 'key' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      } catch (err) {
        reject(err);
      }
    });
    return dbPromise;
  };

  const runTx = <R>(
    mode: IDBTransactionMode,
    fn: (store: IDBObjectStore) => IDBRequest<R>,
  ): Promise<R> =>
    openDB().then(
      (db) =>
        new Promise<R>((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, mode);
          const req = fn(tx.objectStore(STORE_NAME));
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        }),
    );

  return {
    async loadAll() {
      try {
        const raw = await runTx<StoredEntry<T>[]>('readonly', (s) => s.getAll());
        return raw.map((item) => ({
          ...item,
          vector:
            item.vector instanceof Float32Array
              ? item.vector
              : item.vector
                ? new Float32Array(item.vector)
                : null,
        }));
      } catch {
        return [];
      }
    },
    async put(entry) {
      try {
        await runTx('readwrite', (s) => s.put(entry));
      } catch {
        // Ignore quota / private-mode write errors; in-memory cache remains authoritative.
      }
    },
    async delete(key) {
      try {
        await runTx('readwrite', (s) => s.delete(key));
      } catch {
        // Ignore storage errors.
      }
    },
    async clear() {
      try {
        await runTx('readwrite', (s) => s.clear());
      } catch {
        // Ignore storage errors.
      }
    },
  };
}
