import { useEffect, useMemo, useRef, useState } from "react";
import { LoaderCircle, Pause, Play, RotateCcw, RotateCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isNativeSpeechApp, synthesizeSpeech } from "@/lib/native-offline";
import { getRecommendedPiperVoice } from "@/lib/piper-voices";
import { useSettings } from "@/lib/store";

type Props = { text: string; label: string; lang: string; onClose: () => void };
function speechLocale(language: string) {
  const locales: Record<string, string> = {
    fa: "fa-IR",
    en: "en-US",
    ar: "ar-SA",
    zh: "zh-CN",
    pt: "pt-BR",
  };
  return locales[language] ?? language;
}

function formatTime(seconds: number) {
  const safeSeconds = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(safeSeconds / 60)}:${String(safeSeconds % 60).padStart(2, "0")}`;
}

function splitSpeechText(text: string, maxLength = 420) {
  const sentences = text.match(/[^.!?。！？\n]+[.!?。！？\n]*/gu) ?? [text];
  const chunks: string[] = [];
  let current = "";
  const appendWords = (value: string) => {
    for (const word of value.trim().split(/\s+/u)) {
      if (!word) continue;
      const next = current ? `${current} ${word}` : word;
      if (next.length > maxLength && current) {
        chunks.push(current);
        current = word;
      } else {
        current = next;
      }
    }
  };

  for (const sentence of sentences) {
    const trimmed = sentence.trim();
    if (!trimmed) continue;
    if (trimmed.length > maxLength) {
      appendWords(trimmed);
      continue;
    }
    const next = current ? `${current} ${trimmed}` : trimmed;
    if (next.length > maxLength && current) {
      chunks.push(current);
      current = trimmed;
    } else {
      current = next;
    }
  }

  if (current) chunks.push(current);
  return chunks.length ? chunks : [text];
}

const barClass =
  "fixed inset-x-2 bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-[55] mx-auto flex max-w-xl items-center gap-1 rounded-2xl border border-white/15 bg-[var(--header)]/95 p-1.5 text-white shadow-[var(--shadow-float)] backdrop-blur-xl";

export function SpeechPlayer({ text, label, lang, onClose }: Props) {
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [status, setStatus] = useState("Preparing voice…");
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [chunkIndex, setChunkIndex] = useState(0);
  const speechRate = useSettings((state) => state.speechRate);
  const piperVoiceIds = useSettings((state) => state.piperVoiceIds);
  const piperVoiceCatalog = useSettings((state) => state.piperVoiceCatalog);
  const desktop = isNativeSpeechApp();
  const piperLanguage = (lang === "auto" ? "en" : lang).slice(0, 2).toLowerCase();
  const piperVoiceId =
    piperVoiceIds[piperLanguage] ?? getRecommendedPiperVoice(piperVoiceCatalog, piperLanguage)?.id;
  const speechChunks = useMemo(() => splitSpeechText(text), [text]);
  const usesAudioElement = desktop;
  const audioRef = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;
    setError(null);
    setAudioUrl(null);
    setProgress(null);
    setCurrentTime(0);
    setDuration(0);
    setStatus(`Preparing voice ${chunkIndex + 1} of ${speechChunks.length}…`);

    if (desktop) {
      void synthesizeSpeech({
        text: speechChunks[chunkIndex] ?? text,
        language: piperLanguage,
        voiceId: piperVoiceId,
        speed: speechRate,
      })
        .then((result) => {
          if (!active) return;
          const bytes = Uint8Array.from(atob(result.audioBase64), (character) =>
            character.charCodeAt(0),
          );
          createdUrl = URL.createObjectURL(new Blob([bytes], { type: result.mimeType }));
          setAudioUrl(createdUrl);
        })
        .catch((synthesisError: unknown) => {
          if (active)
            setError(
              synthesisError instanceof Error
                ? synthesisError.message
                : "Speech generation failed.",
            );
        });
      return () => {
        active = false;
        if (createdUrl) URL.revokeObjectURL(createdUrl);
      };
    }

    if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") {
      setError("Speech is not supported on this device.");
      return () => {
        active = false;
      };
    }
    const speech = window.speechSynthesis;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = speechLocale(lang === "auto" ? "en" : lang);
    utterance.rate = speechRate;
    utterance.onstart = () => active && setPlaying(true);
    utterance.onend = () => {
      if (!active) return;
      setPlaying(false);
      onClose();
    };
    utterance.onerror = (event) => {
      if (active && event.error !== "canceled" && event.error !== "interrupted")
        setError("No voice is available for this language on this device.");
    };
    speech.cancel();
    speech.speak(utterance);
    return () => {
      active = false;
      speech.cancel();
    };
  }, [chunkIndex, desktop, lang, onClose, piperLanguage, piperVoiceId, speechChunks, speechRate, text]);

  useEffect(() => {
    if (!audioUrl) return;
    void audioRef.current
      ?.play()
      .then(() => setPlaying(true))
      .catch(() => setPlaying(false));
  }, [audioUrl]);

  const toggle = () => {
    if (usesAudioElement) {
      const audio = audioRef.current;
      if (!audio) return;
      if (audio.paused) void audio.play().catch(() => setError("Playback failed."));
      else audio.pause();
      return;
    }
    if (window.speechSynthesis.paused) {
      window.speechSynthesis.resume();
      setPlaying(true);
    } else {
      window.speechSynthesis.pause();
      setPlaying(false);
    }
  };

  const seekBy = (delta: number) => {
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(audio.duration)) return;
    audio.currentTime = Math.min(audio.duration, Math.max(0, audio.currentTime + delta));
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

  if (usesAudioElement && !audioUrl) {
    return (
      <div data-translation-ui="" className={barClass} role="status" aria-live="polite">
        <LoaderCircle className="ms-2 size-4 shrink-0 animate-spin" aria-hidden />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5 px-2">
          <span className="truncate text-sm">{status}</span>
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

  return (
    <>
      {usesAudioElement ? (
        <audio
          ref={audioRef}
          src={audioUrl ?? undefined}
          onLoadedMetadata={(event) =>
            setDuration(
              Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0,
            )
          }
          onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
          onEnded={() => {
            if (chunkIndex + 1 < speechChunks.length) {
              setChunkIndex((current) => current + 1);
              setCurrentTime(0);
            } else {
              onClose();
            }
          }}
          onPause={() => setPlaying(false)}
          onPlay={() => setPlaying(true)}
        />
      ) : null}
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
          aria-label={playing ? "Pause" : "Play"}
          onClick={toggle}
        >
          {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
        </Button>
        {usesAudioElement ? (
          <>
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
                max={duration || 0}
                step="0.1"
                value={Math.min(currentTime, duration || 0)}
                disabled={!duration}
                onChange={(event) => {
                  const nextTime = Number(event.target.value);
                  if (audioRef.current) audioRef.current.currentTime = nextTime;
                  setCurrentTime(nextTime);
                }}
                className="h-1.5 w-full cursor-pointer accent-[var(--accent)] disabled:opacity-50"
              />
              <div className="flex justify-between text-[11px] tabular-nums text-white/60">
                <span>{formatTime(currentTime)}</span>
                <span className="truncate px-2">{label}</span>
                <span>{formatTime(duration)}</span>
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
          </>
        ) : (
          <span className="min-w-0 flex-1 truncate px-2 text-sm text-white/80">{label}</span>
        )}
        {closeButton}
      </div>
    </>
  );
}

export default SpeechPlayer;
