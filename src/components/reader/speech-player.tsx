import { useEffect, useState } from "react";
import { Pause, Play, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSettings } from "@/lib/store";

type Props = { text: string; label: string; lang: string; onClose: () => void };

function speechLocale(language: string) {
  const locales: Record<string, string> = { fa: "fa-IR", en: "en-US", ar: "ar-SA", zh: "zh-CN", pt: "pt-BR" };
  return locales[language] ?? language;
}

export function SpeechPlayer({ text, label, lang, onClose }: Props) {
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const speechRate = useSettings((state) => state.speechRate);

  useEffect(() => {
    if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") {
      setError("گفتار بومی این دستگاه پشتیبانی نمی‌شود.");
      return;
    }

    const speech = window.speechSynthesis;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = speechLocale(lang === "auto" ? "en" : lang);
    utterance.rate = speechRate;
    utterance.onstart = () => setPlaying(true);
    utterance.onend = () => {
      setPlaying(false);
      onClose();
    };
    utterance.onerror = (event) => {
      setPlaying(false);
      if (event.error !== "canceled" && event.error !== "interrupted") setError("صدای انتخاب‌شده در این دستگاه در دسترس نیست.");
    };
    speech.cancel();
    speech.speak(utterance);

    return () => speech.cancel();
  }, [lang, onClose, speechRate, text]);

  const toggle = () => {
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

  return (
    <div data-translation-ui="" className="fixed inset-x-1/2 bottom-4 z-[55] flex w-[min(94vw,40rem)] -translate-x-1/2 items-center gap-2 rounded-2xl border border-white/15 bg-[var(--header)]/95 px-3 py-2 text-white shadow-[var(--shadow-float)] backdrop-blur-xl" dir="ltr" role="group" aria-label={`${label} speech controls`}>
      <Button variant="ghost" size="icon-sm" aria-label={playing ? "Pause" : "Resume"} onClick={toggle}>{playing ? <Pause className="size-4" /> : <Play className="size-4" />}</Button>
      <span className="flex-1 text-xs text-white/75">در حال خواندن با صدای دستگاه</span>
      <Button variant="ghost" size="icon-sm" aria-label="Close player" onClick={onClose}><X className="size-4" /></Button>
    </div>
  );
}

export default SpeechPlayer;
