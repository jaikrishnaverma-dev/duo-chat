export interface PendingSharePayload {
  id: string;
  title?: string;
  text?: string;
  url?: string;
  files: File[];
  createdAt: number;
}

interface StoredShareFile {
  name: string;
  type: string;
  buffer: ArrayBuffer;
}

interface StoredShareRecord {
  id: string;
  title?: string;
  text?: string;
  url?: string;
  files: StoredShareFile[];
  createdAt: number;
}

const DB_NAME = 'duo-share-db';
const DB_VERSION = 1;
const STORE_NAME = 'pending';
const RECORD_KEY = 'latest';
const MAX_AGE_MS = 30 * 60 * 1000;

function openShareDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function savePendingShare(input: {
  title?: string;
  text?: string;
  url?: string;
  files?: File[];
}): Promise<PendingSharePayload> {
  const files = (input.files || []).filter((f) => f && f.size > 0);
  // Read all File ArrayBuffers BEFORE opening the IndexedDB transaction to avoid TransactionInactiveError
  const serializedFiles: StoredShareFile[] = await Promise.all(
    files.map(async (file) => ({
      name: file.name || `shared-${Date.now()}`,
      type: file.type || 'application/octet-stream',
      buffer: await file.arrayBuffer(),
    }))
  );

  const record: StoredShareRecord = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    title: input.title?.trim() || undefined,
    text: input.text?.trim() || undefined,
    url: input.url?.trim() || undefined,
    files: serializedFiles,
    createdAt: Date.now(),
  };

  if (typeof indexedDB !== 'undefined') {
    const db = await openShareDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record, RECORD_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  }

  return {
    id: record.id,
    title: record.title,
    text: record.text,
    url: record.url,
    files,
    createdAt: record.createdAt,
  };
}

export async function getPendingShare(): Promise<PendingSharePayload | null> {
  if (typeof indexedDB === 'undefined') return null;

  const db = await openShareDb();
  const record = await new Promise<StoredShareRecord | null>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(RECORD_KEY);
    req.onsuccess = () => {
      db.close();
      resolve((req.result as StoredShareRecord | undefined) ?? null);
    };
    req.onerror = () => {
      db.close();
      reject(req.error);
    };
  });

  if (!record) return null;
  if (Date.now() - record.createdAt > MAX_AGE_MS) {
    await clearPendingShare().catch(() => undefined);
    return null;
  }

  const files = (record.files || []).map(
    (f) => new File([f.buffer], f.name, { type: f.type })
  );

  return {
    id: record.id,
    title: record.title,
    text: record.text,
    url: record.url,
    files,
    createdAt: record.createdAt,
  };
}

export async function clearPendingShare(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openShareDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(RECORD_KEY);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export function formatSharedText(
  share: Pick<PendingSharePayload, 'title' | 'text' | 'url'>
): string {
  const parts: string[] = [];
  const title = share.title?.trim();
  const text = share.text?.trim();
  const url = share.url?.trim();

  if (text) {
    parts.push(text);
  } else if (title) {
    parts.push(title);
  }

  if (url && !parts.some((p) => p.includes(url))) {
    parts.push(url);
  }

  return parts.join('\n').trim();
}
