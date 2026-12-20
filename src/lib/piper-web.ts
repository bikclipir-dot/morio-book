import { getRecommendedPiperVoice } from "@/lib/piper-voices";
import type { PiperVoice } from "@/lib/desktop-translation";

type PiperWebModule = typeof import("piper-tts-web");
type PiperVoiceInfo = {
  name: string;
  quality: string;
  language: {
    code: string;
    family: string;
    name_english: string;
  };
};
type PiperWebRuntime = {
  api: PiperWebModule;
  provider: import("piper-tts-web").HuggingFaceVoiceProvider;
  engine?: import("piper-tts-web").PiperWebEngine;
};

let runtimePromise: Promise<PiperWebRuntime> | undefined;
const loadedVoiceIds = new Set<string>();

async function getRuntime(): Promise<PiperWebRuntime> {
  runtimePromise ??= import("piper-tts-web").then((api) => ({
    api,
    provider: new api.HuggingFaceVoiceProvider(),
  }));
  return runtimePromise;
}

export async function getPiperWebVoices(): Promise<PiperVoice[]> {
  const { provider } = await getRuntime();
  const voices = await provider.list();
  return Object.entries(voices as Record<string, PiperVoiceInfo>).map(([id, voice]) => ({
    id,
    code: voice.language.family.toLowerCase(),
    locale: voice.language.code,
    languageName: voice.language.name_english,
    name: voice.name.replaceAll("_", " "),
    quality: voice.quality,
    installed: loadedVoiceIds.has(id),
  }));
}

export async function downloadPiperWebVoice(voiceId: string) {
  const voices = await getPiperWebVoices();
  if (!voices.some((voice) => voice.id === voiceId)) {
    throw new Error("Choose a voice from the Piper catalog.");
  }
  const { provider } = await getRuntime();
  await provider.fetch(voiceId);
  loadedVoiceIds.add(voiceId);
}

export async function synthesizePiperWebSpeech(
  text: string,
  language: string,
  preferredVoiceId?: string,
): Promise<Blob> {
  const voices = await getPiperWebVoices();
  const languageVoices = voices.filter((voice) => voice.code === language);
  const voice =
    languageVoices.find((item) => item.id === preferredVoiceId) ??
    getRecommendedPiperVoice(languageVoices, language) ??
    getRecommendedPiperVoice(voices, "en");
  if (!voice) throw new Error(`No Piper voice is available for ${language}.`);

  const runtime = await getRuntime();
  runtime.engine ??= new runtime.api.PiperWebEngine({ voiceProvider: runtime.provider });
  loadedVoiceIds.add(voice.id);
  const audio = await runtime.engine.generate(text, voice.id, 0);
  return audio.file;
}
