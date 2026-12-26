import { useCallback, useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowDown,
  ArrowUp,
  Download,
  KeyRound,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { type OfflineDownloadProgress, type PiperVoice } from "@/lib/desktop-translation";
import {
  downloadPiperVoice,
  getPiperVoices,
  isNativeSpeechApp,
  onOfflineDownloadProgress,
  supportsPiperSpeech,
} from "@/lib/native-offline";
import { getPiperVoicesByLanguage, getRecommendedPiperVoice } from "@/lib/piper-voices";
import { normalizeCloudEngineOrder, type CloudEnginePriority } from "@/lib/speech-engines";
import { type FishToken, useSettings } from "@/lib/store";
import { cn } from "@/lib/utils";
import { clearVoiceCache, getVoiceCacheInfo, type VoiceCacheInfo } from "@/lib/voice-cache";

const cloudEngineInfo: Record<CloudEnginePriority, { title: string; hint: string }> = {
  fish: { title: "Fish Audio (free models)", hint: "s3-pro-free and s2.1-pro-free · needs a token" },
  freeapi: { title: "FreeApi neural voice", hint: "Free · no token needed · 580+ voices incl. Persian" },
  google: { title: "Google voice", hint: "Free · no token needed · 55+ languages · not Persian" },
};

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const tokenStatusLabels: Record<FishToken["status"], string> = {
  unknown: "Not used yet",
  ok: "Working",
  invalid: "Invalid token",
  exhausted: "Out of credit",
  rate_limited: "Rate limited",
  error: "Temporarily unavailable",
};

function tokenStatusClass(status: FishToken["status"]) {
  if (status === "ok") return "text-accent";
  if (status === "invalid" || status === "exhausted") return "text-destructive";
  return "text-muted";
}

export function SpeechSettings() {
  const speechRate = useSettings((state) => state.speechRate);
  const setSpeechRate = useSettings((state) => state.setSpeechRate);
  const speechEngine = useSettings((state) => state.speechEngine);
  const setSpeechEngine = useSettings((state) => state.setSpeechEngine);
  const fishTokens = useSettings((state) => state.fishTokens);
  const addFishToken = useSettings((state) => state.addFishToken);
  const removeFishToken = useSettings((state) => state.removeFishToken);
  const fishVoiceId = useSettings((state) => state.fishVoiceId);
  const setFishVoiceId = useSettings((state) => state.setFishVoiceId);
  const cloudEngineOrder = useSettings((state) => state.cloudEngineOrder);
  const moveCloudEngine = useSettings((state) => state.moveCloudEngine);
  const orderedEngines = useMemo(
    () => normalizeCloudEngineOrder(cloudEngineOrder),
    [cloudEngineOrder],
  );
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
  const [tokenDraft, setTokenDraft] = useState("");
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [voiceIdDraft, setVoiceIdDraft] = useState(fishVoiceId);
  const [cacheInfo, setCacheInfo] = useState<VoiceCacheInfo | null>(null);
  const [clearingCache, setClearingCache] = useState(false);

  useEffect(() => {
    setVoiceIdDraft(fishVoiceId);
  }, [fishVoiceId]);

  const refreshCacheInfo = useCallback(async () => {
    setCacheInfo(await getVoiceCacheInfo());
  }, []);

  useEffect(() => {
    void refreshCacheInfo();
  }, [refreshCacheInfo]);

  async function clearSavedVoices() {
    if (clearingCache) return;
    setClearingCache(true);
    try {
      await clearVoiceCache();
      await refreshCacheInfo();
    } finally {
      setClearingCache(false);
    }
  }

  function submitToken(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = tokenDraft.trim();
    if (!value) return;
    if (fishTokens.some((token) => token.value === value)) {
      setTokenError("This token is already saved.");
      return;
    }
    if (!addFishToken(value)) {
      setTokenError("Enter a valid Fish Audio token (6-256 characters, no spaces).");
      return;
    }
    setTokenDraft("");
    setTokenError(null);
  }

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
      setCatalog(await getPiperVoices(true));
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
      <div className="flex items-center justify-between gap-3 rounded-xl bg-bg px-3 py-3 shadow-[var(--shadow-border)]">
        <div className="min-w-0">
          <p id="speech-cloud-label" className="text-sm font-medium">
            Cloud voices
          </p>
          <p className="text-xs text-muted">
            Tries free cloud voices in your priority order below. Off means Piper offline only.
          </p>
        </div>
        <Switch
          checked={speechEngine === "auto"}
          onCheckedChange={(checked) => setSpeechEngine(checked ? "auto" : "piper")}
          aria-labelledby="speech-cloud-label"
        />
      </div>
      <div className="flex flex-col gap-2 rounded-xl bg-bg px-3 py-3 shadow-[var(--shadow-border)]">
        <div className="flex items-center justify-between gap-3">
          <p id="cloud-priority-label" className="text-sm font-medium">
            Cloud voice priority
          </p>
          <span className="text-xs text-muted">First available wins</span>
        </div>
        <p className="text-xs leading-relaxed text-muted">
          Cloud voices are called straight from this device — there is no server in between. Only
          free services are used and each clip is saved on this device. Move a voice up or down to
          choose which one is tried first.
        </p>
        <ol className="flex flex-col gap-1.5" aria-labelledby="cloud-priority-label">
          {orderedEngines.map((engine, index) => {
            const info = cloudEngineInfo[engine];
            const cloudEnabled = speechEngine === "auto";
            const fishNeedsToken = engine === "fish" && !fishTokens.length;
            return (
              <li
                key={engine}
                className="flex items-center gap-2 rounded-lg bg-elevated px-2.5 py-2"
              >
                <span className="shrink-0 text-xs tabular-nums text-subtle">{index + 1}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-medium text-fg">{info.title}</p>
                  <p className="text-[11px] text-muted">
                    {fishNeedsToken ? "Add a token below to use this voice" : info.hint}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="shrink-0"
                  disabled={!cloudEnabled || index === 0}
                  aria-label={`Move ${info.title} up`}
                  onClick={() => moveCloudEngine(engine, -1)}
                >
                  <ArrowUp className="size-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="shrink-0"
                  disabled={!cloudEnabled || index === orderedEngines.length - 1}
                  aria-label={`Move ${info.title} down`}
                  onClick={() => moveCloudEngine(engine, 1)}
                >
                  <ArrowDown className="size-3.5" />
                </Button>
              </li>
            );
          })}
        </ol>
      </div>
      <div className="flex flex-col gap-2.5 rounded-xl bg-bg px-3 py-3 shadow-[var(--shadow-border)]">
        <div className="flex items-center gap-2">
          <KeyRound className="size-4 shrink-0 text-muted" aria-hidden="true" />
          <h4 className="text-sm font-medium">Fish Audio tokens</h4>
          <span className="ms-auto text-xs tabular-nums text-muted">{fishTokens.length}/10</span>
        </div>
        <p className="text-xs leading-relaxed text-muted">
          Tokens stay on this device and are only sent to Fish Audio. Each token uses only the free
          models (s3-pro-free, s2.1-pro-free) — paid models are never called — and the next token
          takes over when one runs out of credit.
        </p>
        <form onSubmit={submitToken} className="flex min-w-0 items-center gap-2">
          <label className="sr-only" htmlFor="fish-token-input">
            Fish Audio API token
          </label>
          <input
            id="fish-token-input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={tokenDraft}
            onChange={(event) => {
              setTokenDraft(event.target.value);
              if (tokenError) setTokenError(null);
            }}
            placeholder="Paste a Fish Audio API token"
            className="h-9 min-w-0 flex-1 rounded-lg border border-border bg-elevated px-2.5 text-sm text-fg outline-none placeholder:text-subtle focus-visible:ring-2 focus-visible:ring-accent"
          />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            className="shrink-0"
            disabled={!tokenDraft.trim() || fishTokens.length >= 10}
          >
            <Plus className="size-4" />
            Add
          </Button>
        </form>
        {tokenError ? (
          <p role="alert" className="text-xs text-destructive">
            {tokenError}
          </p>
        ) : null}
        {fishTokens.length ? (
          <ul className="flex flex-col gap-1.5">
            {fishTokens.map((token, index) => (
              <li
                key={token.id}
                className="flex items-center gap-2 rounded-lg bg-elevated px-2.5 py-2"
              >
                <span className="shrink-0 text-xs tabular-nums text-subtle">#{index + 1}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-fg">
                  {"••••••••" + token.value.slice(-4)}
                </span>
                <span className={cn("shrink-0 text-[11px]", tokenStatusClass(token.status))}>
                  {tokenStatusLabels[token.status]}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="shrink-0"
                  aria-label={`Remove token ending in ${token.value.slice(-4)}`}
                  onClick={() => removeFishToken(token.id)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-subtle">
            No tokens saved yet. Without tokens the free neural voices are used.
          </p>
        )}
        <div className="flex flex-col gap-1.5">
          <label htmlFor="fish-voice-id" className="text-xs font-medium text-muted">
            Voice ID (optional)
          </label>
          <input
            id="fish-voice-id"
            autoComplete="off"
            spellCheck={false}
            value={voiceIdDraft}
            onChange={(event) => setVoiceIdDraft(event.target.value)}
            onBlur={() => setFishVoiceId(voiceIdDraft)}
            placeholder="32-character Fish Audio voice ID"
            className="h-9 min-w-0 rounded-lg border border-border bg-elevated px-2.5 font-mono text-xs text-fg outline-none placeholder:font-sans placeholder:text-subtle focus-visible:ring-2 focus-visible:ring-accent"
          />
          <p className="text-[11px] text-subtle">
            Leave empty to use the default Fish Audio voice.
          </p>
        </div>
      </div>
      <div className="flex flex-col gap-2 rounded-xl bg-bg px-3 py-3 shadow-[var(--shadow-border)]">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium">Saved voices on this device</p>
            <p className="text-xs text-muted" aria-live="polite">
              {!cacheInfo
                ? "Checking this device's voice storage…"
                : cacheInfo.clips
                  ? `${cacheInfo.clips} clip${cacheInfo.clips === 1 ? "" : "s"} · ${formatBytes(cacheInfo.bytes)} stored in this browser`
                  : "No clips saved yet. Read-aloud audio is stored here automatically."}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0"
            disabled={!cacheInfo?.clips || clearingCache}
            onClick={() => void clearSavedVoices()}
          >
            {clearingCache ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <Trash2 className="size-4" />
            )}
            Clear
          </Button>
        </div>
        <p className="text-[11px] leading-relaxed text-subtle">
          Cloud speech lives only in this device&apos;s own storage (IndexedDB). Nothing is uploaded
          to or cached on a server, and saved clips play again offline.
        </p>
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
