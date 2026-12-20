import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import type {
  OfflineDownloadProgress,
  OfflineLanguage,
  PiperVoice,
} from "@/lib/desktop-translation";
import { downloadPiperWebVoice, getPiperWebVoices } from "@/lib/piper-web";

type TranslationInput = { text: string; sourceLang: string; targetLang: string };
type SpeechInput = { text: string; language: string; voiceId?: string; speed: number };
type SpeechOutput = { audioBase64: string; mimeType: string };
type OnlineTranslationInput = {
  sourceLang: string;
  targetLang: string;
  blocks: Array<{ id: string; category: "paragraph" | "selection"; text: string }>;
};
type OnlineTranslationResult =
  | { ok: true; blocks: OnlineTranslationInput["blocks"]; detected?: string }
  | { ok: false; error: string };

type MorioOfflinePlugin = {
  getOfflineLanguages(): Promise<{ languages: OfflineLanguage[] }>;
  downloadOfflineLanguage(input: { language: string }): Promise<void>;
  translateOffline(
    input: TranslationInput,
  ): Promise<{ text: string; source?: string; target?: string }>;
  translateOnline(input: OnlineTranslationInput): Promise<OnlineTranslationResult>;
  getPiperVoices(): Promise<{ voices: PiperVoice[] }>;
  downloadPiperVoice(input: { voiceId: string }): Promise<void>;
  synthesizeSpeech(input: SpeechInput): Promise<SpeechOutput>;
  setSystemBarTheme(input: { dark: boolean }): Promise<void>;
  addListener(
    eventName: "offlineDownloadProgress",
    listener: (progress: OfflineDownloadProgress) => void,
  ): Promise<PluginListenerHandle>;
};

const nativeOffline = registerPlugin<MorioOfflinePlugin>("MorioOffline");

export function isAndroidApp() {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";
}

export async function setAndroidSystemBarTheme(dark: boolean) {
  if (isAndroidApp()) await nativeOffline.setSystemBarTheme({ dark });
}

export function supportsOfflineTranslation() {
  return isDesktopApp() || isAndroidApp();
}

export function supportsPiperSpeech() {
  return true;
}

export function isNativeSpeechApp() {
  return isDesktopApp() || isAndroidApp();
}

export function isDesktopApp() {
  return typeof window !== "undefined" && window.morioDesktop?.isDesktop === true;
}

function unavailable() {
  return new Error("Offline features are available in the Android or desktop app.");
}

export async function getOfflineLanguages() {
  if (isDesktopApp()) {
    if (window.electronAPI?.getOfflineLanguages) return window.electronAPI.getOfflineLanguages();
    throw unavailable();
  }
  if (isAndroidApp()) return (await nativeOffline.getOfflineLanguages()).languages;
  throw unavailable();
}

export async function downloadOfflineLanguage(language: string) {
  if (isDesktopApp()) {
    if (window.electronAPI?.downloadOfflineLanguage)
      return window.electronAPI.downloadOfflineLanguage(language);
    throw unavailable();
  }
  if (isAndroidApp()) return nativeOffline.downloadOfflineLanguage({ language });
  throw unavailable();
}

export async function translateOnline(
  input: OnlineTranslationInput,
): Promise<OnlineTranslationResult> {
  if (!isAndroidApp())
    return { ok: false, error: "Online translation is not available in this runtime." };
  try {
    return await nativeOffline.translateOnline(input);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Translation is unavailable.",
    };
  }
}

export async function translateOffline(input: TranslationInput) {
  if (isDesktopApp()) {
    if (window.electronAPI?.translateOffline) return window.electronAPI.translateOffline(input);
    throw unavailable();
  }
  if (isAndroidApp()) return nativeOffline.translateOffline(input);
  throw unavailable();
}

export async function getPiperVoices() {
  if (isDesktopApp()) {
    if (window.electronAPI?.getPiperVoices) return window.electronAPI.getPiperVoices();
    throw unavailable();
  }
  if (isAndroidApp()) return (await nativeOffline.getPiperVoices()).voices;
  return getPiperWebVoices();
}

export async function downloadPiperVoice(voiceId: string) {
  if (isDesktopApp()) {
    if (window.electronAPI?.downloadPiperVoice)
      return window.electronAPI.downloadPiperVoice(voiceId);
    throw unavailable();
  }
  if (isAndroidApp()) return nativeOffline.downloadPiperVoice({ voiceId });
  return downloadPiperWebVoice(voiceId);
}

export async function synthesizeSpeech(input: SpeechInput) {
  if (isDesktopApp()) {
    if (window.electronAPI?.synthesizeSpeech) return window.electronAPI.synthesizeSpeech(input);
    throw unavailable();
  }
  if (isAndroidApp()) return nativeOffline.synthesizeSpeech(input);
  throw unavailable();
}

export function onOfflineDownloadProgress(callback: (progress: OfflineDownloadProgress) => void) {
  if (isDesktopApp())
    return window.electronAPI?.onOfflineDownloadProgress?.(callback) ?? (() => undefined);
  if (!isAndroidApp()) return () => undefined;

  let disposed = false;
  let handle: PluginListenerHandle | undefined;
  void nativeOffline.addListener("offlineDownloadProgress", callback).then((listenerHandle) => {
    if (disposed) void listenerHandle.remove();
    else handle = listenerHandle;
  });
  return () => {
    disposed = true;
    void handle?.remove();
  };
}
