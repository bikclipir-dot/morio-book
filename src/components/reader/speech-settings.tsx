import { useEffect, useState } from "react";
import { Check, Download, LoaderCircle } from "lucide-react";
import { useSettings } from "@/lib/store";
import { isDesktopApp, type OfflineDownloadProgress, type PiperLanguage } from "@/lib/desktop-translation";

export function SpeechSettings() {
  const speechRate = useSettings((state) => state.speechRate);
  const setSpeechRate = useSettings((state) => state.setSpeechRate);
  const desktop = isDesktopApp();
  const [languages, setLanguages] = useState<PiperLanguage[]>([]);
  const [selectedLanguage, setSelectedLanguage] = useState("en");
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<OfflineDownloadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!desktop || !window.electronAPI) return;
    return window.electronAPI.onOfflineDownloadProgress((value) => {
      if (value.language.startsWith("piper:")) setProgress(value);
    });
  }, [desktop]);

  async function loadLanguages() {
    if (!window.electronAPI || loading) return;
    setLoading(true);
    setError(null);
    try {
      const available = await window.electronAPI.getPiperLanguages();
      setLanguages(available);
      if (!available.some((language) => language.code === selectedLanguage)) {
        setSelectedLanguage(available.find((language) => language.code === "en")?.code ?? available[0]?.code ?? "en");
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Could not load voices.");
    } finally {
      setLoading(false);
    }
  }

  async function downloadVoice() {
    if (!window.electronAPI || downloading) return;
    setDownloading(true);
    setError(null);
    try {
      await window.electronAPI.downloadPiperLanguage(selectedLanguage);
      await loadLanguages();
    } catch (downloadError) {
      setError(downloadError instanceof Error ? downloadError.message : "Voice download failed.");
    } finally {
      setDownloading(false);
      setProgress(null);
    }
  }

  const selectedVoice = languages.find((language) => language.code === selectedLanguage);

  return (
    <section className="space-y-3">
      <h3 className="text-xs font-medium text-muted">Read aloud</h3>
      <div className="space-y-2 rounded-xl bg-bg px-3 py-3 shadow-[var(--shadow-border)]">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="speech-rate" className="text-sm font-medium">Speed</label>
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
          aria-valuetext={`${speechRate.toFixed(1)} times normal speed`}
        />
        <div className="flex justify-between text-[11px] text-subtle"><span>Slower</span><span>Faster</span></div>
      </div>
      {desktop ? (
        <div className="space-y-2 rounded-xl bg-bg p-3 shadow-[var(--shadow-border)]">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-medium">Offline voices</p>
            <button type="button" onClick={() => void loadLanguages()} disabled={loading} className="text-xs text-accent disabled:opacity-60">
              {loading ? "Loading…" : languages.length ? "Refresh" : "Show languages"}
            </button>
          </div>
          {languages.length ? (
            <div className="flex items-center gap-2">
              <label htmlFor="piper-language" className="sr-only">Voice language</label>
              <select id="piper-language" value={selectedLanguage} onChange={(event) => setSelectedLanguage(event.target.value)} className="h-10 min-w-0 flex-1 rounded-lg border border-border bg-elevated px-3 text-sm text-fg outline-none focus-visible:ring-2 focus-visible:ring-accent">
                {languages.map((language) => <option key={language.code} value={language.code}>{language.name}{language.installed ? " · Ready" : ""}</option>)}
              </select>
              {selectedVoice?.installed ? (
                <span className="inline-flex h-10 items-center gap-1.5 px-2 text-xs text-muted"><Check className="size-4" /> Ready</span>
              ) : (
                <button type="button" onClick={() => void downloadVoice()} disabled={downloading || loading || !selectedVoice} className="inline-flex h-10 shrink-0 items-center gap-2 rounded-lg bg-accent px-3 text-sm font-medium text-accent-foreground disabled:cursor-not-allowed disabled:opacity-60">
                  {downloading ? <LoaderCircle className="size-4 animate-spin" /> : <Download className="size-4" />}
                  {downloading ? "Downloading" : "Download"}
                </button>
              )}
            </div>
          ) : null}
          {downloading && progress ? (
            <div className="space-y-1" aria-live="polite">
              <div className="h-1.5 overflow-hidden rounded-full bg-elevated"><div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${progress.total ? Math.min(100, progress.downloaded / progress.total * 100) : 0}%` }} /></div>
              <p className="text-xs text-muted">{Math.round(progress.downloaded / 1_000_000)} MB{progress.total ? ` / ${Math.round(progress.total / 1_000_000)} MB` : ""}</p>
            </div>
          ) : null}
          {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
        </div>
      ) : null}
    </section>
  );
}
