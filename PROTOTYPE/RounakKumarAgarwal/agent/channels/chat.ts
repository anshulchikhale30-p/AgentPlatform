// Every chat platform, connected through EVE's chatSdkChannel (the only allowed chat path).
// Each adapter verifies its platform's requests and sends replies; every incoming message
// goes to gateway.ts. Webhooks: /eve/v1/discord, /eve/v1/whatsapp; browser chat: /eve/v1/web.
import { randomUUID } from "node:crypto";
import { createDiscordAdapter } from "@chat-adapter/discord";
import { createPostgresState } from "@chat-adapter/state-pg";
import { WebAdapter } from "@chat-adapter/web";
import { createWhatsAppAdapter } from "@chat-adapter/whatsapp";
import { chatSdkChannel, messageContentOf } from "eve/channels/chat-sdk";
import { webChatUser } from "../lib/auth.js";
import { handleIncoming, type IncomingDeps } from "../lib/gateway.js";

// eve also loads this file at build time, when no secrets exist. Missing values become
// placeholders so the build passes; an adapter without real credentials has no connection
// in the database, so its events are ignored. Random placeholders can't be guessed.
const env = (name: string, fallback: string = randomUUID()): string => process.env[name] || fallback;

/**
 * The Web adapter writes into the browser's open request. EVE runs turns in its own worker,
 * outside that request, so the gateway streams the reply into the request itself (see
 * gateway.ts). EVE's own later posts to a web thread, such as a team answer, are skipped
 * here: they are already saved in the conversation and appear when the Chat view reloads.
 */
class DashboardWebAdapter extends WebAdapter {
  override async postMessage(...args: Parameters<WebAdapter["postMessage"]>) {
    return outsideRequest(args[0], () => super.postMessage(...args));
  }
  override async stream(...args: Parameters<WebAdapter["stream"]>) {
    return outsideRequest(args[0], () => super.stream(...args));
  }
}

async function outsideRequest<T>(threadId: string, post: () => Promise<T>): Promise<T> {
  try {
    return await post();
  } catch (err) {
    if (!(err instanceof Error) || !err.message.includes("outside of an active request")) throw err;
    const id = randomUUID();
    return { id, threadId, raw: { id, role: "assistant", parts: [] } } as T;
  }
}

const adapters = {
  discord: createDiscordAdapter({
    botToken: env("DISCORD_BOT_TOKEN"),
    applicationId: env("DISCORD_APPLICATION_ID", "unconfigured"),
    publicKey: env("DISCORD_PUBLIC_KEY", "0".repeat(64)),
  }),
  whatsapp: createWhatsAppAdapter({
    accessToken: env("WHATSAPP_ACCESS_TOKEN"),
    appSecret: env("WHATSAPP_APP_SECRET"),
    phoneNumberId: env("WHATSAPP_PHONE_NUMBER_ID", "unconfigured"),
    verifyToken: env("WHATSAPP_VERIFY_TOKEN"),
    userName: process.env.BOOTSTRAP_BOT_NAME ?? "Front Desk",
  }),
  // The dashboard's Chat view. Signed-in users only; the gateway checks their tenant.
  web: new DashboardWebAdapter({
    userName: process.env.BOOTSTRAP_BOT_NAME ?? "Front Desk",
    getUser: webChatUser,
    // Our own messages table is the canonical history, so Chat SDK needn't keep a copy.
    persistMessageHistory: false,
  }),
};

export const { bot, channel, send } = chatSdkChannel({
  userName: process.env.BOOTSTRAP_BOT_NAME ?? "Front Desk",
  adapters,
  // Chat SDK's own small state (locks, dedup) also lives in PostgreSQL. It connects lazily.
  state: createPostgresState({ url: process.env.DATABASE_URL || "postgres://build-placeholder/none" }),
  concurrency: "concurrent",
  turnPolicy: "queue",
  // One message per reply, never edited: WhatsApp cannot edit sent messages (its editMessage
  // throws a plain Error, which eve does not treat as "not supported" and the reply is lost).
  streaming: false,
});

/** Posts a message through an adapter's own delivery (used for handoffs to the team). */
export async function postVia(adapterName: string, channelId: string, markdown: string) {
  const adapter = bot.getAdapter(adapterName as keyof typeof adapters);
  if (!adapter) throw new Error(`No adapter named ${adapterName}`);
  return adapter.postMessage(channelId, { markdown });
}

const deps: IncomingDeps = {
  send: send as unknown as IncomingDeps["send"],
  contentOf: (message) => messageContentOf(message) as unknown as readonly unknown[],
};

// DMs, @mentions, subscribed threads, and all other messages (the gateway filters these).
bot.onDirectMessage(async (thread, message) => handleIncoming(deps, thread, message));
bot.onNewMention(async (thread, message) => handleIncoming(deps, thread, message));
bot.onSubscribedMessage(async (thread, message) => handleIncoming(deps, thread, message));
bot.onNewMessage(async (thread, message) => handleIncoming(deps, thread, message));

export default channel;
