// Builds the per-turn system text, added after 00-platform.md (never replacing it):
// CHATBOT_CONTEXT, the bot's own instructions, name/timezone/time, and the role of
// this conversation (provider team vs. member).
import { defineDynamic } from "eve";
import { defineInstructions } from "eve/instructions";
import { chatbotContext } from "../lib/config.js";
import { botSettings } from "../lib/repo.js";
import { maybeScope } from "../lib/turn-auth.js";

const PROVIDER_ROLE = `This conversation is with the provider's team (a team group, or a team member's direct chat): the people here are the provider's staff, not members.
- When a team member answers a request that is waiting (each forwarded request ends with a reference like "Ref: #B139E8"; see \`list_open_requests\`), pass the answer on with \`answer_request\`. If only one request is open, that is the one; if it is unclear which they mean, ask. Then decide, from the bot's instructions and the team's own words, whether the answer should become shared context: if so, \`remember\` it as 'shared' without any personal or conversation-specific details; otherwise it stays only in the asker's conversation.
- When they give you information for the bot, decide from the bot's instructions and their words whether it is shared (useful in every conversation) or only for this conversation, and keep it with \`remember\`. Include concrete dates, times and timezone; resolve relative dates against the message time. Ask if a date is ambiguous.
- When they say something is outdated or cancelled, find it with \`search_context\` and retire it with \`forget\`.
- Do not forward their messages to the team; they are the team.`;

const MEMBER_ROLE = `This conversation is with a member of the provider's community or a customer.
- When the team's response to one of their pending requests arrives, pass the answer on clearly and mark the request resolved. It stays part of this conversation.
- What people say in this conversation stays in this conversation; it never becomes shared context.`;

export default defineDynamic(async (ctx) => {
  const scope = maybeScope(ctx.session.auth.current);
  // Cached per turn so the database is read once even if eve asks again.
  const settings = scope
    ? await ctx.memo(["bot-settings", scope.botId, ctx.turn?.id ?? null], async () => {
        const s = await botSettings(scope);
        return s ? { name: s.name, systemInstructions: s.systemInstructions, timezone: s.timezone } : null;
      })
    : null;

  const parts: string[] = [];
  const deployment = chatbotContext().trim();
  if (deployment) parts.push(deployment);
  if (settings?.systemInstructions?.trim()) parts.push(`Bot instructions (from the provider):\n${settings.systemInstructions.trim()}`);
  if (settings) parts.push(`Bot name: ${settings.name}. Provider timezone: ${settings.timezone}. Current time: ${ctx.now.toISOString()}.`);
  if (scope) parts.push(scope.kind === "provider_group" ? PROVIDER_ROLE : MEMBER_ROLE);

  return parts.length ? defineInstructions({ content: parts.join("\n\n"), role: "system" }) : null;
});
