// Shapes returned by the dashboard API (web/server/api.ts).
export type Role = "owner" | "admin" | "member";
export type Grants = { attachments?: boolean; voiceInput?: boolean; internet?: boolean; scheduleOverrides?: boolean };

export interface Bot {
  id: string;
  tenantId: string;
  name: string;
  slug: string;
  systemInstructions: string | null;
  timezone: string;
  requireMention: boolean;
  attachmentsEnabled: boolean;
  voiceInputEnabled: boolean;
  internetAccess: boolean;
}

export interface TenantView {
  id: string;
  name: string;
  slug: string;
  grants: Grants;
  role: Role;
  bots: Bot[];
}

export interface Member {
  id: string;
  email: string;
  role: Role;
}

export interface BotView {
  bot: Bot;
  tenant: { id: string; name: string; grants: Grants };
  role: Role;
  connections: { id: string; platform: string; externalIdentity: string; status: string }[];
  destinations: { id: string; externalId: string; role: string; label: string | null; platform: string }[];
  sharedContext: { id: string; content: string; validUntil: string | null; createdAt: string }[];
  requests: { id: string; summary: string; status: string; response: string | null; createdAt: string }[];
}

export interface ChatSummary {
  id: string;
  conversationKey: string;
  title: string | null;
  createdAt: string;
}

export interface TranscriptMessage {
  id: string;
  role: "user" | "agent";
  text: string;
  sentAt: string;
}

export const canEdit = (role: Role) => role === "owner" || role === "admin";
