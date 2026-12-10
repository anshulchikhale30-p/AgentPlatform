// The gateway: runs for every incoming chat message, before the AI sees it. It uses only
// what the Chat SDK gives every adapter (adapter name, DM flag, channel, mention), so it
// works the same on Discord, WhatsApp and the web (web chat also names its bot, below). It never talks to a platform directly.
//   1. works out the tenant/bot from the connection behind the adapter
//   2. saves the person, conversation and message (duplicates stop here)
//   3. applies the bot's mention setting
//   4. passes the turn to EVE with a trusted scope
// Team answers are routed back by the answer_request tool, not here.
import { generateText } from "ai";
import type { Message, Thread } from "chat";
import { platformAdminEmails } from "./config.js";
import { configuredModel } from "./model.js";
import {
  botSettings,
  isProviderDestination,
  recordMessage,
  scopeForAdapter,
  upsertConversation,
  upsertParticipant,
  webChatScope,
  type BotScope,
  type TurnScope,
} from "./repo.js";
import { turnAuth } from "./turn-auth.js";

// The shape of EVE's channel `send`, typed here to avoid a circular import.
export type SendFn = (
  message: string | readonly unknown[],
  options: {
    thread: Thread | string;
    adapterName?: string;
    auth?: ReturnType<typeof turnAuth> | null;
    context?: readonly string[];
    idempotencyKey?: string;
    turnPolicy?: "steer" | "queue";
  },
) => Promise<unknown>;

export type ContentOf = (message: Message) => readonly unknown[] | string;

export interface IncomingDeps {
  send: SendFn;
  contentOf: ContentOf;
}

export async function handleIncoming(deps: IncomingDeps, thread: Thread, message: Message): Promise<void> {
  if (message.author.isBot || message.author.isMe) return;

  // 1. Tenant/bot from the connection behind this adapter. Web chat names its bot in the
  //    conversation id and is checked against the signed-in user's tenant membership.
  const adapterName = thread.adapter.name;
  const base = adapterName === "web" ? await webScope(thread.id, message.author.userId) : await scopeForAdapter(adapterName);
  if (!base) {
    // Web chat users get told; on other platforms an unconnected adapter stays silent.
    if (adapterName === "web") await thread.post("You don't have access to this bot.");
    return;
  }
  const settings = await botSettings(base);
  if (!settings) return;

  // The team's destination can be a group channel or a one-to-one chat with a staff member.
  const kind: TurnScope["kind"] = (await isProviderDestination(base, thread.channelId))
    ? "provider_group"
    : thread.isDM
      ? "dm"
      : "group";

  // 2. Save person, conversation and message.
  const participant = await upsertParticipant(base, message.author.userId, message.author.fullName || message.author.userName);
  if (participant.blocked) return;
  const conversation = await upsertConversation(base, adapterName, thread.id, kind);
  const scope: TurnScope = { ...base, conversationId: conversation.id, participantId: participant.id, kind };

  const isNew = await recordMessage({
    scope,
    role: kind === "provider_group" ? "provider" : "user",
    participantId: participant.id,
    externalMessageId: message.id,
    text: message.text,
    sentAt: message.metadata?.dateSent ?? new Date(),
  });
  if (!isNew) return;

  // 3. Mention setting. DMs and messages that mention the bot (incl. replies to it) are addressed.
  const addressed = thread.isDM || message.isMention === true;
  if (!addressed) {
    if (settings.requireMention) return;
    if (!(await wantsReply(message.text, kind === "provider_group"))) return;
  }

  // 4. Hand the turn to EVE.
  const label = kind === "provider_group" ? "provider team" : kind === "dm" ? "direct message" : "group channel";
  const delivery = await deps.send(turnContent(deps, message, settings.attachments), {
    thread,
    auth: turnAuth(scope, message.author.userId),
    context: [`Message from ${participant.displayName ?? "a user"} (${label}).`],
    idempotencyKey: message.id,
    turnPolicy: "queue",
  });

  // 5. Web chat answers inside the browser's request, so stream this turn's text into it.
  if (adapterName === "web") await thread.post(replyText(delivery as TurnDelivery));
}

/** The part of EVE's delivery the web stream needs. */
interface TurnDelivery {
  stream(): AsyncIterable<{ type: string; data?: unknown }>;
}

/** Text the agent writes in this turn, as it is written. */
async function* replyText(delivery: TurnDelivery): AsyncIterable<string> {
  const textParts = new Set<string>();
  let lastPart: string | null = null;
  for await (const event of delivery.stream()) {
    if (event.type !== "content.delta") continue;
    const { partId, kind, delta } = event.data as { partId: string; kind?: string; delta: string };
    if (kind === "text") textParts.add(partId);
    if (!textParts.has(partId) || !delta) continue;
    if (lastPart && lastPart !== partId) yield "\n\n";
    lastPart = partId;
    yield delta;
  }
}

/** Web thread ids are "web:<signed-in user id>:<bot id>.<random>". */
async function webScope(threadId: string, authorId: string): Promise<BotScope | null> {
  const [, userId, conversation] = threadId.split(":");
  if (!userId || userId !== authorId || !conversation) return null;
  return webChatScope(conversation.split(".")[0], userId, (email) => platformAdminEmails().has(email));
}

/** With mentions off: ask the model whether an untagged group message is meant for the bot. */
async function wantsReply(text: string, providerGroup: boolean): Promise<boolean> {
  if (text.trim().length < 3) return false;
  const question = providerGroup
    ? "Is this message giving the bot information to remember, answering a question the bot passed on, correcting earlier information, or asking the bot something? Messages where team members talk to each other are NO."
    : "Is this message a question or request that an organization's assistant could help with? Chit-chat, thanks, reactions and people talking to each other are NO.";
  try {
    const { text: verdict } = await generateText({
      model: configuredModel(),
      prompt: `${question}\nAnswer with exactly YES or NO.\n\nMessage:\n${text.slice(0, 1500)}`,
    });
    return /^\s*yes/i.test(verdict);
  } catch (err) {
    console.error("relevance check failed", err);
    return false; // stay quiet in shared channels when unsure
  }
}

/** Attachments reach the model only if the tenant grant and the bot toggle are both on. */
function turnContent(deps: IncomingDeps, message: Message, attachments: boolean): string | readonly unknown[] {
  if (attachments) return deps.contentOf(message);
  const note = (message.attachments?.length ?? 0) > 0 ? "\n\n(The user attached files; attachments are disabled and were not processed.)" : "";
  return `${message.text}${note}`;
}
