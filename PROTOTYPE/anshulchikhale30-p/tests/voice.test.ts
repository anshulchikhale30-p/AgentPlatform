import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { ForbiddenError, UnavailableError, ValidationError } from "../src/platform/errors.ts";
import { speechProviderFromEnv } from "../src/platform/speech.ts";
import {
  unconfiguredSpeechProvider,
  voiceService,
  type SpeechProvider,
  type VoicePolicy,
} from "../src/platform/voice.ts";

const audio = {
  mimeType: "audio/webm",
  data: new Uint8Array([0x01, 0x02, 0x03, 0x04]),
};

const enabled: VoicePolicy = { tenantVoiceEnabled: true, botVoiceEnabled: true };

function provider(
  result: { text: string; language: string } | Error,
  calls: { count: number; input?: Parameters<SpeechProvider["transcribe"]>[0] },
): SpeechProvider {
  return {
    name: "test-speech",
    location: "server",
    languages: ["en", "fr"],
    async transcribe(input) {
      calls.count += 1;
      calls.input = input;
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

test("disclosure reports provider, location, languages and no raw retention", () => {
  const calls = { count: 0 };
  const service = voiceService(provider({ text: "x", language: "en" }, calls));
  assert.deepEqual(service.disclosure(), {
    provider: "test-speech",
    processingLocation: "server",
    languages: ["en", "fr"],
    rawAudioRetention: "none",
  });
});

test("non-whitespace text wins and accompanying audio is never fetched", async () => {
  const calls = { count: 0 };
  const service = voiceService(provider({ text: "should not run", language: "en" }, calls));
  const prompt = await service.promptFor({ text: "typed message", audio }, enabled);
  assert.equal(prompt.source, "text");
  assert.equal(prompt.text, "typed message");
  assert.equal(prompt.audioIgnored, true);
  assert.equal(calls.count, 0);
});

test("tenants without the voice grant cannot submit audio-only input", async () => {
  const calls = { count: 0 };
  const service = voiceService(provider({ text: "should not run", language: "en" }, calls));
  await assert.rejects(
    service.promptFor({ text: "", audio }, { tenantVoiceEnabled: false, botVoiceEnabled: true }),
    (error) => error instanceof ForbiddenError,
  );
  assert.equal(calls.count, 0);
});

test("bots without the voice grant cannot submit audio-only input", async () => {
  const calls = { count: 0 };
  const service = voiceService(provider({ text: "should not run", language: "en" }, calls));
  await assert.rejects(
    service.promptFor({ text: "   ", audio }, { tenantVoiceEnabled: true, botVoiceEnabled: false }),
    (error) => error instanceof ForbiddenError,
  );
  assert.equal(calls.count, 0);
});

test("authorized audio-only input is transcribed with the requested language", async () => {
  const calls: { count: number; input?: Parameters<SpeechProvider["transcribe"]>[0] } = {
    count: 0,
  };
  const service = voiceService(provider({ text: "spoken words", language: "fr" }, calls));
  const prompt = await service.promptFor(
    { text: "", audio },
    { ...enabled, language: "fr" },
  );
  assert.equal(prompt.source, "speech");
  assert.equal(prompt.text, "spoken words");
  assert.equal(prompt.audioIgnored, false);
  assert.equal(calls.count, 1);
  assert.equal(calls.input?.mimeType, "audio/webm");
  assert.equal(calls.input?.language, "fr");
  assert.deepEqual(Array.from(calls.input?.audio ?? []), [0x01, 0x02, 0x03, 0x04]);
});

test("an empty recording is rejected before the provider is called", async () => {
  const calls = { count: 0 };
  const service = voiceService(provider({ text: "should not run", language: "en" }, calls));
  await assert.rejects(
    service.promptFor({ text: "", audio: { mimeType: "audio/webm", data: new Uint8Array() } }, enabled),
    (error) => error instanceof ValidationError,
  );
  assert.equal(calls.count, 0);
});

test("an aborted transcription is rejected without dispatching to the provider", async () => {
  const calls = { count: 0 };
  const service = voiceService(provider({ text: "should not run", language: "en" }, calls));
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    service.promptFor({ text: "", audio }, enabled, controller.signal),
    (error) => error instanceof ValidationError,
  );
  assert.equal(calls.count, 0);
});

test("a provider failure fails closed with the speech_failed code", async () => {
  const calls = { count: 0 };
  const service = voiceService(provider(new Error("provider exploded"), calls));
  await assert.rejects(
    service.promptFor({ text: "", audio }, enabled),
    (error) => error instanceof UnavailableError && error.code === "speech_failed",
  );
  assert.equal(calls.count, 1);
});

test("an empty transcript fails closed with the speech_empty code", async () => {
  const calls = { count: 0 };
  const service = voiceService(provider({ text: "   ", language: "en" }, calls));
  await assert.rejects(
    service.promptFor({ text: "", audio }, enabled),
    (error) => error instanceof UnavailableError && error.code === "speech_empty",
  );
  assert.equal(calls.count, 1);
});

test("unconfigured deployments fail closed instead of fabricating text", async () => {
  const unavailable = unconfiguredSpeechProvider();
  assert.equal(unavailable.name, "unconfigured");
  assert.deepEqual(unavailable.languages, []);
  await assert.rejects(
    unavailable.transcribe({ audio: audio.data, mimeType: audio.mimeType }),
    (error) => error instanceof UnavailableError && error.code === "speech_unavailable",
  );

  const service = voiceService(unavailable);
  assert.equal(service.disclosure().provider, "unconfigured");
  await assert.rejects(
    service.promptFor({ text: "", audio }, enabled),
    (error) =>
      error instanceof UnavailableError &&
      error.code === "speech_failed" &&
      /No speech provider is configured/.test(error.message),
  );
});

test("missing SPEECH_* configuration yields the unconfigured provider", () => {
  const provider = speechProviderFromEnv({} as NodeJS.ProcessEnv);
  assert.equal(provider.name, "unconfigured");
});

test("configured provider posts multipart audio to the OpenAI-compatible endpoint", async () => {
  const seen: {
    url?: string;
    method?: string;
    authorization?: string;
    contentType?: string;
    body?: string;
  } = {};
  const server = createServer(async (request, response) => {
    seen.url = request.url;
    seen.method = request.method;
    seen.authorization = request.headers.authorization;
    seen.contentType = request.headers["content-type"];
    let body = "";
    for await (const chunk of request) body += chunk.toString("utf8");
    seen.body = body;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ text: "hello from stt", language: "fr" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const speech = speechProviderFromEnv({
      SPEECH_BASE_URL: `http://127.0.0.1:${port}/v1/`,
      SPEECH_MODEL: "whisper-test",
      SPEECH_API_KEY: "secret-key",
      SPEECH_LANGUAGES: "en, fr",
      SPEECH_PROVIDER_NAME: "fake-stt",
    } as NodeJS.ProcessEnv);
    assert.equal(speech.name, "fake-stt");
    assert.deepEqual(speech.languages, ["en", "fr"]);

    const result = await speech.transcribe({ audio: audio.data, mimeType: "audio/webm", language: "fr" });
    assert.deepEqual(result, { text: "hello from stt", language: "fr" });
    assert.equal(seen.url, "/v1/audio/transcriptions");
    assert.equal(seen.method, "POST");
    assert.equal(seen.authorization, "Bearer secret-key");
    assert.match(seen.contentType ?? "", /multipart\/form-data/);
    assert.match(seen.body ?? "", /name="model"/);
    assert.match(seen.body ?? "", /whisper-test/);
    assert.match(seen.body ?? "", /name="file"/);
    assert.match(seen.body ?? "", /name="language"/);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("a non-OK speech provider response surfaces the HTTP status", async () => {
  const server = createServer((_request, response) => {
    response.writeHead(502);
    response.end("bad gateway");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const speech = speechProviderFromEnv({
      SPEECH_BASE_URL: `http://127.0.0.1:${port}/`,
      SPEECH_MODEL: "whisper-test",
    } as NodeJS.ProcessEnv);
    await assert.rejects(
      speech.transcribe({ audio: audio.data, mimeType: "audio/webm" }),
      /HTTP 502/,
    );
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
