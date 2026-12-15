import { SOURCE_LANGUAGES } from "@/lib/languages";
import type { OfflineLanguage, SpeechLanguage } from "@/lib/desktop-translation";

const DEFAULT_DOWNLOAD_SIZE = 50_000_000;

export const LOCAL_OFFLINE_LANGUAGES: OfflineLanguage[] = SOURCE_LANGUAGES
  .filter((language) => language.code !== "auto")
  .map((language) => ({
    code: language.code,
    name: language.label,
    installed: language.code === "en",
    downloadSize: DEFAULT_DOWNLOAD_SIZE,
    supported: language.code !== "ku",
    builtin: language.code === "en",
  }));

export const LOCAL_SPEECH_LANGUAGES: SpeechLanguage[] = SOURCE_LANGUAGES
  .filter((language) => language.code !== "auto")
  .map((language) => ({
    code: language.code,
    label: language.code === "fa" ? `${language.label} · پریسا` : `${language.label} · Piper`,
    modelKey: language.code,
    installed: false,
    downloadSize: DEFAULT_DOWNLOAD_SIZE,
    engine: language.code === "fa" ? "tiny-ava" : "piper",
  }));

export function mergeOfflineLanguages(languages: OfflineLanguage[]) {
  const available = new Map(LOCAL_OFFLINE_LANGUAGES.map((language) => [language.code, language]));
  for (const language of languages) {
    available.set(language.code, { ...available.get(language.code), ...language });
  }
  return [...available.values()];
}

export function mergeSpeechLanguages(languages: SpeechLanguage[]) {
  const available = new Map(LOCAL_SPEECH_LANGUAGES.map((language) => [language.code, language]));
  for (const language of languages) {
    available.set(language.code, { ...available.get(language.code), ...language });
  }
  return [...available.values()];
}
