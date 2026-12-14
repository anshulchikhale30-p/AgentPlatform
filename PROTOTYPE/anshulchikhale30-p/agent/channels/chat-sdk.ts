import { createDiscordAdapter } from "@chat-adapter/discord";
import { createPostgresState } from "@chat-adapter/state-pg";
import { createWebAdapter } from "@chat-adapter/web";
import { chatSdkChannel } from "eve/channels/chat-sdk";
import type { Adapter, Message, Thread } from "chat";
import { configuredAuth } from "../../src/auth/auth.ts";
import { authorization, requirePrincipal } from "../../src/auth/authorization.ts";
import { configuredDatabase } from "../../src/db/client.ts";
import { eveHandlerContext, type EveAuth, type EveSend } from "../../src/eve/context.ts";
import {
  encodeWebPrincipal,
  resolveProviderScope,
  scopeFromAuthAttributes,
} from "../../src/eve/identity.ts";
import { adaptEVESend } from "../../src/eve/runtime.ts";
import { platformServices } from "../../src/eve/services.ts";
import type { BotScope, Connection, InboundAttachment } from "../../src/platform/types.ts";
import { lazyWhatsAppCredentialResolver } from "../../src/whatsapp/credentials.ts";
import { createWhatsAppDirectory } from "../../src/whatsapp/directory.ts";
import { TenantWhatsAppAdapter } from "../../src/whatsapp/tenant-adapter.ts";
import { whatsappPhoneNumberIdFromThreadId } from "../../src/whatsapp/threads.ts";

const WORKFLOW_POSTGRES_URL = process.env.WORKFLOW_POSTGRES_URL ?? process.env.DATABASE_URL ?? "";
if (!WORKFLOW_POSTGRES_URL) throw new Error("WORKFLOW_POSTGRES_URL is required");

const USER_NAME = process.env.AGENT_USER_NAME ?? "agent-platform";

/**
 * Authenticated Web adapter. This is the security boundary for browser chat:
 * require a verified Better Auth session (email-verified) plus tenant
 * membership for the selected tenant/bot, then hand back a stable encoded
 * verified principal `userId|tenantId|botId`. Returning null rejects with 401.
 */
async function getWebUser(request: Request): Promise<{ id: string; name?: string } | null> {
  try {
    const principal = await requirePrincipal(configuredAuth(), request.headers);
    const url = new URL(request.url);
    const tenantId = url.searchParams.get("tenantId") ?? request.headers.get("x-tenant-id");
    const botId = url.searchParams.get("botId") ?? request.headers.get("x-bot-id");
    if (!tenantId || !botId) return null;
    await authorization(configuredDatabase(), principal).requireBot({ tenantId, botId });
    return { id: encodeWebPrincipal({ userId: principal.userId, tenantId, botId }) };
  } catch {
    return null;
  }
}

/**
 * Discord credentials are resolved per call, not at module load. EVE bakes the
 * adapter webhook routes into the server bundle during `eve build`, which runs
 * before deployment secrets exist. Registering the adapter unconditionally
 * keeps `/eve/v1/discord` in the image; the resolver fails closed only when a
 * Discord request actually needs the bot token.
 */
function discordBotToken(): string {
  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token) throw new Error("DISCORD_BOT_TOKEN is not configured for this deployment.");
  return token;
}

function discordApplicationId(): string {
  return process.env.DISCORD_APPLICATION_ID ?? "0";
}

// Placeholder hex key so the adapter module can load without secrets. Forwarded
// Gateway events authenticate with the bot token, not the interaction key.
const discordFallbackPublicKey = "0".repeat(64);

/**
 * WhatsApp credentials are tenant-supplied and live encrypted per connection.
 * Registration is unconditional for the same reason as Discord: `eve build`
 * bakes `/eve/v1/whatsapp` before deployment secrets exist. The directory
 * resolves the owning connection by phone number ID at request time and fails
 * closed when no active connection matches.
 */
const whatsappDirectory = createWhatsAppDirectory({
  store: () => platformServices().store,
  resolveCredentials: lazyWhatsAppCredentialResolver(
    () => configuredDatabase(),
    () => process.env.AGENT_VAULT_KEY,
  ),
});

const adapters: Record<string, Adapter> = {
  web: createWebAdapter({ userName: USER_NAME, getUser: getWebUser }),
  discord: createDiscordAdapter({
    botToken: discordBotToken,
    applicationId: discordApplicationId,
    publicKey: process.env.DISCORD_PUBLIC_KEY ?? discordFallbackPublicKey,
  }),
  whatsapp: new TenantWhatsAppAdapter({
    directory: whatsappDirectory,
    userName: USER_NAME,
    apiUrl: process.env.WHATSAPP_API_URL,
    apiVersion: process.env.WHATSAPP_API_VERSION,
  }),
};

const {
  bot,
  channel,
  send: channelSend,
} = chatSdkChannel({
  userName: USER_NAME,
  adapters,
  state: createPostgresState({ url: WORKFLOW_POSTGRES_URL, keyPrefix: "agent-platform" }),
  streaming: true,
  turnPolicy: "queue",
});

