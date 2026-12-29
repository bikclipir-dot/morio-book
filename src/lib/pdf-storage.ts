import { invoke, isTauriRuntime, pickPdfFile } from "@/lib/native/tauri";

const DB_NAME = "tarjomaan";
const STORE = "files";
const KEY = "uploaded-pdf";

type StoredPdf = { name: string; data: ArrayBuffer };
type StoredFile = { name: string; size: number; modifiedMs: number };

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Web build: stores the uploaded PDF in IndexedDB. */
export async function saveUploadedPdf(file: File): Promise<void> {
  if (isTauriRuntime()) {
    const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
    await invoke<string>("storage_save_pdf", { name: file.name, data: bytes });
    return;
  }
  const buf = await file.arrayBuffer();
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.objectStore(STORE).put(
      { name: file.name, type: file.type, data: buf },
      KEY,
    );
  });
  db.close();
}

/**
 * Loads the active PDF. In Tauri this reads from the Rust file store (matching
 * the persisted file name when given, otherwise the most recent import).
 */
export async function loadUploadedPdf(name?: string): Promise<StoredPdf | null> {
  if (isTauriRuntime()) {
    const files = await invoke<StoredFile[]>("storage_list");
    if (!files.length) return null;
    const matched = name ? files.find((file) => file.name === name) : undefined;
    const target = matched ?? files[0];
    const data = await invoke<ArrayBuffer>("storage_load_pdf", { name: target.name });
    return { name: target.name, data };
  }
  const db = await openDb();
  const result = await new Promise<StoredPdf | null>((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(KEY);
    req.onsuccess = () => {
      const value = req.result as
        | { name: string; data: ArrayBuffer }
        | undefined;
      resolve(value ?? null);
    };
    req.onerror = () => reject(req.error);
  });
  db.close();
  return result;
}

/**
 * Tauri only: opens the native PDF picker, copies the chosen file into the
 * Rust library (no bytes through IPC) and returns its contents for PDF.js.
 */
export async function importNativePdf(): Promise<StoredPdf | null> {
  if (!isTauriRuntime()) return null;
  const sourcePath = await pickPdfFile();
  if (!sourcePath) return null;
  const name = await invoke<string>("storage_import_pdf", { sourcePath });
  const data = await invoke<ArrayBuffer>("storage_load_pdf", { name });
  return { name, data };
}
