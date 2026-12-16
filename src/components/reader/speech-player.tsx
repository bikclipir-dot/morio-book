import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Pause, Play, SkipBack, SkipForward, X } from "lucide-react";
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

export function SpeechPlayer({ text, label, lang, onClose }: Props) {
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [status, setStatus] = useState("در حال آماده‌سازی گفتار…");
  const [error, setError] = useState<string | null>(null);
  const [piperUrl, setPiperUrl] = useState<string | null>(null);
  const speechRate = useSettings((state) => state.speechRate);
  const desktop = isDesktopApp();
  const isPersian = lang === "fa" || lang.startsWith("fa-");
  const audioRef = useRef<HTMLAudioElement>(null);
  const workerRef = useRef<Worker | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const requestIdRef = useRef(0);

  useEffect(() => {
    let active = true;
    if (isPersian) {
      const requestId = ++requestIdRef.current;
      const worker = new Worker("/tiny-ava/worker.js");
      workerRef.current = worker;
      worker.onmessage = (event: MessageEvent<AvaMessage>) => {
        const message = event.data;
        if (!active || (message.id !== undefined && message.id !== requestId)) return;
        if (message.type === "status") {
          setStatus(message.text ?? "در حال آماده‌سازی مدل فارسی…");
          return;
        }
        if (message.type === "ready") {
          setStatus("در حال تولید گفتار فارسی…");
          worker.postMessage({ type: "speak", id: requestId, text, voice: "parisa", speed: speechRate });
          return;
        }
        if (message.type === "chunk") {
          const completed = (message.index ?? 0) + 1;
          setStatus(`بخش ${completed} از ${message.total ?? completed} آماده شد…`);
          return;
        }
        if (message.type === "done" && message.audio && message.sampleRate) {
          const url = URL.createObjectURL(toWav(message.audio, message.sampleRate));
          audioUrlRef.current = url;
          setStatus("");
          window.setTimeout(() => {
            if (active) void audioRef.current?.play().then(() => setPlaying(true)).catch(() => setError("پخش صدای فارسی ممکن نشد."));
          }, 0);
          return;
        }
        if (message.type === "error") setError(message.message || "تولید گفتار فارسی ناموفق بود.");
      };
      worker.onerror = () => setError("بارگذاری موتور گفتار فارسی ناموفق بود.");
      worker.postMessage({ type: "load" });
      return () => {
        active = false;
        worker.postMessage({ type: "cancel", id: requestId });
        worker.terminate();
        if (workerRef.current === worker) workerRef.current = null;
        if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
      };
    }

    if (desktop) {
      const synthesize = window.electronAPI?.synthesizeSpeech;
      if (!synthesize) {
        setError("موتور گفتار Piper در نسخهٔ دسکتاپ در دسترس نیست.");
        return () => { active = false; };
      }
      setPiperUrl(null);
      setStatus("در حال آماده‌سازی صدای Piper…");
      void synthesize({ text, language: (lang === "auto" ? "en" : lang).slice(0, 2).toLowerCase(), speed: speechRate })
        .then((result) => {
          if (active) setPiperUrl(URL.createObjectURL(new Blob([Uint8Array.from(atob(result.audioBase64), (character) => character.charCodeAt(0))], { type: result.mimeType })));
        })
        .catch((synthesisError: unknown) => {
          if (active) setError(synthesisError instanceof Error ? synthesisError.message : "تبدیل متن به گفتار انجام نشد.");
        });
      return () => { active = false; };
    }

    if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") {
      setError("گفتار دستگاه در دسترس نیست.");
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
      if (active && event.error !== "canceled" && event.error !== "interrupted") setError("صدای انتخاب‌شده در این دستگاه در دسترس نیست.");
    };
    speech.cancel();
    speech.speak(utterance);
    return () => {
      active = false;
      speech.cancel();
    };
  }, [desktop, isPersian, lang, onClose, speechRate, text]);

  useEffect(() => () => {
    if (piperUrl) URL.revokeObjectURL(piperUrl);
  }, [piperUrl]);

  useEffect(() => {
    if (!desktop || !piperUrl) return;
    void audioRef.current?.play().then(() => setPlaying(true)).catch(() => setError("پخش صدای Piper ممکن نشد."));
  }, [desktop, piperUrl]);

  const toggle = () => {
    if (isPersian || desktop) {
      const audio = audioRef.current;
      if (!audio) return;
      if (audio.paused) void audio.play().then(() => setPlaying(true)).catch(() => setError("پخش صدا ممکن نشد."));
      else {
        audio.pause();
        setPlaying(false);
      }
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

  if (error) {
    return (
      <div data-translation-ui="" className="fixed bottom-4 left-1/2 z-[55] flex max-w-[min(94vw,40rem)] -translate-x-1/2 items-center gap-3 rounded-2xl border border-white/15 bg-[var(--header)]/95 px-4 py-3 text-xs text-white shadow-[var(--shadow-float)] backdrop-blur-xl" role="alert">
        <span>{error}</span>
        <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}><X className="size-4" /></Button>
      </div>
    );
  }

  if ((isPersian && !audioUrlRef.current) || (desktop && !piperUrl)) {
    return (
      <div data-translation-ui="" className="fixed bottom-4 left-1/2 z-[55] flex -translate-x-1/2 items-center gap-2 rounded-full border border-white/15 bg-[var(--header)]/95 px-4 py-2 text-xs text-white shadow-[var(--shadow-float)] backdrop-blur-xl" role="status" aria-live="polite">
        <LoaderCircle className="size-4 animate-spin" />
        <span>{status}</span>
        <Button variant="ghost" size="icon-sm" aria-label="Close player" onClick={onClose}><X className="size-4" /></Button>
      </div>
    );
  }

  return (
    <>
      {isPersian || desktop ? <audio ref={audioRef} src={isPersian ? audioUrlRef.current ?? undefined : piperUrl ?? undefined} onLoadedMetadata={(event) => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)} onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)} onEnded={onClose} onPause={() => setPlaying(false)} onPlay={() => setPlaying(true)} /> : null}
      <div data-translation-ui="" className="fixed inset-x-1/2 bottom-4 z-[55] flex w-[min(94vw,40rem)] -translate-x-1/2 items-center gap-1 rounded-2xl border border-white/15 bg-[var(--header)]/95 px-2 py-2 text-white shadow-[var(--shadow-float)] backdrop-blur-xl" dir="ltr" role="group" aria-label={`${label} speech controls`}>
        <Button variant="ghost" size="icon-sm" aria-label={playing ? "Pause" : "Resume"} onClick={toggle}>{playing ? <Pause className="size-4" /> : <Play className="size-4" />}</Button>
        {isPersian || desktop ? (
          <>
            <Button variant="ghost" size="icon-sm" aria-label="Back 10 seconds" onClick={() => { if (audioRef.current) audioRef.current.currentTime = Math.max(0, audioRef.current.currentTime - 10); }}><SkipBack className="size-4" /></Button>
            <span className="min-w-9 text-center text-[11px] tabular-nums text-white/70">{formatTime(currentTime)}</span>
            <input type="range" aria-label="Seek playback" min={0} max={duration || 0} step="0.1" value={Math.min(currentTime, duration || 0)} disabled={!duration} onChange={(event) => { const nextTime = Number(event.target.value); if (audioRef.current) audioRef.current.currentTime = nextTime; setCurrentTime(nextTime); }} className="h-1.5 min-w-0 flex-1 cursor-pointer accent-[var(--accent)] disabled:opacity-50" />
            <span className="min-w-9 text-center text-[11px] tabular-nums text-white/70">{formatTime(duration)}</span>
            <Button variant="ghost" size="icon-sm" aria-label="Forward 10 seconds" onClick={() => { const audio = audioRef.current; if (audio && Number.isFinite(audio.duration)) audio.currentTime = Math.min(audio.duration, audio.currentTime + 10); }}><SkipForward className="size-4" /></Button>
          </>
        ) : <span className="flex-1 text-xs text-white/75">در حال خواندن با صدای دستگاه</span>}
        <Button variant="ghost" size="icon-sm" aria-label="Close player" onClick={onClose}><X className="size-4" /></Button>
      </div>
    </>
  );
}

export default SpeechPlayer;
