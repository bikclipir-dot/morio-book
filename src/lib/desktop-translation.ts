export type OfflineLanguage = {
  code: string;
  name: string;
  installed: boolean;
  downloadSize: number;
  supported: boolean;
  builtin: boolean;
};

export type OfflineDownloadProgress = {
  language: string;
  downloaded: number;
  total: number;
};

export type OcrResult = {
  text: string;
  items: Array<{
    text: string;
    left: number;
    top: number;
    width: number;
    height: number;
    fontSize: number;
    parts: Array<{ text: string; rect: { left: number; top: number; width: number; height: number }; fontSize: number }>;
  }>;
};

declare global {
  interface Window {
    morioDesktop?: { isDesktop?: boolean };
    electronAPI?: {
      recognizeText: (imageDataUrl: string, pageWidth: number, pageHeight: number) => Promise<OcrResult>;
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
