import { ForbiddenError, UnavailableError, ValidationError } from "./errors.ts";

export type SpeechProvider = Readonly<{
  name: string;
  location: "server";
  languages: readonly string[];
  transcribe(input: {
    audio: Uint8Array;
    mimeType: string;
    language?: string;
    signal?: AbortSignal;
  }): Promise<{ text: string; language: string }>;
}>;

export type VoicePrompt = Readonly<{
  text: string;
  source: "text" | "speech";
  /** True when accompanying audio was present and intentionally not processed. */
  audioIgnored: boolean;
}>;

export type VoicePolicy = Readonly<{
  tenantVoiceEnabled: boolean;
  botVoiceEnabled: boolean;
  language?: string;
}>;

/**
 * Text-first voice handling:
 * - non-whitespace text always wins and any audio is ignored (never fetched);
 * - audio-only input requires both tenant and bot voice permission;
 * - failed or empty transcription is an explicit failure, never an empty turn;
 * - raw audio is never persisted here.
 */
export function voiceService(provider: SpeechProvider) {
  return {
    disclosure() {
      return {
        provider: provider.name,
        processingLocation: provider.location,
        languages: [...provider.languages],
        rawAudioRetention: "none" as const,
      };
    },

    async promptFor(
      input: { text: string; audio?: { mimeType: string; data: Uint8Array } },
      policy: VoicePolicy,
      signal?: AbortSignal,
    ): Promise<VoicePrompt> {
      if (input.text.trim().length > 0) {
        return { text: input.text, source: "text", audioIgnored: input.audio !== undefined };
      }
      if (!input.audio) {
        throw new ValidationError("A message must contain text or authorized speech audio");
      }
      if (!policy.tenantVoiceEnabled || !policy.botVoiceEnabled) {
        throw new ForbiddenError("Voice input is not enabled for this bot");
      }
      if (input.audio.data.byteLength === 0) {
        throw new ValidationError("The speech recording was empty");
      }
      if (signal?.aborted) throw new ValidationError("Speech transcription was cancelled");
      let result: { text: string; language: string };
      try {
        result = await provider.transcribe({
          audio: input.audio.data,
          mimeType: input.audio.mimeType,
          language: policy.language,
          signal,
        });
      } catch (cause) {
        throw new UnavailableError(
          `Speech transcription failed: ${cause instanceof Error ? cause.message : String(cause)}`,
          "speech_failed",
        );
      }
      if (result.text.trim().length === 0) {
        throw new UnavailableError("Speech transcription returned no text", "speech_empty");
      }
      return { text: result.text, source: "speech", audioIgnored: false };
    },
  };
}

export type VoiceService = ReturnType<typeof voiceService>;

/** Default server-side provider placeholder; deployment supplies the real one. */
export function unconfiguredSpeechProvider(): SpeechProvider {
  return {
    name: "unconfigured",
    location: "server",
    languages: [],
    async transcribe() {
      throw new UnavailableError("No speech provider is configured", "speech_unavailable");
    },
  };
}
