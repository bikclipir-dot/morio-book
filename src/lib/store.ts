import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { PiperVoice } from "@/lib/desktop-translation";
import {
  DEFAULT_CLOUD_ENGINE_ORDER,
  normalizeCloudEngineOrder,
  type CloudEnginePriority,
} from "@/lib/speech-engines";
import type { SpeechEnginePreference, SpeechTokenOutcome } from "@/lib/tts";

type TranslateMode = "split" | "replace" | "float";
type ThemeMode = "system" | "light" | "dark";
type TranslationEngine = "online" | "offline";
type FishTokenStatus = "unknown" | "ok" | "invalid" | "exhausted" | "rate_limited" | "error";

export type FishToken = { id: string; value: string; status: FishTokenStatus };

const FISH_TOKEN_PATTERN = /^[A-Za-z0-9._-]{6,256}$/;

function normalizeFishTokenStatus(status: string): FishTokenStatus | null {
  return status === "ok" ||
    status === "invalid" ||
    status === "exhausted" ||
    status === "rate_limited" ||
    status === "error"
    ? status
    : null;
}

type HistoryItem = {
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
  pdfDarkMode: boolean;
  bookmarksOpen: boolean;
  page: number;
  zoom: number;
  pdfSource: "empty" | "upload";
  uploadName: string;
  history: HistoryItem[];
  translationEngine: TranslationEngine;
  speechRate: number;
  speechEngine: SpeechEnginePreference;
  fishTokens: FishToken[];
  fishVoiceId: string;
  cloudEngineOrder: CloudEnginePriority[];
  piperVoiceCatalog: PiperVoice[];
  piperVoiceIds: Record<string, string>;
  setTheme: (theme: ThemeMode) => void;
  setSourceLang: (code: string) => void;
  setTargetLang: (code: string) => void;
  setMode: (mode: TranslateMode) => void;
  setAutoTranslate: (value: boolean) => void;
  setPdfDarkMode: (value: boolean) => void;
  setBookmarksOpen: (value: boolean) => void;
  setPage: (page: number) => void;
  setZoom: (zoom: number) => void;
  setPdfSource: (source: "empty" | "upload", name?: string) => void;
  setTranslationEngine: (engine: TranslationEngine) => void;
  setSpeechRate: (rate: number) => void;
  setSpeechEngine: (engine: SpeechEnginePreference) => void;
  addFishToken: (value: string) => boolean;
  removeFishToken: (id: string) => void;
  setFishVoiceId: (voiceId: string) => void;
  moveCloudEngine: (engine: CloudEnginePriority, direction: -1 | 1) => void;
  applyFishTokenOutcomes: (outcomes: SpeechTokenOutcome[]) => void;
  setPiperVoiceCatalog: (voices: PiperVoice[]) => void;
  setPiperVoiceId: (language: string, voiceId: string) => void;
  addHistory: (item: Omit<HistoryItem, "id" | "ts">) => void;
  clearHistory: () => void;
};

