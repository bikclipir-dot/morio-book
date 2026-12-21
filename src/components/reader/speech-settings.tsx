import { useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Download, LoaderCircle, RefreshCw, Search, Star, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { type OfflineDownloadProgress, type PiperVoice } from "@/lib/desktop-translation";
import {
  downloadPiperVoice,
  getPiperVoices,
  isNativeSpeechApp,
  onOfflineDownloadProgress,
  supportsPiperSpeech,
} from "@/lib/native-offline";
import { getPiperVoicesByLanguage, getRecommendedPiperVoice } from "@/lib/piper-voices";
import { useSettings } from "@/lib/store";

export function SpeechSettings() {
  const speechRate = useSettings((state) => state.speechRate);
  const setSpeechRate = useSettings((state) => state.setSpeechRate);
  const catalog = useSettings((state) => state.piperVoiceCatalog);
  const setCatalog = useSettings((state) => state.setPiperVoiceCatalog);
  const voiceIds = useSettings((state) => state.piperVoiceIds);
  const setVoiceId = useSettings((state) => state.setPiperVoiceId);
  const nativeSpeech = isNativeSpeechApp();
  const canReadAloud = supportsPiperSpeech();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [downloadingVoiceId, setDownloadingVoiceId] = useState<string | null>(null);
  const [progress, setProgress] = useState<OfflineDownloadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!nativeSpeech) return;
    return onOfflineDownloadProgress((value) => {
      if (value.language.startsWith("piper:")) setProgress(value);
    });
  }, [nativeSpeech]);

  useEffect(() => {
    for (const language of getPiperVoicesByLanguage(catalog)) {
      const selected = language.voices.find((voice) => voice.id === voiceIds[language.code]);
      const recommended = getRecommendedPiperVoice(language.voices, language.code);
      if (!selected && recommended) setVoiceId(language.code, recommended.id);
    }
  }, [catalog, setVoiceId, voiceIds]);

  async function loadCatalog() {
    if (loading) return;
    setLoading(true);
    setError(null);
    try {
      setCatalog(await getPiperVoices());
    } catch (loadError) {
      setError(
        loadError instanceof Error ? loadError.message : "Could not load the voice catalog.",
      );
    } finally {
      setLoading(false);
    }
  }

  async function downloadVoice(voice: PiperVoice) {
    if (downloadingVoiceId || voice.installed) return;
    setDownloadingVoiceId(voice.id);
    setError(null);
    try {
      await downloadPiperVoice(voice.id, setProgress);
      setCatalog(
        catalog.map((item) => (item.id === voice.id ? { ...item, installed: true } : item)),
      );
    } catch (downloadError) {
      setError(downloadError instanceof Error ? downloadError.message : "Voice download failed.");
    } finally {
      setDownloadingVoiceId(null);
      setProgress(null);
    }
  }

  const languages = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    return getPiperVoicesByLanguage(catalog).filter(
      (language) =>
        !normalizedQuery ||
        `${language.name} ${language.code}`.toLocaleLowerCase().includes(normalizedQuery),
    );
  }, [catalog, query]);

  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-xs font-medium text-muted">Read aloud</h3>
      <div className="flex flex-col gap-2 rounded-xl bg-bg px-3 py-3 shadow-[var(--shadow-border)]">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="speech-rate" className="text-sm font-medium">
            Speed
          </label>
          <span className="min-w-12 text-end text-xs tabular-nums text-muted">
            {speechRate.toFixed(1)}×
          </span>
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
        <div className="flex justify-between text-[11px] text-subtle">
          <span>Slower</span>
          <span>Faster</span>
        </div>
      </div>
      {canReadAloud ? (
        <div className="flex items-center justify-between gap-3 rounded-xl bg-bg px-3 py-3 shadow-[var(--shadow-border)]">
          <div className="min-w-0">
            <p className="text-sm font-medium">Piper voices</p>
            <p className="text-xs text-muted">
              {catalog.length
                ? `${catalog.length} voices available`
                : "Browse languages and choose a voice"}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setOpen(true);
              if (!nativeSpeech || !catalog.length) void loadCatalog();
            }}
          >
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
                <Dialog.Description className="mt-0.5 text-xs text-muted">
                  Choose a voice for each language. Downloaded models stay on this device for offline use.
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <Button variant="ghost" size="icon-sm" aria-label="Close voice library">
                  <X className="size-4" />
                </Button>
              </Dialog.Close>
            </div>
            <div className="flex min-h-0 flex-col gap-3 p-3 sm:p-5">
              <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-elevated px-3">
                <Search className="size-4 shrink-0 text-muted" aria-hidden="true" />
                <label className="sr-only" htmlFor="voice-search">
                  Search languages
                </label>
                <input
                  id="voice-search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search languages"
                  className="h-10 min-w-0 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-subtle"
                />
              </div>
              <div
                className="flex items-center justify-between gap-3 text-xs text-muted"
                aria-live="polite"
              >
                <span>
                  {catalog.length
                    ? `${catalog.length} voices · catalog available offline`
                    : "Voice catalog could not be loaded"}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void loadCatalog()}
                  disabled={loading}
                >
                  {loading ? (
                    <LoaderCircle className="size-4 animate-spin" />
                  ) : (
                    <RefreshCw className="size-4" />
                  )}
                  Refresh
                </Button>
              </div>
              {loading && !catalog.length ? (
                <p role="status" className="py-4 text-center text-sm text-muted">
                  Loading available voices…
                </p>
              ) : null}
              <div className="min-h-0 overflow-y-auto overscroll-contain rounded-xl border border-border">
                {languages.length ? (
                  <ul className="divide-y divide-border">
                    {languages.map((language) => {
                      const recommended = getRecommendedPiperVoice(language.voices, language.code);
                      const selected =
                        language.voices.find((voice) => voice.id === voiceIds[language.code]) ??
                        recommended;
                      const downloading = selected?.id === downloadingVoiceId;
                      return (
                        <li
                          key={language.code}
                          className="flex items-center gap-2 px-3 py-2.5 sm:gap-4 sm:px-4"
                        >
                          <div className="w-16 shrink-0 sm:w-36">
                            <p className="truncate text-sm font-medium text-fg">{language.name}</p>
                            <p className="text-xs text-muted">{language.code.toUpperCase()}</p>
                          </div>
                          {selected ? (
                            <>
                              {selected.id === recommended?.id ? (
                                <span
                                  role="img"
                                  aria-label={`Recommended voice for ${language.name}`}
                                  title="Recommended voice"
                                  className="shrink-0 text-accent"
                                >
                                  <Star className="size-4 fill-current" aria-hidden="true" />
                                </span>
                              ) : null}
                              <label className="sr-only" htmlFor={`voice-${language.code}`}>
                                Voice for {language.name}
                              </label>
                              <select
                                id={`voice-${language.code}`}
                                value={selected.id}
                                onChange={(event) => setVoiceId(language.code, event.target.value)}
                                disabled={loading}
                                className="h-10 min-w-0 flex-1 rounded-lg border border-border bg-elevated px-2 text-xs text-fg outline-none focus-visible:ring-2 focus-visible:ring-accent sm:text-sm"
                              >
                                {language.voices.map((voice) => (
                                  <option key={voice.id} value={voice.id}>
                                    {voice.id === recommended?.id ? "Recommended · " : ""}
                                    {voice.name} · {voice.quality}
                                  </option>
                                ))}
                              </select>
                              {selected.installed ? (
                                <span className="hidden shrink-0 text-xs text-muted sm:inline">
                                  Ready
                                </span>
                              ) : (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="shrink-0 px-2 sm:px-3"
                                  aria-label={`${downloading ? "Downloading" : "Download"} ${selected.name} voice for ${language.name}`}
                                  title={downloading ? "Downloading" : "Download selected voice"}
                                  disabled={Boolean(downloadingVoiceId) || loading}
                                  onClick={() => void downloadVoice(selected)}
                                >
                                  {downloading ? (
                                    <LoaderCircle className="size-4 animate-spin" />
                                  ) : (
                                    <Download className="size-4" />
                                  )}
                                  <span className="hidden sm:inline">
                                    {downloading ? "Downloading" : "Download"}
                                  </span>
                                </Button>
                              )}
                            </>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : !loading ? (
                  <p className="px-4 py-8 text-center text-sm text-muted">
                    {catalog.length
                      ? "No languages match your search."
                      : "Open the library while online to download the voice catalog."}
                  </p>
                ) : null}
              </div>
              {downloadingVoiceId && progress ? (
                <div className="flex flex-col gap-1" aria-live="polite">
                  <div className="h-1.5 overflow-hidden rounded-full bg-elevated">
                    <div
                      role="progressbar"
                      aria-label="Piper voice model download"
                      aria-valuemin={0}
                      aria-valuemax={progress.total || undefined}
                      aria-valuenow={progress.total ? Math.min(progress.downloaded, progress.total) : undefined}
                      aria-valuetext={`${Math.round(progress.downloaded / 1_000_000)} MB downloaded${progress.total ? ` of ${Math.round(progress.total / 1_000_000)} MB` : ""}`}
                      className={`h-full bg-accent transition-[width] ${progress.total ? "" : "w-1/3 animate-pulse"}`}
                      style={{
                        width: progress.total
                          ? `${Math.min(100, (progress.downloaded / progress.total) * 100)}%`
                          : undefined,
                      }}
                    />
                  </div>
                  <p className="text-xs text-muted">
                    {Math.round(progress.downloaded / 1_000_000)} MB downloaded
                    {progress.total ? ` / ${Math.round(progress.total / 1_000_000)} MB` : ""}
                  </p>
                </div>
              ) : null}
              {error ? (
                <p role="alert" className="text-xs text-destructive">
                  {error}
                </p>
              ) : null}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
}
