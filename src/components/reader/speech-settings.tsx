import { useEffect, useState } from "react";
import { Check, Download, LoaderCircle } from "lucide-react";
import { useSettings } from "@/lib/store";
import { isDesktopApp, type OfflineDownloadProgress, type SpeechLanguage } from "@/lib/desktop-translation";
import { LOCAL_SPEECH_LANGUAGES, mergeSpeechLanguages } from "@/lib/desktop-language-catalog";

function formatSize(bytes: number) {
  return `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;
}

export function SpeechSettings() {
  const desktop = isDesktopApp();
  const speechRate = useSettings((state) => state.speechRate);
  const setSpeechRate = useSettings((state) => state.setSpeechRate);
  const targetLang = useSettings((state) => state.targetLang);
  const [language, setLanguage] = useState(targetLang.slice(0, 2));
  const [languages, setLanguages] = useState<SpeechLanguage[]>(LOCAL_SPEECH_LANGUAGES);
  const [languagesLoaded, setLanguagesLoaded] = useState(false);
  const [loadingLanguages, setLoadingLanguages] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<OfflineDownloadProgress | null>(null);
  const selectedLanguage = languages.find((entry) => entry.code === language);

  async function loadLanguages() {
    if (!window.electronAPI || loadingLanguages) return;
    setLoadingLanguages(true);
    setError(null);
    try {
      const catalog = mergeSpeechLanguages(await window.electronAPI.getSpeechLanguages());
      setLanguages(catalog);
      setLanguagesLoaded(true);
      if (!catalog.some((entry) => entry.code === language)) {
        const fallback = catalog.find((entry) => entry.code === targetLang.slice(0, 2)) ?? catalog[0];
        if (fallback) setLanguage(fallback.code);
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "دریافت فهرست مدل‌های گفتار انجام نشد.");
    } finally {
      setLoadingLanguages(false);
    }
  }

  async function downloadSelectedModel() {
    if (!window.electronAPI || !selectedLanguage || downloading) return;
    setDownloading(true);
    setError(null);
    try {
      await window.electronAPI.downloadSpeechModel(selectedLanguage.code);
      const catalog = mergeSpeechLanguages(await window.electronAPI.getSpeechLanguages());
      setLanguages(catalog);
    } catch (downloadError) {
      setError(downloadError instanceof Error ? downloadError.message : "دانلود مدل گفتار انجام نشد.");
    } finally {
      setDownloading(false);
      setProgress(null);
    }
  }

  useEffect(() => {
    if (!desktop || !window.electronAPI) return;
    return window.electronAPI.onSpeechDownloadProgress(setProgress);
  }, [desktop]);

  return (
    <section className="space-y-3">
      <h3 className="text-xs font-medium text-muted">خواندن با صدا</h3>
      <div className="space-y-2 rounded-xl bg-bg px-3 py-3 shadow-[var(--shadow-border)]">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="speech-rate" className="text-sm font-medium">سرعت خوانش</label>
          <span className="min-w-12 text-end text-xs tabular-nums text-muted">{speechRate.toFixed(1)}×</span>
        </div>
        <input
          id="speech-rate"
          type="range"
          min="0.5"
          max="2"
          step="0.1"
          value={speechRate}
          onChange={(event) => setSpeechRate(Number(event.target.value))}
          className="w-full accent-[var(--accent)]"
          aria-valuetext={`${speechRate.toFixed(1)} برابر سرعت عادی`}
        />
        <div className="flex justify-between text-[11px] text-subtle"><span>آهسته</span><span>سریع</span></div>
      </div>
      {desktop ? (
        <div className="space-y-2 rounded-xl bg-bg px-3 py-3 shadow-[var(--shadow-border)]">
          <label htmlFor="speech-language-model" className="block text-sm font-medium">مدل گفتار آفلاین</label>
          <p className="text-xs leading-relaxed text-subtle">برای فارسی، اگر مدل Piper در دسترس باشد از آن استفاده می‌شود؛ در غیر این صورت مدل پریسا (tiny-ava) فعال خواهد بود.</p>
          <div className="flex items-center gap-2">
            <select
              id="speech-language-model"
              value={language}
              onChange={(event) => setLanguage(event.target.value)}
              onFocus={() => { if (!languagesLoaded) void loadLanguages(); }}
              disabled={loadingLanguages || downloading}
              className="h-10 min-w-0 flex-1 rounded-lg border border-border bg-elevated px-3 text-sm text-fg outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {languages.map((entry: SpeechLanguage) => <option key={entry.code} value={entry.code}>{entry.label}</option>)}
            </select>
            {selectedLanguage?.installed ? (
              <span className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs text-muted"><Check className="size-4" /> آماده</span>
            ) : (
              <button
                type="button"
                onClick={() => void downloadSelectedModel()}
                disabled={!selectedLanguage || downloading || loadingLanguages}
                className="inline-flex h-10 shrink-0 items-center gap-2 rounded-lg bg-accent px-3 text-sm font-medium text-accent-foreground disabled:cursor-not-allowed disabled:opacity-60"
              >
                {downloading ? <LoaderCircle className="size-4 animate-spin" /> : <Download className="size-4" />}
                {downloading ? "در حال دانلود" : "دانلود"}
              </button>
            )}
          </div>
          {loadingLanguages ? <p className="text-xs text-muted">در حال دریافت فهرست مدل‌ها…</p> : null}
          {!languages.length && !loadingLanguages ? (
            <button type="button" onClick={() => void loadLanguages()} className="text-xs text-accent hover:underline">دریافت فهرست زبان‌ها</button>
          ) : null}
          {downloading && progress ? (
            <div className="space-y-1" aria-live="polite">
              <div className="h-1.5 overflow-hidden rounded-full bg-elevated">
                <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${progress.total ? Math.min(100, progress.downloaded / progress.total * 100) : 0}%` }} />
              </div>
              <p className="text-xs text-muted">{formatSize(progress.downloaded)} از {formatSize(progress.total)}</p>
            </div>
          ) : null}
          {selectedLanguage && !selectedLanguage.installed ? <p className="text-xs text-subtle">حجم دانلود: {formatSize(selectedLanguage.downloadSize)} · مدل پس از نصب به‌صورت محلی اجرا می‌شود.</p> : null}
          {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
        </div>
      ) : null}
    </section>
  );
}
