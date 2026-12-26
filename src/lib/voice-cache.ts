const DATABASE_NAME = "morio-voice-cache";
const DATABASE_VERSION = 1;
const CLIP_STORE = "clips";
const MAX_CLIPS = 400;
const MAX_BYTES = 150 * 1024 * 1024;
const ID_HASH_LENGTH = 40;

export type VoiceClipKey = {
  engine: string;
  lang: string;
  voice: string;
  text: string;
};

type StoredClip = {
  id: string;
  blob: Blob;
  createdAt: number;
  size: number;
};

export type VoiceCacheInfo = { clips: number; bytes: number };

let databasePromise: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("This device does not support offline voice storage."));
  }
  if (!databasePromise) {
    databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(CLIP_STORE)) {
          database.createObjectStore(CLIP_STORE, { keyPath: "id" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("Could not open voice storage."));
      request.onblocked = () => reject(new Error("Voice storage is blocked by another open tab."));
    }).catch((error: unknown) => {
      databasePromise = undefined;
      throw error;
    });
  }
  return databasePromise;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Voice storage request failed."));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not save voice audio."));
    transaction.onabort = () => reject(transaction.error ?? new Error("Voice audio save was aborted."));
  });
}

async function clipId(key: VoiceClipKey): Promise<string | null> {
  if (typeof crypto === "undefined" || !crypto.subtle) return null;
  const bytes = new TextEncoder().encode(
    JSON.stringify([1, key.engine, key.lang, key.voice, key.text]),
  );
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
  return `${key.engine}:${hex.slice(0, ID_HASH_LENGTH)}`;
}

/** A previously synthesized clip for this engine, voice and text, stored on this device. */
export async function readVoiceClip(key: VoiceClipKey): Promise<Blob | undefined> {
  if (typeof indexedDB === "undefined") return undefined;
  try {
    const id = await clipId(key);
    if (!id) return undefined;
    const database = await openDatabase();
    const transaction = database.transaction(CLIP_STORE, "readonly");
    const record = await requestResult<StoredClip | undefined>(
      transaction.objectStore(CLIP_STORE).get(id),
    );
    return record?.blob;
  } catch {
    return undefined;
  }
}

async function pruneClips(database: IDBDatabase): Promise<void> {
  const entries = await new Promise<StoredClip[]>((resolve, reject) => {
    const transaction = database.transaction(CLIP_STORE, "readonly");
    const request = transaction.objectStore(CLIP_STORE).getAll();
    request.onsuccess = () => resolve(request.result as StoredClip[]);
    request.onerror = () => reject(request.error);
  });

  const newestFirst = [...entries].sort((first, second) => second.createdAt - first.createdAt);
  const keep: StoredClip[] = [];
  let bytes = 0;
  for (const entry of newestFirst) {
    const tooMany = keep.length >= MAX_CLIPS;
    const tooLarge = bytes + entry.size > MAX_BYTES;
    if (tooMany || tooLarge) break;
    keep.push(entry);
    bytes += entry.size;
  }
  if (keep.length === entries.length) return;

  const keepIds = new Set(keep.map((entry) => entry.id));
  const staleIds = entries.filter((entry) => !keepIds.has(entry.id)).map((entry) => entry.id);
  const transaction = database.transaction(CLIP_STORE, "readwrite");
  const store = transaction.objectStore(CLIP_STORE);
  for (const id of staleIds) store.delete(id);
  await transactionDone(transaction);
}

let savesSincePrune = 0;
const SAVES_BETWEEN_PRUNES = 10;

export async function saveVoiceClip(key: VoiceClipKey, blob: Blob): Promise<void> {
  if (typeof indexedDB === "undefined" || !blob.size) return;
  const id = await clipId(key);
  if (!id) return;
  const database = await openDatabase();
  const transaction = database.transaction(CLIP_STORE, "readwrite");
  transaction
    .objectStore(CLIP_STORE)
    .put({ id, blob, createdAt: Date.now(), size: blob.size } satisfies StoredClip);
  await transactionDone(transaction);

  savesSincePrune += 1;
  if (savesSincePrune >= SAVES_BETWEEN_PRUNES) {
    savesSincePrune = 0;
    await pruneClips(database).catch(() => undefined);
  }
}

export async function getVoiceCacheInfo(): Promise<VoiceCacheInfo> {
  if (typeof indexedDB === "undefined") return { clips: 0, bytes: 0 };
  try {
    const database = await openDatabase();
    const entries = await new Promise<StoredClip[]>((resolve, reject) => {
      const transaction = database.transaction(CLIP_STORE, "readonly");
      const request = transaction.objectStore(CLIP_STORE).getAll();
      request.onsuccess = () => resolve(request.result as StoredClip[]);
      request.onerror = () => reject(request.error);
    });
    return {
      clips: entries.length,
      bytes: entries.reduce((sum, entry) => sum + (entry.size || 0), 0),
    };
  } catch {
    return { clips: 0, bytes: 0 };
  }
}

export async function clearVoiceCache(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const database = await openDatabase();
  const transaction = database.transaction(CLIP_STORE, "readwrite");
  transaction.objectStore(CLIP_STORE).clear();
  await transactionDone(transaction);
}
