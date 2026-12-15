import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Pause, Play, SkipBack, SkipForward, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isDesktopApp } from "@/lib/desktop-translation";
import { useSettings } from "@/lib/store";

type Props = { text: string; label: string; lang: string; onClose: () => void };

function speechLocale(language: string) {
  const locales: Record<string, string> = { fa: "fa-IR", en: "en-US", ar: "ar-SA", zh: "zh-CN", pt: "pt-BR" };
  return locales[language] ?? language;
}

export function SpeechPlayer({ text, label, lang, onClose }: Props) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const closeTimerRef = useRef<number | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [duration, setDuration] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shortAudio, setShortAudio] = useState(false);
  const speechRate = useSettings((state) => state.speechRate);
  const desktop = isDesktopApp();
  const estimatedSeconds = text.trim().split(/\s+/).length / (2.6 * speechRate);

  useEffect(() => {
    let active = true;
    setAudioUrl(null);
    setDuration(0);
    setElapsed(0);
    setPlaying(false);
    setShortAudio(false);
    setError(null);
    if (!desktop) {
      if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") {
        setError("گفتار بومی این دستگاه پشتیبانی نمی‌شود.");
        return () => { active = false; };
      }
      const speech = window.speechSynthesis;
      speech.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = speechLocale(lang === "auto" ? "en" : lang);
      utterance.rate = speechRate;
      utterance.onstart = () => active && setPlaying(true);
      utterance.onend = () => {
        if (!active) return;
        setPlaying(false);
        onClose();
      };
      utterance.onerror = () => {
        if (active) setError("گفتار دستگاه در دسترس نیست.");
      };
      speech.speak(utterance);
      return () => {
        active = false;
        speech.cancel();
      };
    }
    const synthesize = window.electronAPI?.synthesizeSpeech;
    if (!synthesize) {
      setError("موتور گفتار پایتون در نسخهٔ دسکتاپ آماده نیست.");
      return () => { active = false; };
    }
    void synthesize({ text, language: lang === "auto" ? "en" : lang.slice(0, 2), speed: speechRate })
      .then((result) => {
        if (active) setAudioUrl(`data:${result.mimeType};base64,${result.audioBase64}`);
      })
      .catch((synthesisError: unknown) => {
        if (active) setError(synthesisError instanceof Error ? synthesisError.message : "تبدیل متن به گفتار انجام نشد.");
      });
    return () => {
      active = false;
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    };
  }, [desktop, lang, onClose, speechRate, text]);

  useEffect(() => () => {
    if (audioUrl?.startsWith("blob:")) URL.revokeObjectURL(audioUrl);
  }, [audioUrl]);

  const handleLoaded = () => {
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(audio.duration)) return;
    setDuration(audio.duration);
    setShortAudio(audio.duration <= 10);
    void audio.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
  };

  const handleEnded = () => {
    setPlaying(false);
    setElapsed(duration);
    if (shortAudio) {
      onClose();
      return;
    }
    closeTimerRef.current = window.setTimeout(onClose, 10_000);
  };

  const toggle = () => {
    if (!desktop) {
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
        setPlaying(true);
      } else {
        window.speechSynthesis.pause();
        setPlaying(false);
      }
      return;
    }
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      void audio.play().then(() => setPlaying(true)).catch(() => setError("پخش صوتی در دسترس نیست."));
    } else {
      audio.pause();
      setPlaying(false);
    }
  };

  const seek = (value: number) => {
    if (audioRef.current) audioRef.current.currentTime = value;
    setElapsed(value);
  };

  if (error) {
    return (
      <div data-translation-ui="" className="fixed bottom-4 left-1/2 z-[55] flex max-w-[min(94vw,40rem)] -translate-x-1/2 items-center gap-3 rounded-2xl border border-white/15 bg-[var(--header)]/95 px-4 py-3 text-xs text-white shadow-[var(--shadow-float)] backdrop-blur-xl" role="alert">
        <span>{error}</span>
        <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}><X className="size-4" /></Button>
      </div>
    );
  }

  if (desktop && !audioUrl) {
    return (
      <div data-translation-ui="" className="fixed bottom-4 left-1/2 z-[55] flex -translate-x-1/2 items-center gap-2 rounded-full border border-white/15 bg-[var(--header)]/95 px-4 py-2 text-xs text-white shadow-[var(--shadow-float)] backdrop-blur-xl" role="status" aria-live="polite">
        <LoaderCircle className="size-4 animate-spin" />
        <span>در حال آماده‌سازی صدا…</span>
      </div>
    );
  }

  if (!desktop && estimatedSeconds <= 10) return null;
  if (desktop && !audioUrl) return null;

  return (
    <>
      {desktop ? <audio ref={audioRef} src={audioUrl ?? undefined} onLoadedMetadata={handleLoaded} onTimeUpdate={() => setElapsed(audioRef.current?.currentTime ?? 0)} onEnded={handleEnded} onError={() => setError("پخش صوتی در دسترس نیست.")} preload="auto" /> : null}
      {(!desktop || duration > 10) && (
        <div data-translation-ui="" className="fixed inset-x-1/2 bottom-4 z-[55] flex w-[min(94vw,40rem)] -translate-x-1/2 items-center gap-2 rounded-2xl border border-white/15 bg-[var(--header)]/95 px-3 py-2 text-white shadow-[var(--shadow-float)] backdrop-blur-xl" dir="ltr" role="group" aria-label={`${label} speech controls`}>
          {desktop ? <Button variant="ghost" size="icon-sm" aria-label="Rewind" onClick={() => seek(Math.max(0, elapsed - 5))}><SkipBack className="size-4" /></Button> : null}
          <Button variant="ghost" size="icon-sm" aria-label={playing ? "Pause" : "Resume"} onClick={toggle}>{playing ? <Pause className="size-4" /> : <Play className="size-4" />}</Button>
          {desktop ? (
            <>
              <input aria-label={`${label} playback position`} className="min-w-0 flex-1 accent-[var(--accent)]" type="range" min={0} max={duration} step={0.1} value={elapsed} onChange={(event) => seek(Number(event.target.value))} />
              <span className="w-20 text-center text-[11px] tabular-nums text-white/70">{Math.floor(elapsed)}s / {Math.floor(duration)}s</span>
              <Button variant="ghost" size="icon-sm" aria-label="Forward" onClick={() => seek(Math.min(duration, elapsed + 5))}><SkipForward className="size-4" /></Button>
            </>
          ) : <span className="flex-1 text-xs text-white/75">در حال خواندن متن</span>}
          <Button variant="ghost" size="icon-sm" aria-label="Close player" onClick={onClose}><X className="size-4" /></Button>
        </div>
      )}
    </>
  );
}

export default SpeechPlayer;
