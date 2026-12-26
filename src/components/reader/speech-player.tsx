import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LoaderCircle, Pause, Play, RotateCcw, RotateCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getRecommendedPiperVoice } from "@/lib/piper-voices";
import { useSettings } from "@/lib/store";
import { streamSpeechAudio, type SpeechChunkEngine } from "@/lib/tts";

type Props = { text: string; label: string; lang: string; onClose: () => void };
type Segment = { url: string; engine: SpeechChunkEngine; model?: string; duration: number | null };

function formatTime(seconds: number) {
  const safeSeconds = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(safeSeconds / 60)}:${String(safeSeconds % 60).padStart(2, "0")}`;
}

const engineNames: Record<SpeechChunkEngine, string> = {
  fish: "Fish Audio",
  freeapi: "FreeApi voice",
  google: "Google voice",
  cache: "Saved on device",
  piper: "Piper offline",
};

const barClass =
  "fixed inset-x-2 bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-[55] mx-auto flex max-w-xl items-center gap-1 rounded-2xl border border-white/15 bg-[var(--header)]/95 p-1.5 text-white shadow-[var(--shadow-float)] backdrop-blur-xl";

export function SpeechPlayer({ text, label, lang, onClose }: Props) {
  const speechRate = useSettings((state) => state.speechRate);
  const speechEngine = useSettings((state) => state.speechEngine);
  const fishTokens = useSettings((state) => state.fishTokens);
  const fishVoiceId = useSettings((state) => state.fishVoiceId);
  const cloudEngineOrder = useSettings((state) => state.cloudEngineOrder);
  const piperVoiceIds = useSettings((state) => state.piperVoiceIds);
  const piperVoiceCatalog = useSettings((state) => state.piperVoiceCatalog);
  const applyFishTokenOutcomes = useSettings((state) => state.applyFishTokenOutcomes);

  const piperLanguage = (lang === "auto" ? "en" : lang).slice(0, 2).toLowerCase();
  const piperVoiceId =
    piperVoiceIds[piperLanguage] ?? getRecommendedPiperVoice(piperVoiceCatalog, piperLanguage)?.id;
  const tokenKey = useMemo(
    () => fishTokens.map((token) => token.value).join("\n"),
    [fishTokens],
  );
  const tokenValues = useMemo(() => (tokenKey ? tokenKey.split("\n") : []), [tokenKey]);

  const [segments, setSegments] = useState<Segment[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [segmentTime, setSegmentTime] = useState(0);
  const [synthesizing, setSynthesizing] = useState(true);
  const [progress, setProgress] = useState<number | null>(null);
  const [waitingForNext, setWaitingForNext] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement>(null);
  const wantPlayRef = useRef(false);
  const autoplayRef = useRef(false);
  const pendingSeekRef = useRef<number | null>(null);
  const objectUrlsRef = useRef<string[]>([]);
  const speechRateRef = useRef(speechRate);
  speechRateRef.current = speechRate;

  const tryPlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !wantPlayRef.current || !audio.paused || audio.ended) return;
    void audio
      .play()
      .then(() => setPlaying(true))
      .catch(() => setPlaying(false));
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const createdUrls: string[] = [];
    objectUrlsRef.current = createdUrls;

    setSegments([]);
    setActiveIndex(0);
    setPlaying(false);
    setSegmentTime(0);
    setSynthesizing(true);
    setProgress(null);
    setWaitingForNext(false);
    setError(null);
    wantPlayRef.current = false;
    autoplayRef.current = true;
    pendingSeekRef.current = null;

    const run = async () => {
      try {
        for await (const chunk of streamSpeechAudio({
          text,
          lang,
          engine: speechEngine,
          tokens: tokenValues,
          engineOrder: cloudEngineOrder,
          fishVoiceId: fishVoiceId || undefined,
          piperLanguage,
          piperVoiceId,
          onTokenOutcome: applyFishTokenOutcomes,
          onProgress: (fraction) => {
            if (!controller.signal.aborted) setProgress(fraction);
          },
          signal: controller.signal,
        })) {
          if (controller.signal.aborted) {
            if (chunk.url.startsWith("blob:")) URL.revokeObjectURL(chunk.url);
            return;
          }
          if (chunk.url.startsWith("blob:")) createdUrls.push(chunk.url);
          setSegments((previous) => [
            ...previous,
            { url: chunk.url, engine: chunk.engine, model: chunk.model, duration: null },
          ]);
        }
        if (!controller.signal.aborted) setSynthesizing(false);
      } catch (synthesisError) {
        if (controller.signal.aborted) return;
        setSynthesizing(false);
        setError(
          synthesisError instanceof Error ? synthesisError.message : "Speech generation failed.",
        );
      }
    };
    void run();

    return () => {
      controller.abort();
      for (const url of createdUrls) URL.revokeObjectURL(url);
      createdUrls.length = 0;
    };
  }, [
    applyFishTokenOutcomes,
    cloudEngineOrder,
    fishVoiceId,
    lang,
    piperLanguage,
    piperVoiceId,
    speechEngine,
    text,
    tokenValues,
  ]);

  useEffect(() => {
    if (!segments.length) return;
    if (autoplayRef.current) {
      autoplayRef.current = false;
      wantPlayRef.current = true;
      tryPlay();
      return;
    }
    if (waitingForNext) {
      const nextIndex = activeIndex + 1;
      if (nextIndex < segments.length) {
        setWaitingForNext(false);
        setActiveIndex(nextIndex);
      }
    }
  }, [segments, waitingForNext, activeIndex, tryPlay]);

  useEffect(() => {
    setSegmentTime(pendingSeekRef.current ?? 0);
  }, [activeIndex]);

  useEffect(() => {
    const audio = audioRef.current;
    if (audio) audio.playbackRate = speechRate;
  }, [speechRate, activeIndex, segments.length]);

  const activeSegment = segments[activeIndex];

  const elapsedBefore = (index: number) => {
    let total = 0;
    for (let cursor = 0; cursor < index; cursor += 1) total += segments[cursor]?.duration ?? 0;
    return total;
  };
  const totalDuration = segments.reduce((sum, segment) => sum + (segment.duration ?? 0), 0);
  const currentTime = elapsedBefore(activeIndex) + segmentTime;

  const seekTo = (target: number) => {
    let remaining = Math.max(0, target);
    for (let index = 0; index < segments.length; index += 1) {
      const duration = segments[index].duration;
      if (duration == null) return;
      const clamped = Math.min(remaining, duration);
      if (remaining <= duration || index === segments.length - 1) {
        if (index === activeIndex) {
          const audio = audioRef.current;
          if (audio) audio.currentTime = clamped;
          setSegmentTime(clamped);
        } else {
          pendingSeekRef.current = clamped;
          setActiveIndex(index);
        }
        return;
      }
      remaining -= duration;
    }
  };

  const seekBy = (delta: number) => {
    if (!totalDuration) return;
    seekTo(Math.min(totalDuration, Math.max(0, currentTime + delta)));
  };

  const toggle = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      wantPlayRef.current = true;
      void audio
        .play()
        .then(() => setPlaying(true))
        .catch(() => setPlaying(false));
    } else {
      wantPlayRef.current = false;
      audio.pause();
      setPlaying(false);
    }
  };

  const handleEnded = () => {
    setPlaying(false);
    const nextIndex = activeIndex + 1;
    if (nextIndex < segments.length) {
      setActiveIndex(nextIndex);
      return;
    }
    if (synthesizing) {
      setWaitingForNext(true);
      return;
    }
    onClose();
  };

  const handleLoadedMetadata = (event: React.SyntheticEvent<HTMLAudioElement>) => {
    const audio = event.currentTarget;
    audio.playbackRate = speechRateRef.current;
    const duration = Number.isFinite(audio.duration) ? audio.duration : null;
    setSegments((previous) =>
      previous.map((segment, index) =>
        index === activeIndex ? { ...segment, duration } : segment,
      ),
    );
    const pending = pendingSeekRef.current;
    if (pending != null) {
      pendingSeekRef.current = null;
      audio.currentTime = duration != null ? Math.min(pending, duration) : pending;
    }
    tryPlay();
  };

  const closeButton = (
    <Button
      variant="ghost"
      size="icon"
      className="shrink-0 text-white/80 hover:text-white"
      aria-label="Close player"
      onClick={onClose}
    >
      <X className="size-4" />
    </Button>
  );

  if (error) {
    return (
      <div data-translation-ui="" className={barClass} role="alert">
        <span className="min-w-0 flex-1 px-3 text-sm">{error}</span>
        {closeButton}
      </div>
    );
  }

  if (!activeSegment) {
    const statusText =
      speechEngine === "piper"
        ? "Synthesizing with the offline voice…"
        : tokenValues.length
          ? "Trying your Fish Audio tokens…"
          : "Trying free voices…";
    return (
      <div data-translation-ui="" className={barClass} role="status" aria-live="polite">
        <LoaderCircle className="ms-2 size-4 shrink-0 animate-spin" aria-hidden />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5 px-2">
          <span className="truncate text-sm">{statusText}</span>
          <div className="h-1 overflow-hidden rounded-full bg-white/15">
            <div
              className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-300"
              style={{ width: `${Math.round((progress ?? 0.04) * 100)}%` }}
            />
          </div>
        </div>
        {closeButton}
      </div>
    );
  }

  const engineLabel = activeSegment.model
    ? `${engineNames[activeSegment.engine]} · ${activeSegment.model}`
    : engineNames[activeSegment.engine];

  return (
    <>
      <audio
        ref={audioRef}
        src={activeSegment.url}
        onLoadedMetadata={handleLoadedMetadata}
        onCanPlay={tryPlay}
        onTimeUpdate={(event) => setSegmentTime(event.currentTarget.currentTime)}
        onEnded={handleEnded}
        onPause={() => setPlaying(false)}
        onPlay={() => setPlaying(true)}
      />
      <div
        data-translation-ui=""
        className={barClass}
        dir="ltr"
        role="group"
        aria-label={`${label} playback`}
      >
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0 rounded-xl bg-white/10 hover:bg-white/20"
          aria-label={waitingForNext ? "Preparing next part" : playing ? "Pause" : "Play"}
          aria-busy={waitingForNext}
          disabled={waitingForNext}
          onClick={toggle}
        >
          {waitingForNext ? (
            <LoaderCircle className="size-4 animate-spin" />
          ) : playing ? (
            <Pause className="size-4" />
          ) : (
            <Play className="size-4" />
          )}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="hidden shrink-0 sm:inline-flex"
          aria-label="Back 10 seconds"
          onClick={() => seekBy(-10)}
        >
          <RotateCcw className="size-4" />
        </Button>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 px-2">
          <input
            type="range"
            aria-label="Seek"
            min={0}
            max={Math.max(totalDuration, 0.1)}
            step="0.1"
            value={Math.min(currentTime, Math.max(totalDuration, 0.1))}
            disabled={!totalDuration}
            onChange={(event) => seekTo(Number(event.target.value))}
            className="h-1.5 w-full cursor-pointer accent-[var(--accent)] disabled:opacity-50"
          />
          <div className="flex justify-between gap-2 text-[11px] tabular-nums text-white/60">
            <span>{formatTime(currentTime)}</span>
            <span className="min-w-0 truncate px-1">
              {label} · {engineLabel}
            </span>
            <span>{formatTime(totalDuration)}</span>
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="hidden shrink-0 sm:inline-flex"
          aria-label="Forward 10 seconds"
          onClick={() => seekBy(10)}
        >
          <RotateCw className="size-4" />
        </Button>
        {closeButton}
      </div>
    </>
  );
}
