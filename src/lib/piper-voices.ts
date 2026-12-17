import type { PiperVoice } from "@/lib/desktop-translation";

const QUALITY_RANK: Record<string, number> = {
  x_low: 0,
  low: 1,
  medium: 2,
  high: 3,
};

function qualityRank(quality: string) {
  return QUALITY_RANK[quality.trim().toLowerCase()] ?? 0;
}

export function getRecommendedPiperVoice(voices: PiperVoice[], language: string) {
  const candidates = voices.filter((voice) => voice.code === language);
  if (!candidates.length) return undefined;

  const persianGanji =
    language === "fa"
      ? candidates.find((voice) => `${voice.id} ${voice.name}`.toLowerCase().includes("ganji"))
      : undefined;
  if (persianGanji) return persianGanji;

  return [...candidates].sort(
    (a, b) =>
      qualityRank(b.quality) - qualityRank(a.quality) ||
      Number(b.installed) - Number(a.installed) ||
      a.id.localeCompare(b.id),
  )[0];
}

export function getPiperVoicesByLanguage(voices: PiperVoice[]) {
  const grouped = new Map<string, PiperVoice[]>();
  for (const voice of voices) {
    grouped.set(voice.code, [...(grouped.get(voice.code) ?? []), voice]);
  }

  return [...grouped.entries()]
    .map(([code, languageVoices]) => ({
      code,
      name: languageVoices[0].languageName,
      voices: [...languageVoices].sort((a, b) => {
        const recommended = getRecommendedPiperVoice(languageVoices, code);
        return (
          Number(b.id === recommended?.id) - Number(a.id === recommended?.id) ||
          qualityRank(b.quality) - qualityRank(a.quality) ||
          a.name.localeCompare(b.name)
        );
      }),
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code));
}
