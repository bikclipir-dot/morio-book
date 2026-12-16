export type Language = {
  code: string;
  label: string;
};

export const SOURCE_LANGUAGES: Language[] = [
  { code: "en", label: "English" },
  { code: "fa", label: "Persian" },
  { code: "ar", label: "Arabic" },
  { code: "tr", label: "Turkish" },
  { code: "fr", label: "French" },
  { code: "de", label: "German" },
  { code: "es", label: "Spanish" },
  { code: "ru", label: "Russian" },
  { code: "zh", label: "Chinese" },
  { code: "ja", label: "Japanese" },
  { code: "ko", label: "Korean" },
  { code: "it", label: "Italian" },
  { code: "pt", label: "Portuguese" },
  { code: "hi", label: "Hindi" },
  { code: "ur", label: "Urdu" },
  { code: "ku", label: "Kurdish" },
  { code: "az", label: "Azerbaijani" },
  { code: "nl", label: "Dutch" },
  { code: "pl", label: "Polish" },
];

export const TARGET_LANGUAGES: Language[] = SOURCE_LANGUAGES.filter(
  (lang) => lang.code !== "auto",
);

export function languageLabel(code: string): string {
  return SOURCE_LANGUAGES.find((lang) => lang.code === code)?.label ?? code;
}
