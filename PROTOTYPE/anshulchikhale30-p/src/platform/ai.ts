import { z } from "zod";
import { UnavailableError, ValidationError } from "./errors.ts";
import type { PlatformStore } from "./store.ts";
import type { BotScope, EffectiveAiConfig } from "./types.ts";

export type Cipher = Readonly<{
  seal(value: string, binding: readonly string[]): string;
  open(value: string, binding: readonly string[]): string;
}>;

const endpointSchema = z.url().refine((value) => {
  const url = new URL(value);
  return (
    (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost")) &&
    !url.username &&
    !url.password
  );
}, "An HTTPS endpoint without embedded credentials is required");

export const botAiConfigInput = z
  .object({
    baseUrl: endpointSchema,
    model: z.string().trim().min(1).max(200).nullable().optional(),
    apiKey: z.string().min(1).max(65536).nullable().optional(),
  })
  .strict();

export const sharedAiConfigSchema = z
  .object({
    baseUrl: endpointSchema,
    model: z.string().trim().min(1).max(200).nullable().optional(),
    apiKey: z.string().min(1).max(65536).nullable().optional(),
  })
  .strict();

export type AiProbe = (config: EffectiveAiConfig) => Promise<void>;

/**
 * Resolve per-bot AI configuration. A bot override automatically replaces the
 * deployment-wide `CHATBOT_AI_CONFIG`; removing it restores the shared value.
 * A failing bot override is reported as an error and never falls back.
 */
export function aiService(store: PlatformStore, cipher: Cipher, shared: unknown, probe?: AiProbe) {
  const binding = (scope: BotScope) => [scope.tenantId, scope.botId, "AI_API_KEY"] as const;

  const parseShared = (): EffectiveAiConfig => {
    const parsed = sharedAiConfigSchema.safeParse(shared);
    if (!parsed.success) {
      throw new UnavailableError("The shared AI provider is not configured", "ai_unavailable");
    }
    return {
      source: "shared",
      baseUrl: parsed.data.baseUrl,
      model: parsed.data.model ?? null,
      apiKey: parsed.data.apiKey ?? null,
    };
  };

  return {
    async save(scope: BotScope, input: unknown) {
      const parsed = botAiConfigInput.parse(input);
      const existing = await store.getBotAiConfig(scope);
      const ciphertext =
        parsed.apiKey === undefined
          ? (existing?.apiKeyCiphertext ?? null)
          : parsed.apiKey === null
            ? null
            : cipher.seal(parsed.apiKey, binding(scope));
      if (parsed.apiKey) {
        // Validate that the key round-trips before persisting it.
        cipher.open(ciphertext!, binding(scope));
      }
      return store.saveBotAiConfig({
        tenantId: scope.tenantId,
        botId: scope.botId,
        baseUrl: parsed.baseUrl,
        model: parsed.model ?? null,
        apiKeyCiphertext: ciphertext,
        updatedAt: new Date(),
      });
    },

    async remove(scope: BotScope) {
      await store.deleteBotAiConfig(scope);
    },

    async effective(scope: BotScope): Promise<EffectiveAiConfig> {
      const config = await store.getBotAiConfig(scope);
      if (!config) return parseShared();
      let apiKey: string | null = null;
      if (config.apiKeyCiphertext) {
        try {
          apiKey = cipher.open(config.apiKeyCiphertext, binding(scope));
        } catch {
          throw new UnavailableError(
            "The bot AI credential could not be decrypted; check the deployment vault key",
            "ai_credential_unavailable",
          );
        }
      }
      const effective: EffectiveAiConfig = {
        source: "bot",
        baseUrl: config.baseUrl,
        model: config.model,
        apiKey,
      };
      if (probe) {
        try {
          await probe(effective);
        } catch (cause) {
          throw new UnavailableError(
            `The bot AI endpoint failed: ${cause instanceof Error ? cause.message : String(cause)}`,
            "ai_endpoint_failed",
          );
        }
      }
      return effective;
    },

    async describe(scope: BotScope) {
      const config = await store.getBotAiConfig(scope);
      return {
        configured: config !== null,
        baseUrl: config?.baseUrl ?? null,
        model: config?.model ?? null,
        hasApiKey: config?.apiKeyCiphertext != null,
      };
    },
  };
}

export type AiService = ReturnType<typeof aiService>;

export function sharedAiConfigFromEnv(
  value: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): unknown {
  if (!value || !value.trim()) {
    const baseUrl = env.CHATBOT_AI_BASE_URL;
    if (!baseUrl) return null;
    return {
      baseUrl,
      model: env.CHATBOT_AI_MODEL ?? null,
      apiKey: env.CHATBOT_AI_API_KEY ?? null,
    };
  }
  try {
    return JSON.parse(value);
  } catch {
    throw new ValidationError("CHATBOT_AI_CONFIG must be a JSON object");
  }
}
