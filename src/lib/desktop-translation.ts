export type OfflineLanguage = {
  code: string;
  name: string;
  installed: boolean;
  downloadSize: number;
  supported: boolean;
  builtin: boolean;
};

export type PiperVoice = {
  id: string;
  code: string;
  locale: string;
  languageName: string;
  name: string;
  quality: string;
  installed: boolean;
};

export type OfflineDownloadProgress = {
  language: string;
  downloaded: number;
  total: number;
};

declare global {
  interface Window {
    morioDesktop?: { isDesktop?: boolean };
    electronAPI?: {
      getOfflineLanguages: () => Promise<OfflineLanguage[]>;
      downloadOfflineLanguage: (language: string) => Promise<void>;
      translateOffline: (input: { text: string; sourceLang: string; targetLang: string }) => Promise<{ text: string }>;
      onOfflineDownloadProgress: (callback: (progress: OfflineDownloadProgress) => void) => () => void;
    };
  }
}

export function isDesktopApp() {
  return typeof window !== "undefined" && window.morioDesktop?.isDesktop === true;
}
