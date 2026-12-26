const DATABASE_NAME = "morio-piper-models";
const DATABASE_VERSION = 2;
const ASSET_STORE = "assets";
const VOICE_STORE = "voices";
const RENDER_STORE = "renders";
const MAX_CACHED_RENDERS = 120;
const RENDERS_BETWEEN_PRUNES = 20;
export const PIPER_VOICE_BASE_URL =
  "https://huggingface.co/rhasspy/piper-voices/resolve/main/";

type StoredAsset = { url: string; blob: Blob };
type StoredVoice = { id: string; installedAt: number };
type StoredRender = { id: string; blob: Blob; createdAt: number };

let databasePromise: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("This browser does not support offline voice storage."));
  }

  if (!databasePromise) {
    databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(ASSET_STORE)) {
          database.createObjectStore(ASSET_STORE, { keyPath: "url" });
        }
        if (!database.objectStoreNames.contains(VOICE_STORE)) {
          database.createObjectStore(VOICE_STORE, { keyPath: "id" });
        }
        if (!database.objectStoreNames.contains(RENDER_STORE)) {
          database.createObjectStore(RENDER_STORE, { keyPath: "id" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("Could not open voice storage."));
      request.onblocked = () => reject(new Error("Voice storage is blocked by another browser tab."));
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

export function getPiperVoiceAssetUrls(voiceId: string): [string, string] {
  const parts = voiceId.split("-");
  if (
    parts.length < 3 ||
    !/^[a-z]{2,3}_[a-z]{2}$/i.test(parts[0]) ||
    parts.some((part) => !/^[\p{L}\p{N}_]+$/u.test(part))
  ) {
    throw new Error("The selected Piper voice ID is invalid.");
  }

  const path = `${parts[0].split("_")[0]}/${parts.join("/")}/${parts.join("-")}`;
  return [`${PIPER_VOICE_BASE_URL}${path}.onnx.json`, `${PIPER_VOICE_BASE_URL}${path}.onnx`];
}

export async function readPiperAsset(url: string): Promise<Blob | undefined> {
  const database = await openDatabase();
  const transaction = database.transaction(ASSET_STORE, "readonly");
  const record = await requestResult<StoredAsset | undefined>(
    transaction.objectStore(ASSET_STORE).get(url),
  );
  return record?.blob;
}

export async function savePiperAsset(url: string, blob: Blob): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction(ASSET_STORE, "readwrite");
  transaction.objectStore(ASSET_STORE).put({ url, blob } satisfies StoredAsset);
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not save voice file."));
    transaction.onabort = () => reject(transaction.error ?? new Error("Voice file save was aborted."));
  });
}

export async function getDownloadedPiperVoiceIds(): Promise<Set<string>> {
  if (typeof indexedDB === "undefined") return new Set();
  const database = await openDatabase();
  const transaction = database.transaction(VOICE_STORE, "readonly");
  const ids = await requestResult<IDBValidKey[]>(transaction.objectStore(VOICE_STORE).getAllKeys());
  return new Set(ids.map(String));
}

export async function isPiperVoiceDownloaded(voiceId: string): Promise<boolean> {
  if (typeof indexedDB === "undefined") return false;
  const database = await openDatabase();
  const transaction = database.transaction([ASSET_STORE, VOICE_STORE], "readonly");
  const assetStore = transaction.objectStore(ASSET_STORE);
  const voiceStore = transaction.objectStore(VOICE_STORE);
  const urls = getPiperVoiceAssetUrls(voiceId);
  const [metadata, model, voice] = await Promise.all([
    requestResult<StoredAsset | undefined>(assetStore.get(urls[0])),
    requestResult<StoredAsset | undefined>(assetStore.get(urls[1])),
    requestResult<StoredVoice | undefined>(voiceStore.get(voiceId)),
  ]);
  return Boolean(metadata && model && voice);
}

export async function markPiperVoiceDownloaded(voiceId: string): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction(VOICE_STORE, "readwrite");
  transaction.objectStore(VOICE_STORE).put({ id: voiceId, installedAt: Date.now() } satisfies StoredVoice);
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not save voice status."));
    transaction.onabort = () => reject(transaction.error ?? new Error("Voice status save was aborted."));
  });
}

let rendersSincePrune = 0;

async function renderKey(voiceId: string, text: string): Promise<string | null> {
  if (typeof crypto === "undefined" || !crypto.subtle) return null;
  const bytes = new TextEncoder().encode(`${voiceId}\n${text}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
  return `piper:${hex.slice(0, 40)}`;
}

/** Previously synthesized Piper audio for this voice and text, so replays are instant. */
export async function readPiperRender(voiceId: string, text: string): Promise<Blob | undefined> {
  if (typeof indexedDB === "undefined") return undefined;
  try {
    const id = await renderKey(voiceId, text);
    if (!id) return undefined;
    const database = await openDatabase();
    const transaction = database.transaction(RENDER_STORE, "readonly");
    const record = await requestResult<StoredRender | undefined>(
      transaction.objectStore(RENDER_STORE).get(id),
    );
    return record?.blob;
  } catch {
    return undefined;
  }
}

async function prunePiperRenders(database: IDBDatabase): Promise<void> {
  const entries = await new Promise<StoredRender[]>((resolve, reject) => {
    const transaction = database.transaction(RENDER_STORE, "readonly");
    const request = transaction.objectStore(RENDER_STORE).getAll();
    request.onsuccess = () => resolve(request.result as StoredRender[]);
    request.onerror = () => reject(request.error);
  });
  if (entries.length <= MAX_CACHED_RENDERS) return;

  const staleIds = entries
    .sort((first, second) => first.createdAt - second.createdAt)
    .slice(0, entries.length - MAX_CACHED_RENDERS)
    .map((entry) => entry.id);
  const transaction = database.transaction(RENDER_STORE, "readwrite");
  const store = transaction.objectStore(RENDER_STORE);
  for (const id of staleIds) store.delete(id);
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function savePiperRender(voiceId: string, text: string, blob: Blob): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const id = await renderKey(voiceId, text);
  if (!id) return;
  const database = await openDatabase();
  const transaction = database.transaction(RENDER_STORE, "readwrite");
  transaction
    .objectStore(RENDER_STORE)
    .put({ id, blob, createdAt: Date.now() } satisfies StoredRender);
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not cache speech."));
    transaction.onabort = () => reject(transaction.error ?? new Error("Speech cache write was aborted."));
  });

  rendersSincePrune += 1;
  if (rendersSincePrune >= RENDERS_BETWEEN_PRUNES) {
    rendersSincePrune = 0;
    await prunePiperRenders(database).catch(() => undefined);
  }
}
