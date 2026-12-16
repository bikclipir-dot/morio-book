import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { PiperVoice } from "@/lib/desktop-translation";

export type TranslateMode = "split" | "replace" | "float";
export type ThemeMode = "system" | "light" | "dark";
export type TranslationEngine = "online" | "offline";

export type HistoryItem = {
  id: string;
  source: string;
  translation: string;
  sourceLang: string;
  targetLang: string;
  ts: number;
};

type SettingsState = {
  theme: ThemeMode;
  sourceLang: string;
  targetLang: string;
  mode: TranslateMode;
  autoTranslate: boolean;
  autoOcr: boolean;
  pdfDarkMode: boolean;
  bookmarksOpen: boolean;
  page: number;
  zoom: number;
  pdfSource: "empty" | "upload";
  uploadName: string;
  history: HistoryItem[];
  translationEngine: TranslationEngine;
  speechRate: number;
  persianSpeechEngine: "tiny" | "piper";
  piperVoiceCatalog: PiperVoice[];
  piperVoiceIds: Record<string, string>;
  setTheme: (theme: ThemeMode) => void;
  setSourceLang: (code: string) => void;
  setTargetLang: (code: string) => void;
  setMode: (mode: TranslateMode) => void;
  setAutoTranslate: (value: boolean) => void;
  setAutoOcr: (value: boolean) => void;
  setPdfDarkMode: (value: boolean) => void;
  setBookmarksOpen: (value: boolean) => void;
  setPage: (page: number) => void;
  setZoom: (zoom: number) => void;
  setPdfSource: (source: "empty" | "upload", name?: string) => void;
  setTranslationEngine: (engine: TranslationEngine) => void;
  setSpeechRate: (rate: number) => void;
  setPersianSpeechEngine: (engine: "tiny" | "piper") => void;
  setPiperVoiceCatalog: (voices: PiperVoice[]) => void;
  setPiperVoiceId: (language: string, voiceId: string) => void;
  addHistory: (item: Omit<HistoryItem, "id" | "ts">) => void;
  clearHistory: () => void;
};

export const DEFAULT_PDF_URL = "/book.pdf";

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      theme: "system",
      sourceLang: "en",
      targetLang: "fa",
      mode: "split",
      autoTranslate: false,
      autoOcr: false,
      pdfDarkMode: false,
      bookmarksOpen: true,
      page: 1,
      zoom: 1,
      pdfSource: "empty",
      uploadName: "",
      history: [],
      translationEngine: "online",
      speechRate: 1,
      persianSpeechEngine: "tiny",
      piperVoiceCatalog: [],
      piperVoiceIds: {},
      setTheme: (theme) => set({ theme }),
      setSourceLang: (sourceLang) => set({ sourceLang }),
      setTargetLang: (targetLang) => set({ targetLang }),
      setMode: (mode) => set({ mode }),
      setAutoTranslate: (autoTranslate) => set({ autoTranslate }),
      setAutoOcr: (autoOcr) => set({ autoOcr }),
      setPdfDarkMode: (pdfDarkMode) => set({ pdfDarkMode }),
      setBookmarksOpen: (bookmarksOpen) => set({ bookmarksOpen }),
      setPage: (page) => set({ page: Math.max(1, page) }),
      setZoom: (zoom) => set({ zoom: Math.min(3, Math.max(0.2, zoom)) }),
      setPdfSource: (pdfSource, name) =>
        set({
          pdfSource,
          uploadName: pdfSource === "upload" ? (name ?? "") : "",
          page: 1,
        }),
      setTranslationEngine: (translationEngine) => set({ translationEngine }),
      setSpeechRate: (speechRate) => set({ speechRate: Math.min(2, Math.max(0.5, speechRate)) }),
      setPersianSpeechEngine: (persianSpeechEngine) => set({ persianSpeechEngine }),
      setPiperVoiceCatalog: (piperVoiceCatalog) => set({ piperVoiceCatalog }),
      setPiperVoiceId: (language, voiceId) => set((state) => ({ piperVoiceIds: { ...state.piperVoiceIds, [language]: voiceId } })),
      addHistory: (item) =>
        set((state) => ({
          history: [
            {
              ...item,
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              ts: Date.now(),
            },
            ...state.history,
          ].slice(0, 40),
        })),
      clearHistory: () => set({ history: [] }),
    }),
    {
      name: "tarjomaan-settings",
      version: 1,
      migrate: (persistedState) => ({
        ...(persistedState as Partial<SettingsState>),
        autoTranslate: false,
        autoOcr: false,
      } as SettingsState),
      merge: (persistedState, currentState) => {
        const state = persistedState as Partial<SettingsState>;
        return {
          ...currentState,
          ...state,
          sourceLang: state.sourceLang === "auto" || !state.sourceLang ? "en" : state.sourceLang,
          translationEngine: state.translationEngine === "offline" ? "offline" : "online",
          speechRate: typeof state.speechRate === "number" && Number.isFinite(state.speechRate)
            ? Math.min(2, Math.max(0.5, state.speechRate))
            : 1,
          persianSpeechEngine: state.persianSpeechEngine === "piper" ? "piper" : "tiny",
          piperVoiceCatalog: Array.isArray(state.piperVoiceCatalog) ? state.piperVoiceCatalog : [],
          piperVoiceIds: state.piperVoiceIds && typeof state.piperVoiceIds === "object" ? state.piperVoiceIds : {},
          pdfSource: state.pdfSource === "upload" ? "upload" : "empty",
        };
      },
      partialize: (state) => ({
        theme: state.theme,
        sourceLang: state.sourceLang,
        targetLang: state.targetLang,
        mode: state.mode,
        autoTranslate: state.autoTranslate,
        autoOcr: state.autoOcr,
        pdfDarkMode: state.pdfDarkMode,
        bookmarksOpen: state.bookmarksOpen,
        page: state.page,
        zoom: state.zoom,
        pdfSource: state.pdfSource,
        uploadName: state.uploadName,
        history: state.history.slice(0, 12),
        translationEngine: state.translationEngine,
        speechRate: state.speechRate,
        persianSpeechEngine: state.persianSpeechEngine,
        piperVoiceCatalog: state.piperVoiceCatalog,
        piperVoiceIds: state.piperVoiceIds,
      }),
    },
  ),
);
