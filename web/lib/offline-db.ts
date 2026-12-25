const DB_NAME = "expense_tracker_offline";
const DB_VERSION = 1;

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export interface JsonObject {
  [key: string]: JsonValue;
}

export interface PendingTransactionPayload {
  transactionDate: string;
  entryKind: string;
  amount: number;
  currency: string;
  note?: string;
  accountId?: string;
  categoryId?: string;
  destinationAccountId?: string;
  [key: string]: JsonValue | undefined;
}

export interface OfflineCacheEntry {
  key: string;
  data: JsonValue;
  timestamp: number;
}

export interface PendingTransaction {
  id: string; // Temporary UUID or timestamp
  payload: PendingTransactionPayload;
  createdAt: number;
  /** Sent with every upload attempt, so a lost response cannot save it twice. */
  idempotencyKey?: string;
  /** Who recorded it. Missing on entries queued before owners were kept. */
  userId?: string;
  /** Why the server refused it. Set entries wait for the person, not the sync. */
  rejection?: string;
}

/** Whether an entry is this person's. An unowned one is nobody's until claimed. */
export function belongsTo(item: PendingTransaction, userId: string | undefined) {
  return Boolean(userId) && item.userId === userId;
}

let dbPromise: Promise<IDBDatabase> | null = null;

export function initDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof window === "undefined" || !window.indexedDB) {
        reject(new Error("IndexedDB is not supported"));
        return;
      }

      const request = window.indexedDB.open(DB_NAME, DB_VERSION);

      request.onerror = () => {
        reject(request.error);
      };

      request.onsuccess = () => {
        resolve(request.result);
      };

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("cache")) {
          db.createObjectStore("cache", { keyPath: "key" });
        }
        if (!db.objectStoreNames.contains("pending_transactions")) {
          db.createObjectStore("pending_transactions", { keyPath: "id" });
        }
      };
    }).catch((error): never => {
      dbPromise = null;
      throw error;
    });
  }

  return dbPromise as Promise<IDBDatabase>;
}

export async function getCachedData<T>(key: string): Promise<T | null> {
  try {
    const db = await initDb();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction("cache", "readonly");
      const store = transaction.objectStore("cache");
      const request = store.get(key);

      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const result = request.result as OfflineCacheEntry | undefined;
        resolve(result ? (result.data as T) : null);
      };
    });
  } catch (error) {
    console.error("IndexedDB getCachedData error:", error);
    return null;
  }
}

export async function setCachedData(key: string, data: JsonValue): Promise<void> {
  try {
    const db = await initDb();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction("cache", "readwrite");
      const store = transaction.objectStore("cache");
      const entry: OfflineCacheEntry = {
        key,
        data,
        timestamp: Date.now(),
      };
      const request = store.put(entry);

      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve();
    });
  } catch (error) {
    console.error("IndexedDB setCachedData error:", error);
  }
}

/**
 * Keeps an entry on this device until it can be uploaded.
 *
 * Rejects when the device cannot store it: swallowing that would close the form
 * on an entry that exists nowhere.
 */
export async function queuePendingTransaction(
  payload: PendingTransactionPayload,
  owner: { idempotencyKey: string; userId?: string },
): Promise<string> {
  const id = `local_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
  const db = await initDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("pending_transactions", "readwrite");
    const item: PendingTransaction = { id, payload, createdAt: Date.now(), ...owner };
    transaction.objectStore("pending_transactions").put(item);
    transaction.oncomplete = () => resolve(id);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

/**
 * Changes a queued entry, if it is still queued.
 *
 * Read and written in one transaction so that a change made here can never
 * bring back an entry another tab has just uploaded or discarded.
 */
export async function updatePendingTransaction(
  id: string,
  change: (item: PendingTransaction) => PendingTransaction,
): Promise<void> {
  const db = await initDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("pending_transactions", "readwrite");
    const store = transaction.objectStore("pending_transactions");
    const request = store.get(id);
    request.onsuccess = () => {
      if (request.result) store.put(change(request.result as PendingTransaction));
    };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function getPendingTransactions(): Promise<PendingTransaction[]> {
  try {
    const db = await initDb();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction("pending_transactions", "readonly");
      const store = transaction.objectStore("pending_transactions");
      const request = store.getAll();

      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result || []);
    });
  } catch (error) {
    console.error("IndexedDB getPendingTransactions error:", error);
    return [];
  }
}

export async function deletePendingTransaction(id: string): Promise<void> {
  try {
    const db = await initDb();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction("pending_transactions", "readwrite");
      const store = transaction.objectStore("pending_transactions");
      const request = store.delete(id);

      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve();
    });
  } catch (error) {
    console.error("IndexedDB deletePendingTransaction error:", error);
  }
}