/**
 * Provider identity used to map an inbound turn to a tenant connection.
 *
 * Discord still uses the deployment's application ID. WhatsApp derives the
 * phone number ID from the authenticated Chat SDK thread, never from a
 * process-wide environment variable: one deployment serves many tenants, each
 * with its own business phone number.
 */
function providerExternalIdentity(adapter: string, thread: Thread): string | null {
  if (adapter === "discord") return process.env.DISCORD_APPLICATION_ID ?? null;
  if (adapter === "whatsapp") return whatsappPhoneNumberIdFromThreadId(thread.id);
  return null;
}

function mapAttachments(message: Message): readonly InboundAttachment[] {
  return (message.attachments ?? []).map((a) => ({
    filename: a.name ?? "attachment",
    mimeType: a.mimeType ?? "application/octet-stream",
    data: a.data instanceof Uint8Array ? a.data : undefined,
  }));
}

async function findActiveConnection(scope: BotScope, adapter: string): Promise<Connection | null> {
  const connections = await platformServices().store.listConnections(scope);
  return connections.find((c) => c.adapter === adapter && c.status === "active") ?? null;
}

type ResolvedTurn =
  | { kind: "ignored"; reason: string }
  | {
      kind: "ready";
      scope: BotScope;
      connection: Connection;
      adapter: string;
      externalIdentity: string;
      isWeb: boolean;
      auth: EveAuth;
    };

async function resolveTurn(thread: Thread, message: Message): Promise<ResolvedTurn> {
  const adapter = thread.adapter.name;

  if (adapter === "web") {
    const verified = scopeFromAuthAttributes(message.author.userId, undefined);
    if (!verified) return { kind: "ignored", reason: "unverified-web-principal" };
    const scope: BotScope = { tenantId: verified.tenantId, botId: verified.botId };
    const connection = await findActiveConnection(scope, "web");
    if (!connection) return { kind: "ignored", reason: "no-active-web-connection" };
    return {
      kind: "ready",
      scope,
      connection,
      adapter,
      externalIdentity: connection.externalIdentity,
      isWeb: true,
      auth: {
        authenticator: "app",
        principalType: "user",
        principalId: message.author.userId,
        attributes: { tenantId: verified.tenantId, botId: verified.botId, userId: verified.userId },
      },
    };
  }

  const externalIdentity = providerExternalIdentity(adapter, thread);
  if (!externalIdentity) return { kind: "ignored", reason: "provider-identity-not-configured" };
  const resolution = await resolveProviderScope(
    platformServices().store,
    adapter,
    externalIdentity,
  );
  if (resolution.kind !== "resolved")
    return { kind: "ignored", reason: "unknown-provider-identity" };
  return {
    kind: "ready",
    scope: resolution.scope,
    connection: resolution.connection,
    adapter,
    externalIdentity,
    isWeb: false,
    auth: {
      authenticator: adapter,
      principalType: "user",
      principalId: message.author.userId,
      attributes: { tenantId: resolution.scope.tenantId, botId: resolution.scope.botId },
    },
  };
}

async function handleInboundMessage(thread: Thread, message: Message): Promise<void> {
  const adapter = thread.adapter.name;
  const resolved = await resolveTurn(thread, message);
  if (resolved.kind === "ignored") return;

  const services = platformServices();
  const { scope, connection } = resolved;
  const externalThread = thread.id;
  const destinationKey = externalThread;
  const send: EveSend = adaptEVESend(channelSend as never);

  // The originating adapter/thread context is installed so the shared runtime
  // can call the channel's `send`; concurrency stays isolated per turn.
  await eveHandlerContext.run(
    {
      scope: { ...scope, principalId: message.author.userId, adapter },
      thread,
      auth: resolved.auth,
      send,
    },
    async () => {
      if (resolved.isWeb) {
        // Authorized resource op, not chat ingress: ensure canonical conversation.
        await services.gateway.ensureWebConversation(scope, {
          connectionId: connection.id,
          clientConversationId: destinationKey,
        });
      }

      await services.gateway.handleInbound(scope, {
        connectionId: connection.id,
        adapter: adapter === "whatsapp" ? "whatsapp" : adapter === "discord" ? "discord" : "web",
        externalIdentity: resolved.externalIdentity,
        externalThread,
        externalMessageId: message.id,
        externalSenderId: message.author.userId,
        destinationExternalKey: destinationKey,
        text: message.text ?? "",
        attachments: mapAttachments(message),
        eventTime: new Date(),
        mentionsBot: Boolean(message.isMention) || Boolean(thread.isDM),
        isDirectMessage: Boolean(thread.isDM) || resolved.isWeb,
      });
    },
  );
}

bot.onDirectMessage(async (thread, message) => {
  await handleInboundMessage(thread, message);
});

bot.onNewMention(async (thread, message) => {
  try {
    await thread.subscribe();
  } catch {
    // subscription is best-effort; gateway applies its own mention policy
  }
  await handleInboundMessage(thread, message);
});

bot.onSubscribedMessage(async (thread, message) => {
  await handleInboundMessage(thread, message);
});

export default channel;
