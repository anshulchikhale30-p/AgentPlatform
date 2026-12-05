import { unconfiguredSpeechProvider, type SpeechProvider } from "./voice.ts";

/**
 * Server-side, OpenAI-compatible speech-to-text provider. Credentials and the
 * endpoint live only in the deployment environment; the browser never receives
 * them. When the deployment has not configured a provider, transcription fails
 * explicitly instead of fabricating text.
 */
export function speechProviderFromEnv(env: NodeJS.ProcessEnv = process.env): SpeechProvider {
  const baseUrl = env.SPEECH_BASE_URL;
  const model = env.SPEECH_MODEL;
  if (!baseUrl || !model) return unconfiguredSpeechProvider();
  const endpoint = new URL("audio/transcriptions", baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  const apiKey = env.SPEECH_API_KEY;
  const languages = (env.SPEECH_LANGUAGES ?? "en")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  return {
    name: env.SPEECH_PROVIDER_NAME ?? "openai-compatible",
    location: "server",
    languages: languages.length > 0 ? languages : ["en"],
    async transcribe({ audio, mimeType, language, signal }) {
      const form = new FormData();
      form.set("file", new Blob([new Uint8Array(audio)], { type: mimeType }), "audio");
      form.set("model", model);
      if (language) form.set("language", language);
      const response = await fetch(endpoint, {
        method: "POST",
        headers: apiKey ? { authorization: `Bearer ${apiKey}` } : undefined,
        body: form,
        signal,
      });
      if (!response.ok) {
        throw new Error(`Speech provider returned HTTP ${response.status}`);
      }
      const payload = (await response.json()) as { text?: unknown; language?: unknown };
      return {
        text: typeof payload.text === "string" ? payload.text : "",
        language: typeof payload.language === "string" ? payload.language : (language ?? "en"),
      };
    },
  };
}
