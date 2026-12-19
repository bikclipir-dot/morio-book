import { useEffect, useState } from "react";
import { Check, Download, LoaderCircle } from "lucide-react";
import { useSettings } from "@/lib/store";
import { type OfflineDownloadProgress, type OfflineLanguage } from "@/lib/desktop-translation";
import {
  downloadOfflineLanguage,
  getOfflineLanguages,
  onOfflineDownloadProgress,
  supportsOfflineTranslation,
} from "@/lib/native-offline";
import { LOCAL_OFFLINE_LANGUAGES, mergeOfflineLanguages } from "@/lib/desktop-language-catalog";

function formatSize(bytes: number) {
  return `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;
}

export function OfflineTranslationSettings() {
  const engine = useSettings((state) => state.translationEngine);
  const setEngine = useSettings((state) => state.setTranslationEngine);
  const sourceLang = useSettings((state) => state.sourceLang);
  const targetLang = useSettings((state) => state.targetLang);
  const [packLanguage, setPackLanguage] = useState(targetLang);
  const [languages, setLanguages] = useState<OfflineLanguage[]>(LOCAL_OFFLINE_LANGUAGES);
  const [languagesLoaded, setLanguagesLoaded] = useState(false);
  const [loadingLanguages, setLoadingLanguages] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<OfflineDownloadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const desktop = supportsOfflineTranslation();
  const selectedLanguage = languages.find((language) => language.code === packLanguage);
  const sourcePackReady =
    sourceLang === "en" ||
    sourceLang === "auto" ||
    languages.some((language) => language.code === sourceLang && language.installed);
  const targetPackReady =
    targetLang === "en" ||
    languages.some((language) => language.code === targetLang && language.installed);
  const packReady = packLanguage === "en" || selectedLanguage?.installed === true;

  useEffect(() => {
    if (!desktop) return;
    return onOfflineDownloadProgress(setProgress);
  }, [desktop]);

  async function loadLanguages() {
    if (loadingLanguages) return;
    setLoadingLanguages(true);
    setError(null);
    try {
      const catalog = mergeOfflineLanguages(await getOfflineLanguages());
      setLanguages(catalog);
      setLanguagesLoaded(true);
      if (!catalog.some((language) => language.code === packLanguage && language.supported)) {
        const fallback =
          catalog.find((language) => language.code === targetLang && language.supported) ??
          catalog.find((language) => language.code === "fa" && language.supported) ??
          catalog.find((language) => language.supported);
        if (fallback) setPackLanguage(fallback.code);
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Could not load languages.");
    } finally {
      setLoadingLanguages(false);
    }
  }

  async function selectOfflineEngine() {
    setEngine("offline");
    if (desktop && !languagesLoaded) await loadLanguages();
  }

  async function downloadSelectedLanguage() {
    if (!selectedLanguage || downloading) return;
    setDownloading(true);
    setError(null);
    try {
      await downloadOfflineLanguage(selectedLanguage.code);
      await loadLanguages();
    } catch (downloadError) {
      setError(
        downloadError instanceof Error ? downloadError.message : "Language download failed.",
      );
    } finally {
      setDownloading(false);
      setProgress(null);
    }
  }

  return (
    <section className="space-y-3">
      <h3 className="text-xs font-medium text-muted">Translation engine</h3>
      <div className={desktop ? "grid gap-2 sm:grid-cols-2" : "grid gap-2"}>
        <button
          type="button"
          aria-pressed={!desktop || engine === "online"}
          onClick={() => setEngine("online")}
          className={`rounded-xl px-3 py-3 text-start shadow-[var(--shadow-border)] transition-colors ${!desktop || engine === "online" ? "bg-accent/10 text-fg" : "bg-bg text-muted hover:text-fg"}`}
        >
          <span className="block text-sm font-medium">Online</span>
        </button>
        {desktop ? (
          <button
            type="button"
            aria-pressed={engine === "offline"}
            onClick={() => void selectOfflineEngine()}
            className={`rounded-xl px-3 py-3 text-start shadow-[var(--shadow-border)] transition-colors ${engine === "offline" ? "bg-accent/10 text-fg" : "bg-bg text-muted hover:text-fg"}`}
          >
            <span className="block text-sm font-medium">Offline</span>
          </button>
        ) : null}
      </div>
      {desktop && engine === "offline" ? (
        <div className="space-y-2 rounded-xl bg-bg p-3 shadow-[var(--shadow-border)]">
          <label htmlFor="offline-translation-language" className="block text-sm font-medium">
            Language pack
          </label>
          <div className="flex items-center gap-2">
            <select
              id="offline-translation-language"
              value={packLanguage}
              onFocus={() => {
                if (!languagesLoaded) void loadLanguages();
              }}
              onChange={(event) => setPackLanguage(event.target.value)}
              disabled={loadingLanguages || !languages.length}
              className="h-10 min-w-0 flex-1 rounded-lg border border-border bg-elevated px-3 text-sm text-fg outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {languages
                .filter((language) => language.supported)
                .map((language) => (
                  <option key={language.code} value={language.code}>
                    {language.name}
                    {language.installed || language.builtin
                      ? " · Ready"
                      : ` · ${formatSize(language.downloadSize)}`}
                  </option>
                ))}
            </select>
            {packReady ? (
              <span className="inline-flex h-10 items-center gap-1.5 rounded-lg px-2 text-xs text-muted">
                <Check className="size-4" /> Ready
              </span>
            ) : (
              <button
                type="button"
                onClick={() => void downloadSelectedLanguage()}
                disabled={downloading || loadingLanguages || !selectedLanguage}
                className="inline-flex h-10 shrink-0 items-center gap-2 rounded-lg bg-accent px-3 text-sm font-medium text-accent-foreground disabled:cursor-not-allowed disabled:opacity-60"
              >
                {downloading ? (
                  <LoaderCircle className="size-4 animate-spin" />
                ) : (
                  <Download className="size-4" />
                )}
                {downloading ? "Downloading" : "Download"}
              </button>
            )}
          </div>
          {loadingLanguages ? <p className="text-xs text-muted">Loading languages…</p> : null}
          {downloading && progress ? (
            <div className="space-y-1" aria-live="polite">
              <div className="h-1.5 overflow-hidden rounded-full bg-elevated">
                <div
                  className="h-full rounded-full bg-accent transition-[width]"
                  style={{
                    width: `${progress.total ? Math.min(100, (progress.downloaded / progress.total) * 100) : 0}%`,
                  }}
                />
              </div>
              <p className="text-xs text-muted">
                {formatSize(progress.downloaded)} / {formatSize(progress.total)}
              </p>
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
          {languages.length > 0 && (!sourcePackReady || !targetPackReady) ? (
            <p className="text-xs text-subtle">
              Required packs:{" "}
              {languages.find((language) => language.code === sourceLang)?.name ?? sourceLang} and{" "}
              {languages.find((language) => language.code === targetLang)?.name ?? targetLang}.
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
