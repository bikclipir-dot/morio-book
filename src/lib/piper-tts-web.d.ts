declare module "piper-tts-web" {
  export type PiperWebVoiceInfo = {
    name: string;
    quality: string;
    language: {
      code: string;
      family: string;
      name_english: string;
    };
    phoneme_id_map: Record<string, number[]>;
  };

  export type PiperWebPhonemeData = {
    phoneme_ids: number[];
    phonemes: Array<string | undefined>;
  };

  export type VoiceAssetProvider = {
    fetch(url: string): Promise<unknown>;
    destroy(): void;
  };

  export class HuggingFaceVoiceProvider {
    constructor(options?: { provider?: VoiceAssetProvider; baseUrl?: string; separator?: string });
    list(): Promise<Record<string, PiperWebVoiceInfo>>;
    fetch(voiceId: string): Promise<unknown>;
  }

  export class PhonemizeWebRuntime {
    constructor(options?: { provider?: VoiceAssetProvider; basePath?: string });
    phonemize(text: string, voiceAssets: [PiperWebVoiceInfo, unknown]): Promise<PiperWebPhonemeData>;
    destroy(): void;
  }

  export class PiperWebEngine {
    constructor(options?: {
      voiceProvider?: HuggingFaceVoiceProvider;
      phonemizeRuntime?: PhonemizeWebRuntime;
    });
    generate(text: string, voiceId: string, speaker?: number): Promise<{ file: Blob; duration: number }>;
    destroy(): void;
  }
}
