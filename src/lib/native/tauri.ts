import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/**
 * Runtime bridge to the Tauri 2 shell. Every export is safe to call in a plain
 * browser: the web build never reaches Tauri code paths, and detection is a
 * synchronous check of the internals object Tauri injects before app scripts.
 */
export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function isAndroidRuntime(): boolean {
  return (
    isTauriRuntime() &&
    typeof navigator !== "undefined" &&
    /Android/i.test(navigator.userAgent)
  );
}

export function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  return tauriInvoke<T>(command, args);
}

export function listenEvent<T>(
  event: string,
  handler: (payload: T) => void,
): Promise<UnlistenFn> {
  return listen<T>(event, (event) => handler(event.payload));
}

async function currentWindow() {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  return getCurrentWindow();
}

export async function minimizeWindow(): Promise<void> {
  try {
    await (await currentWindow()).minimize();
  } catch {
    return;
  }
}

export async function toggleMaximizeWindow(): Promise<void> {
  try {
    const window = await currentWindow();
    if (await window.isMaximized()) await window.unmaximize();
    else await window.maximize();
  } catch {
    return;
  }
}

export async function closeWindow(): Promise<void> {
  try {
    await (await currentWindow()).close();
  } catch {
    return;
  }
}

/** Opens the native file dialog and returns the selected PDF path. */
export async function pickPdfFile(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    multiple: false,
    directory: false,
    filters: [{ name: "PDF", extensions: ["pdf"] }],
  });
  return typeof selected === "string" ? selected : null;
}
