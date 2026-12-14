/**
 * WhatsApp Chat SDK thread identifiers.
 *
 * The official adapter encodes every conversation as
 * `whatsapp:{phoneNumberId}:{userWaId}`. The phone number ID is the routing key
 * for a tenant connection: it is the value Meta puts in the webhook metadata
 * and the value the Graph API expects in the outbound path. Parsing it here
 * keeps identity resolution independent of any process-wide environment
 * variable, so multiple tenants can share one deployment.
 */

export type WhatsAppThread = Readonly<{
  phoneNumberId: string;
  userWaId: string;
}>;

export function encodeWhatsAppThreadId(thread: WhatsAppThread): string {
  if (!thread.phoneNumberId || !thread.userWaId) {
    throw new Error("A WhatsApp thread requires both a phone number ID and a user ID");
  }
  if (thread.phoneNumberId.includes(":") || thread.userWaId.includes(":")) {
    throw new Error("WhatsApp thread identifiers cannot contain a colon");
  }
  return `whatsapp:${thread.phoneNumberId}:${thread.userWaId}`;
}

export function decodeWhatsAppThreadId(threadId: string): WhatsAppThread {
  if (typeof threadId !== "string" || !threadId.startsWith("whatsapp:")) {
    throw new Error(`Invalid WhatsApp thread ID: ${threadId}`);
  }
  const parts = threadId.slice("whatsapp:".length).split(":");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`Invalid WhatsApp thread ID format: ${threadId}`);
  }
  return { phoneNumberId: parts[0], userWaId: parts[1] };
}

export function whatsappPhoneNumberIdFromThreadId(threadId: string): string | null {
  try {
    return decodeWhatsAppThreadId(threadId).phoneNumberId;
  } catch {
    return null;
  }
}
