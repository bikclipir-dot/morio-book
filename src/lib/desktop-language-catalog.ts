import { SOURCE_LANGUAGES } from "@/lib/languages";
import type { OfflineLanguage } from "@/lib/desktop-translation";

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

export function mergeOfflineLanguages(languages: OfflineLanguage[]) {
  const available = new Map(LOCAL_OFFLINE_LANGUAGES.map((language) => [language.code, language]));
  for (const language of languages) {
    available.set(language.code, { ...available.get(language.code), ...language });
  }
  return [...available.values()];
}
