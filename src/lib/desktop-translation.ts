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

// Native capabilities are no longer injected as `window.electronAPI` /
// `window.morioDesktop`; they come from the Tauri bridge in
// `src/lib/native/tauri.ts` and `src/lib/native-offline.ts`.
export {};
