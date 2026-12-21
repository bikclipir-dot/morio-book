declare module "piper-tts-web" {
  export type PiperWebVoiceInfo = {
    name: string;
    quality: string;
    language: {
      code: string;
      family: string;
      name_english: string;
    };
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

  export class PiperWebEngine {
    constructor(options?: { voiceProvider?: HuggingFaceVoiceProvider });
    generate(text: string, voiceId: string, speaker?: number): Promise<{ file: Blob; duration: number }>;
    destroy(): void;
  }
}
