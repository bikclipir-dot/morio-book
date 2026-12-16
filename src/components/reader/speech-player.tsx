import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Pause, Play, RotateCcw, RotateCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isDesktopApp } from "@/lib/desktop-translation";
import { useSettings } from "@/lib/store";

type Props = { text: string; label: string; lang: string; onClose: () => void };
type AvaMessage = { type: string; id?: number; index?: number; total?: number; audio?: Float32Array; sampleRate?: number; message?: string; text?: string };

function speechLocale(language: string) {
  const locales: Record<string, string> = { fa: "fa-IR", en: "en-US", ar: "ar-SA", zh: "zh-CN", pt: "pt-BR" };
  return locales[language] ?? language;
}

function formatTime(seconds: number) {
  const safeSeconds = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(safeSeconds / 60)}:${String(safeSeconds % 60).padStart(2, "0")}`;
}

function toWav(samples: Float32Array, sampleRate: number) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeString = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) view.setUint8(offset + index, value.charCodeAt(index));
  };
  writeString(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let index = 0; index < samples.length; index += 1) {
    const value = Math.max(-1, Math.min(1, samples[index]));
    view.setInt16(44 + index * 2, value < 0 ? value * 0x8000 : value * 0x7fff, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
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
  const speechRate = useSettings((state) => state.speechRate);
  const persianSpeechEngine = useSettings((state) => state.persianSpeechEngine);
  const piperVoiceIds = useSettings((state) => state.piperVoiceIds);
  const desktop = isDesktopApp();
  const isPersian = lang === "fa" || lang.startsWith("fa-");
  const isTinyPersian = isPersian && (!desktop || persianSpeechEngine === "tiny");
  const piperLanguage = (lang === "auto" ? "en" : lang).slice(0, 2).toLowerCase();
  const piperVoiceId = piperVoiceIds[piperLanguage];
  const usesAudioElement = isTinyPersian || desktop;
  const audioRef = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;
    setError(null);
    setAudioUrl(null);
    setProgress(null);
    setStatus("Preparing voice…");

    if (isTinyPersian) {
      const requestId = Date.now();
      const worker = new Worker("/tiny-ava/worker.js");
      worker.onmessage = (event: MessageEvent<AvaMessage>) => {
        const message = event.data;
        if (!active || (message.id !== undefined && message.id !== requestId)) return;
        if (message.type === "status") {
          setStatus("Loading voice model…");
          return;
        }
        if (message.type === "progress") {
          const total = message.total ?? 1;
          setStatus(`Generating speech ${(message.index ?? 0) + 1}/${total}`);
          setProgress(((message.index ?? 0) + 1) / total);
          return;
        }
        if (message.type === "done" && message.audio && message.sampleRate) {
          createdUrl = URL.createObjectURL(toWav(message.audio, message.sampleRate));
          setAudioUrl(createdUrl);
          worker.terminate();
          return;
        }
        if (message.type === "error") setError(message.message || "Speech generation failed.");
      };
      worker.onerror = () => active && setError("Could not load the Persian voice engine.");
      worker.postMessage({ type: "speak", id: requestId, text, voice: "parisa", speed: speechRate });
      return () => {
        active = false;
        worker.terminate();
        if (createdUrl) URL.revokeObjectURL(createdUrl);
      };
    }

    if (desktop) {
      const synthesize = window.electronAPI?.synthesizeSpeech;
      if (!synthesize) {
        setError("Offline voice engine is not available.");
        return () => { active = false; };
      }
      void synthesize({ text, language: piperLanguage, voiceId: piperVoiceId, speed: speechRate })
        .then((result) => {
          if (!active) return;
          const bytes = Uint8Array.from(atob(result.audioBase64), (character) => character.charCodeAt(0));
          createdUrl = URL.createObjectURL(new Blob([bytes], { type: result.mimeType }));
          setAudioUrl(createdUrl);
        })
        .catch((synthesisError: unknown) => {
          if (active) setError(synthesisError instanceof Error ? synthesisError.message : "Speech generation failed.");
        });
      return () => {
        active = false;
        if (createdUrl) URL.revokeObjectURL(createdUrl);
      };
    }

    if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") {
      setError("Speech is not supported on this device.");
      return () => { active = false; };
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
      if (active && event.error !== "canceled" && event.error !== "interrupted") setError("No voice is available for this language on this device.");
    };
    speech.cancel();
    speech.speak(utterance);
    return () => {
      active = false;
      speech.cancel();
    };
  }, [desktop, isTinyPersian, lang, onClose, piperLanguage, piperVoiceId, speechRate, text]);

  useEffect(() => {
    if (!audioUrl) return;
    void audioRef.current?.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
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
    <Button variant="ghost" size="icon" className="shrink-0 text-white/80 hover:text-white" aria-label="Close player" onClick={onClose}>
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
            <div className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-300" style={{ width: `${Math.round((progress ?? 0.04) * 100)}%` }} />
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
          onLoadedMetadata={(event) => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
          onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
          onEnded={onClose}
          onPause={() => setPlaying(false)}
          onPlay={() => setPlaying(true)}
        />
      ) : null}
      <div data-translation-ui="" className={barClass} dir="ltr" role="group" aria-label={`${label} playback`}>
        <Button variant="ghost" size="icon" className="shrink-0 rounded-xl bg-white/10 hover:bg-white/20" aria-label={playing ? "Pause" : "Play"} onClick={toggle}>
          {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
        </Button>
        {usesAudioElement ? (
          <>
            <Button variant="ghost" size="icon" className="hidden shrink-0 sm:inline-flex" aria-label="Back 10 seconds" onClick={() => seekBy(-10)}><RotateCcw className="size-4" /></Button>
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
            <Button variant="ghost" size="icon" className="hidden shrink-0 sm:inline-flex" aria-label="Forward 10 seconds" onClick={() => seekBy(10)}><RotateCw className="size-4" /></Button>
          </>
        ) : <span className="min-w-0 flex-1 truncate px-2 text-sm text-white/80">{label}</span>}
        {closeButton}
      </div>
    </>
  );
}

export default SpeechPlayer;
