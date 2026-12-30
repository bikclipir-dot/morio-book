import { Capacitor, registerPlugin } from "@capacitor/core";
import type {
  OfflineDownloadProgress,
  OfflineLanguage,
  PiperVoice,
} from "@/lib/desktop-translation";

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
  setSystemBarTheme(input: { dark: boolean }): Promise<void>;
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

/**
 * Offline Piper is a desktop feature only: the web and Android builds use the
 * cloud voices and ship without any Piper engine or voice models.
 */
export function supportsPiperSpeech() {
  return isDesktopApp();
}

function piperUnavailable() {
  return new Error("Offline Piper voices are available in the desktop app only.");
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

export async function getPiperVoices(): Promise<PiperVoice[]> {
  if (!isDesktopApp()) throw piperUnavailable();
  const api = window.electronAPI;
  if (!api) throw unavailable();
  return api.getPiperVoices();
}

export async function downloadPiperVoice(voiceId: string): Promise<void> {
  if (!isDesktopApp()) throw piperUnavailable();
  const api = window.electronAPI;
  if (!api) throw unavailable();
  await api.downloadPiperVoice(voiceId);
}

export async function synthesizeSpeech(input: SpeechInput): Promise<SpeechOutput> {
  if (!isDesktopApp()) throw piperUnavailable();
  const api = window.electronAPI;
  if (!api) throw unavailable();
  return api.synthesizeSpeech(input);
}

export function onOfflineDownloadProgress(callback: (progress: OfflineDownloadProgress) => void) {
  if (isDesktopApp())
    return window.electronAPI?.onOfflineDownloadProgress?.(callback) ?? (() => undefined);
  return () => undefined;
}
