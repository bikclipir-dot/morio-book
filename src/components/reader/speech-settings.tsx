import { useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Check, Download, LoaderCircle, RefreshCw, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isDesktopApp, type OfflineDownloadProgress, type PiperVoice } from "@/lib/desktop-translation";
import { useSettings } from "@/lib/store";

export function SpeechSettings() {
  const speechRate = useSettings((state) => state.speechRate);
  const setSpeechRate = useSettings((state) => state.setSpeechRate);
  const catalog = useSettings((state) => state.piperVoiceCatalog);
  const setCatalog = useSettings((state) => state.setPiperVoiceCatalog);
  const voiceIds = useSettings((state) => state.piperVoiceIds);
  const setVoiceId = useSettings((state) => state.setPiperVoiceId);
  const persianEngine = useSettings((state) => state.persianSpeechEngine);
  const setPersianEngine = useSettings((state) => state.setPersianSpeechEngine);
  const desktop = isDesktopApp();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [downloadingVoiceId, setDownloadingVoiceId] = useState<string | null>(null);
  const [progress, setProgress] = useState<OfflineDownloadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!desktop || !window.electronAPI) return;
    return window.electronAPI.onOfflineDownloadProgress((value) => {
      if (value.language.startsWith("piper:")) setProgress(value);
    });
  }, [desktop]);

  async function loadCatalog() {
    if (!window.electronAPI || loading) return;
    setLoading(true);
    setError(null);
    try {
      setCatalog(await window.electronAPI.getPiperVoices());
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Could not load the voice catalog.");
    } finally {
      setLoading(false);
    }
  }

  async function chooseVoice(voice: PiperVoice) {
    if (!window.electronAPI || downloadingVoiceId) return;
    if (voice.installed) {
      setVoiceId(voice.code, voice.id);
      if (voice.code === "fa") setPersianEngine("piper");
      return;
    }
    setDownloadingVoiceId(voice.id);
    setError(null);
    try {
      await window.electronAPI.downloadPiperVoice(voice.id);
      setCatalog(catalog.map((item) => item.id === voice.id ? { ...item, installed: true } : item));
      setVoiceId(voice.code, voice.id);
      if (voice.code === "fa") setPersianEngine("piper");
    } catch (downloadError) {
      setError(downloadError instanceof Error ? downloadError.message : "Voice download failed.");
    } finally {
      setDownloadingVoiceId(null);
      setProgress(null);
    }
  }

  const filteredVoices = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    return catalog.filter((voice) => !normalizedQuery ||
      `${voice.name} ${voice.languageName} ${voice.code} ${voice.locale} ${voice.quality}`.toLocaleLowerCase().includes(normalizedQuery));
  }, [catalog, query]);
  const groupedVoices = useMemo(() => {
    const groups = new Map<string, PiperVoice[]>();
    for (const voice of filteredVoices) groups.set(voice.code, [...(groups.get(voice.code) ?? []), voice]);
    return [...groups.entries()];
  }, [filteredVoices]);
  const hasInstalledPersianVoice = catalog.some((voice) => voice.code === "fa" && voice.installed);

  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-xs font-medium text-muted">Read aloud</h3>
      <div className="flex flex-col gap-2 rounded-xl bg-bg px-3 py-3 shadow-[var(--shadow-border)]">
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
        <div className="flex items-center justify-between gap-3 rounded-xl bg-bg px-3 py-3 shadow-[var(--shadow-border)]">
          <div className="min-w-0">
            <p className="text-sm font-medium">Offline voices</p>
            <p className="text-xs text-muted">{catalog.length ? `${catalog.length} voices cached for offline browsing` : "Browse languages and download voices"}</p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => { setOpen(true); if (!catalog.length) void loadCatalog(); }}>
            Manage
          </Button>
        </div>
      ) : null}

      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="reader-dialog-overlay fixed inset-0 z-50 bg-bg/70 backdrop-blur-md" />
          <Dialog.Content className="reader-settings-panel fixed inset-x-3 top-1/2 z-50 mx-auto flex max-h-[88dvh] w-auto max-w-3xl -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-border bg-bg shadow-[var(--shadow-float)] outline-none sm:inset-x-6">
            <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3 sm:px-5">
              <div className="min-w-0">
                <Dialog.Title className="text-sm font-semibold">Voice library</Dialog.Title>
                <Dialog.Description className="mt-0.5 text-xs text-muted">Choose and download voices for offline reading.</Dialog.Description>
              </div>
              <Dialog.Close asChild><Button variant="ghost" size="icon-sm" aria-label="Close voice library"><X className="size-4" /></Button></Dialog.Close>
            </div>
            <div className="flex min-h-0 flex-col gap-3 p-3 sm:p-5">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-elevated px-3">
                  <Search className="size-4 shrink-0 text-muted" aria-hidden="true" />
                  <label className="sr-only" htmlFor="voice-search">Search languages and voices</label>
                  <input id="voice-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search language or voice" className="h-10 min-w-0 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-subtle" />
                </div>
                <div className="flex items-center gap-2">
                  <span className="shrink-0 text-xs font-medium text-muted">Persian</span>
                  <div role="group" aria-label="Persian speech engine" className="flex rounded-lg bg-elevated p-1">
                    <button type="button" aria-pressed={persianEngine === "tiny"} onClick={() => setPersianEngine("tiny")} className={`rounded-md px-2.5 py-1.5 text-xs font-medium ${persianEngine === "tiny" ? "bg-bg text-fg shadow-sm" : "text-muted hover:text-fg"}`}>Tiny-AVA</button>
                    <button type="button" aria-pressed={persianEngine === "piper"} disabled={!hasInstalledPersianVoice} onClick={() => setPersianEngine("piper")} className={`rounded-md px-2.5 py-1.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50 ${persianEngine === "piper" ? "bg-bg text-fg shadow-sm" : "text-muted hover:text-fg"}`}>Piper</button>
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-between gap-3 text-xs text-muted" aria-live="polite">
                <span>{catalog.length ? `${catalog.length} voices · catalog saved on this device` : "Voice catalog not downloaded yet"}</span>
                <Button type="button" variant="ghost" size="sm" onClick={() => void loadCatalog()} disabled={loading}>
                  {loading ? <LoaderCircle className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
                  Refresh
                </Button>
              </div>
              {loading && !catalog.length ? <p role="status" className="py-4 text-center text-sm text-muted">Loading available voices…</p> : null}
              <div className="min-h-0 overflow-y-auto overscroll-contain rounded-xl border border-border">
                {groupedVoices.length ? groupedVoices.map(([code, voices]) => (
                  <section key={code} className="border-b border-border last:border-b-0">
                    <h3 className="sticky top-0 z-10 bg-elevated px-3 py-2 text-xs font-semibold text-fg sm:px-4">{voices[0].languageName} <span className="font-normal text-muted">· {code.toUpperCase()} · {voices.length} {voices.length === 1 ? "voice" : "voices"}</span></h3>
                    <ul className="divide-y divide-border">
                      {voices.map((voice) => {
                        const selected = voiceIds[voice.code] === voice.id;
                        const downloading = downloadingVoiceId === voice.id;
                        return (
                          <li key={voice.id} className="flex items-center justify-between gap-3 px-3 py-2.5 sm:px-4">
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium text-fg">{voice.name}</p>
                              <p className="truncate text-xs text-muted">{voice.locale} · {voice.quality}</p>
                            </div>
                            <Button type="button" variant={selected ? "subtle" : "outline"} size="sm" disabled={Boolean(downloadingVoiceId) || loading} onClick={() => void chooseVoice(voice)}>
                              {downloading ? <LoaderCircle className="size-4 animate-spin" /> : voice.installed ? <Check className="size-4" /> : <Download className="size-4" />}
                              {downloading ? "Downloading" : selected ? "Using" : voice.installed ? "Use voice" : "Download"}
                            </Button>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                )) : !loading ? <p className="px-4 py-8 text-center text-sm text-muted">{catalog.length ? "No voices match your search." : "Open the library while online to cache the voice catalog."}</p> : null}
              </div>
              {downloadingVoiceId && progress ? (
                <div className="flex flex-col gap-1" aria-live="polite">
                  <div className="h-1.5 overflow-hidden rounded-full bg-elevated"><div className="h-full bg-accent transition-[width]" style={{ width: `${progress.total ? Math.min(100, progress.downloaded / progress.total * 100) : 0}%` }} /></div>
                  <p className="text-xs text-muted">{Math.round(progress.downloaded / 1_000_000)} MB{progress.total ? ` / ${Math.round(progress.total / 1_000_000)} MB` : ""}</p>
                </div>
              ) : null}
              {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
}