export const useSettings = create<SettingsState>()(
  persist(
    (set, get) => ({
      theme: "system",
      sourceLang: "en",
      targetLang: "fa",
      mode: "split",
      autoTranslate: false,
      pdfDarkMode: false,
      bookmarksOpen: true,
      page: 1,
      zoom: 1,
      pdfSource: "empty",
      uploadName: "",
      history: [],
      translationEngine: "online",
      speechRate: 1,
      speechEngine: "auto",
      fishTokens: [],
      fishVoiceId: "",
      cloudEngineOrder: DEFAULT_CLOUD_ENGINE_ORDER,
      piperVoiceCatalog: [],
      piperVoiceIds: {},
      setTheme: (theme) => set({ theme }),
      setSourceLang: (sourceLang) => set({ sourceLang }),
      setTargetLang: (targetLang) => set({ targetLang }),
      setMode: (mode) => set({ mode }),
      setAutoTranslate: (autoTranslate) => set({ autoTranslate }),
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
      setSpeechEngine: (speechEngine) => set({ speechEngine }),
      addFishToken: (value) => {
        const token = value.trim();
        if (!FISH_TOKEN_PATTERN.test(token)) return false;
        const tokens = get().fishTokens;
        if (tokens.some((item) => item.value === token) || tokens.length >= 10) return false;
        set({
          fishTokens: [
            ...tokens,
            { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, value: token, status: "unknown" },
          ],
        });
        return true;
      },
      removeFishToken: (id) =>
        set((state) => ({ fishTokens: state.fishTokens.filter((token) => token.id !== id) })),
      setFishVoiceId: (fishVoiceId) => set({ fishVoiceId: fishVoiceId.trim() }),
      moveCloudEngine: (engine, direction) =>
        set((state) => {
          const order = normalizeCloudEngineOrder(state.cloudEngineOrder);
          const index = order.indexOf(engine);
          const target = index + direction;
          if (index < 0 || target < 0 || target >= order.length) return state;
          const next = [...order];
          [next[index], next[target]] = [next[target], next[index]];
          return { cloudEngineOrder: next };
        }),
      applyFishTokenOutcomes: (outcomes) =>
        set((state) => {
          const statusByValue = new Map<string, FishTokenStatus>();
          for (const outcome of outcomes) {
            const status = normalizeFishTokenStatus(outcome.status);
            if (status) statusByValue.set(outcome.value, status);
          }
          if (!statusByValue.size || !state.fishTokens.length) return state;
          return {
            fishTokens: state.fishTokens.map((token) => {
              const status = statusByValue.get(token.value);
              return status ? { ...token, status } : token;
            }),
          };
        }),
      setPiperVoiceCatalog: (piperVoiceCatalog) => set({ piperVoiceCatalog }),
      setPiperVoiceId: (language, voiceId) =>
        set((state) => ({ piperVoiceIds: { ...state.piperVoiceIds, [language]: voiceId } })),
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
      version: 3,
      migrate: (persistedState) => {
        const migrated = { ...(persistedState as Record<string, unknown>) };
        delete migrated.persianSpeechEngine;
        delete migrated.autoOcr;
        return { ...migrated, autoTranslate: false } as unknown as SettingsState;
      },
      merge: (persistedState, currentState) => {
        const state = persistedState as Partial<SettingsState>;
        return {
          ...currentState,
          ...state,
          sourceLang: state.sourceLang === "auto" || !state.sourceLang ? "en" : state.sourceLang,
          translationEngine: state.translationEngine === "offline" ? "offline" : "online",
          speechRate:
            typeof state.speechRate === "number" && Number.isFinite(state.speechRate)
              ? Math.min(2, Math.max(0.5, state.speechRate))
              : 1,
          speechEngine: state.speechEngine === "piper" ? "piper" : "auto",
          fishTokens: Array.isArray(state.fishTokens)
            ? state.fishTokens.filter(
                (token): token is FishToken =>
                  Boolean(token) &&
                  typeof token.id === "string" &&
                  typeof token.value === "string" &&
                  FISH_TOKEN_PATTERN.test(token.value),
              )
            : [],
          fishVoiceId: typeof state.fishVoiceId === "string" ? state.fishVoiceId : "",
          cloudEngineOrder: normalizeCloudEngineOrder(state.cloudEngineOrder),
          piperVoiceCatalog: Array.isArray(state.piperVoiceCatalog) ? state.piperVoiceCatalog : [],
          piperVoiceIds:
            state.piperVoiceIds && typeof state.piperVoiceIds === "object"
              ? state.piperVoiceIds
              : {},
          pdfSource: state.pdfSource === "upload" ? "upload" : "empty",
        };
      },
      partialize: (state) => ({
        theme: state.theme,
        sourceLang: state.sourceLang,
        targetLang: state.targetLang,
        mode: state.mode,
        autoTranslate: state.autoTranslate,
        pdfDarkMode: state.pdfDarkMode,
        bookmarksOpen: state.bookmarksOpen,
        page: state.page,
        zoom: state.zoom,
        pdfSource: state.pdfSource,
        uploadName: state.uploadName,
        history: state.history.slice(0, 12),
        translationEngine: state.translationEngine,
        speechRate: state.speechRate,
        speechEngine: state.speechEngine,
        fishTokens: state.fishTokens,
        fishVoiceId: state.fishVoiceId,
        cloudEngineOrder: state.cloudEngineOrder,
        piperVoiceCatalog: state.piperVoiceCatalog,
        piperVoiceIds: state.piperVoiceIds,
      }),
    },
  ),
);
