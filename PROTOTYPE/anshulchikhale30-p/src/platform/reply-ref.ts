import { z } from "zod";

/** Opaque reply reference. Encodes a conversation-scoped message id without exposing raw storage IDs as user-controlled routing keys. */
const prefix = "rr1_";

export function encodeReplyRef(conversationId: string, messageId: string): string {
  const cid = z.string().uuid().parse(conversationId);
  const mid = z.string().uuid().parse(messageId);
  return prefix + Buffer.from(`${cid}:${mid}`, "utf8").toString("base64url");
}

export function decodeReplyRef(
  conversationId: string,
  ref: string,
): string {
  const cid = z.string().uuid().parse(conversationId);
  const raw = z.string().min(1).parse(ref);
  if (!raw.startsWith(prefix)) throw new Error("Invalid reply reference");
  const decoded = Buffer.from(raw.slice(prefix.length), "base64url").toString("utf8");
  const [refConversationId, messageId] = decoded.split(":");
  if (refConversationId !== cid) throw new Error("Reply reference is not valid for this conversation");
  return z.string().uuid().parse(messageId);
}
