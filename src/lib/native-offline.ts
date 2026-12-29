import {
  invoke,
  isAndroidRuntime,
  isTauriRuntime,
  listenEvent,
} from "@/lib/native/tauri";
import type {
  OfflineDownloadProgress,
  OfflineLanguage,
  PiperVoice,
} from "@/lib/desktop-translation";

// The browser Piper engine (piper-tts-web + onnxruntime-web + indexedDB model
// store) is imported on demand so native Tauri builds never load it.
async function webPiper() {
  return import("@/lib/piper-web");
}

type TranslationInput = { text: string; sourceLang: string; targetLang: string };
export type OnlineTranslationInput = {
  sourceLang: string;
  targetLang: string;
  blocks: Array<{ id: string; category: "paragraph" | "selection"; text: string }>;
};
export type OnlineTranslationResult =
  | { ok: true; blocks: OnlineTranslationInput["blocks"]; detected?: string }
  | { ok: false; error: string };

export type NativeRuntimeInfo = {
  version: string;
  platform: string;
  arch: string;
  nativePiper: boolean;
  offlineTranslation: boolean;
  ocrEngine: string;
  ocrNative: boolean;
  storageEngine: string;
};

let runtimeInfoPromise: Promise<NativeRuntimeInfo | null> | undefined;

/** Capabilities reported by the Rust core (null in the browser build). */
export function getRuntimeInfo(): Promise<NativeRuntimeInfo | null> {
  if (!isTauriRuntime()) return Promise.resolve(null);
  runtimeInfoPromise ??= invoke<NativeRuntimeInfo>("app_info").catch(() => {
    runtimeInfoPromise = undefined;
    return null;
  });
  return runtimeInfoPromise;
}

export function isTauriApp() {
  return isTauriRuntime();
}

export function isAndroidApp() {
  return isAndroidRuntime();
}

/** Tauri desktop (Windows and other desktop targets). False in the web build. */
export function isDesktopApp() {
  return isTauriRuntime() && !isAndroidRuntime();
}

export function setAndroidSystemBarTheme(dark: boolean) {
  if (!isAndroidApp()) return Promise.resolve();
  return invoke<void>("platform_set_system_bars", { dark });
}

export function exitNativeApp() {
  if (!isTauriRuntime()) return Promise.resolve();
  return invoke<void>("platform_exit");
}

export function supportsOfflineTranslation() {
  return isTauriRuntime();
}

export function supportsPiperSpeech() {
  return true;
}

/**
 * Native Piper is wired for Tauri desktop builds. On Tauri Android the native
 * runtime is not bundled yet, so `getPiperVoices`/synthesis keep using the
 * browser WASM engine inside the Android WebView (tracked in the migration
 * plan as the remaining Android TTS task).
 */
export function isNativeSpeechApp() {
  return isDesktopApp();
}

function unavailable() {
  return new Error("Offline features are available in the Android or desktop app.");
}

export async function getOfflineLanguages(): Promise<OfflineLanguage[]> {
  if (!isTauriRuntime()) throw unavailable();
  return invoke<OfflineLanguage[]>("translation_offline_languages");
}

export async function downloadOfflineLanguage(language: string) {
  if (!isTauriRuntime()) throw unavailable();
  return invoke<void>("translation_offline_download", { language });
}

export async function translateOnline(
  input: OnlineTranslationInput,
): Promise<OnlineTranslationResult> {
  if (!isTauriRuntime()) {
    return { ok: false, error: "Online translation is not available in this runtime." };
  }
  try {
    return await invoke<OnlineTranslationResult>("translation_online", { input });
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error ?? "Translation is unavailable."),
    };
  }
}

export async function translateOffline(input: TranslationInput) {
  if (!isTauriRuntime()) throw unavailable();
  return invoke<{ text: string; source?: string; target?: string }>(
    "translation_offline_translate",
    { input },
  );
}

export async function getPiperVoices(refresh = false): Promise<PiperVoice[]> {
  if (isDesktopApp()) {
    return invoke<PiperVoice[]>("tts_voice_catalog");
  }
  const { getPiperWebVoices } = await webPiper();
  return getPiperWebVoices({ refresh });
}

export async function downloadPiperVoice(
  voiceId: string,
  onProgress?: (progress: OfflineDownloadProgress) => void,
): Promise<void> {
  if (isDesktopApp()) {
    await invoke<void>("tts_download_voice", { voiceId });
    return;
  }
  const { downloadPiperWebVoice } = await webPiper();
  return downloadPiperWebVoice(voiceId, onProgress);
}

export function onOfflineDownloadProgress(
  callback: (progress: OfflineDownloadProgress) => void,
) {
  if (!isTauriRuntime()) return () => undefined;
  let disposed = false;
  let unlisten: (() => void) | undefined;
  void listenEvent<OfflineDownloadProgress>("models://progress", callback).then((stop) => {
    if (disposed) stop();
    else unlisten = stop;
  });
  return () => {
    disposed = true;
    unlisten?.();
  };
}
