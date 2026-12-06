import { randomUUID } from "node:crypto";
import type { Database } from "../db/client.ts";
import { vaultCipher } from "../secrets/crypto.ts";
import { adapterRegistry } from "./adapters.ts";
import { aiService, sharedAiConfigFromEnv, type Cipher } from "./ai.ts";
import { attachmentService } from "./attachments.ts";
import { connectionService } from "./connections.ts";
import { eventService } from "./events.ts";
import { unifiedGateway, type AgentRuntime } from "./gateway.ts";
import { historyService } from "./history.ts";
import { interactionService } from "./interactions.ts";
import { knowledgeService } from "./knowledge.ts";
import { outboxService } from "./outbox.ts";
import { postgresStore } from "./postgres.ts";
import { schedulerService, type SchedulerConfig } from "./scheduler.ts";
import { speechProviderFromEnv } from "./speech.ts";
import { createEVEAgentRuntime } from "../eve/runtime.ts";
import { systemClock, type BotScope, type Clock } from "./types.ts";
import { voiceService, unconfiguredSpeechProvider, type SpeechProvider } from "./voice.ts";

export type PlatformOverrides = Readonly<{
  cipher?: Cipher;
  clock?: Clock;
  runtime?: AgentRuntime;
  speech?: SpeechProvider;
  sharedAiConfig?: unknown;
  scheduler?: Partial<SchedulerConfig>;
  newId?: () => string;
}>;

function integerFromEnv(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`Expected a non-negative integer but received "${value}"`);
  }
  return parsed;
}

export function schedulerConfigFromEnv(env: NodeJS.ProcessEnv = process.env): SchedulerConfig {
  return {
    defaultMaxActiveSchedules: integerFromEnv(env.CHATBOT_MAX_ACTIVE_SCHEDULES, 10),
    deploymentMaxActiveSchedules: integerFromEnv(env.CHATBOT_MAX_TOTAL_ACTIVE_SCHEDULES, 1000),
    defaultMinIntervalSeconds: integerFromEnv(env.CHATBOT_MIN_SCHEDULE_INTERVAL_SECONDS, 60),
  };
}

function cipherFromEnv(env: NodeJS.ProcessEnv): Cipher {
  const key = env.AGENT_VAULT_KEY;
  if (!key) {
    return {
      seal() {
        throw new Error("AGENT_VAULT_KEY is required to store credentials");
      },
      open() {
        throw new Error("AGENT_VAULT_KEY is required to read credentials");
      },
    };
  }
  return vaultCipher(key);
}

/**
 * The single composition root for platform services. Both the dashboard API and
 * the EVE Chat SDK handlers resolve the same instances so policy is identical on
 * every path.
 */
export function createPlatformServices(db: Database, overrides: PlatformOverrides = {}) {
  const newId = overrides.newId ?? randomUUID;
  const clock = overrides.clock ?? systemClock;
  const store = postgresStore(db);
  const registry = adapterRegistry();
  const cipher = overrides.cipher ?? cipherFromEnv(process.env);
  const ai = aiService(
    store,
    cipher,
    overrides.sharedAiConfig ?? sharedAiConfigFromEnv(process.env.CHATBOT_AI_CONFIG),
  );
  const connections = connectionService(store, registry, newId);
  const events = eventService(store);
  const outbox = outboxService(store, undefined, newId);
  const attachments = attachmentService(store, newId);
  const voice = voiceService(overrides.speech ?? speechProviderFromEnv(process.env));
  const scheduler = schedulerService(
    store,
    { ...schedulerConfigFromEnv(), ...overrides.scheduler },
    newId,
  );
  const interactions = interactionService(
    store,
    (scope) => connections.handoffRoutes(scope),
    newId,
  );
  const history = historyService(store);
  const knowledge = knowledgeService(store, newId);
  const runtime: AgentRuntime = overrides.runtime ?? createEVEAgentRuntime({ ai });
  const gateway = unifiedGateway({
    store,
    registry,
    voice,
    attachments,
    ai,
    events,
    outbox,
    runtime,
    newId,
    clock,
  });

  return {
    store,
    registry,
    cipher,
    ai,
    connections,
    events,
    outbox,
    attachments,
    voice,
    scheduler,
    interactions,
    history,
    knowledge,
    gateway,
    runtime,
    clock,
    newId,
  };
}

export type PlatformServices = ReturnType<typeof createPlatformServices>;

export function createDefaultSpeech(): SpeechProvider {
  return unconfiguredSpeechProvider();
}

export type { BotScope };
