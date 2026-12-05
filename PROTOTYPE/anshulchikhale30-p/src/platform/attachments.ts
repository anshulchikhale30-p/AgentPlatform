import { randomUUID } from "node:crypto";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors.ts";
import type { PlatformStore } from "./store.ts";
import type { Attachment, BotScope, InboundAttachment } from "./types.ts";

export type AttachmentPolicy = Readonly<{
  tenantEnabled: boolean;
  botEnabled: boolean;
  /** Retain original bytes unless the deployment or user requests otherwise. */
  retainByDefault: boolean;
  maxFileBytes?: number;
  retentionDays?: number;
}>;

const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;

export type AttachmentIngestResult = Readonly<{
  accepted: Attachment[];
  ignoredNotice: string | null;
}>;

/**
 * Attachment receipt. Both the tenant grant and the bot toggle must be enabled;
 * otherwise bytes are neither fetched nor stored. Files are processed
 * transiently unless retention is explicitly requested.
 */
export function attachmentService(store: PlatformStore, newId: () => string = randomUUID) {
  const requireAttachment = async (scope: BotScope, id: string) => {
    const attachment = await store.getAttachment(scope, id);
    if (!attachment) throw new NotFoundError("Attachment not found for this bot");
    return attachment;
  };

  return {
    async ingest(
      scope: BotScope,
      input: Readonly<{
        conversationId: string;
        messageId?: string | null;
        attachments: readonly InboundAttachment[];
        retentionRequested?: boolean;
      }>,
      policy: AttachmentPolicy,
    ): Promise<AttachmentIngestResult> {
      if (!policy.tenantEnabled || !policy.botEnabled) {
        return {
          accepted: [],
          ignoredNotice:
            input.attachments.length > 0
              ? "Attachments are disabled for this bot; the attachment was ignored."
              : null,
        };
      }
      const maxBytes = policy.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
      const retain = input.retentionRequested ?? policy.retainByDefault;
      const accepted: Attachment[] = [];
      for (const attachment of input.attachments) {
        if (attachment.data && attachment.data.byteLength > maxBytes) {
          throw new ValidationError(
            `Attachment "${attachment.filename}" exceeds the ${maxBytes} byte limit`,
          );
        }
        if (!attachment.data && !attachment.externalRef) {
          throw new ValidationError(`Attachment "${attachment.filename}" has no content reference`);
        }
        const expiresAt =
          policy.retentionDays !== undefined
            ? new Date(Date.now() + policy.retentionDays * 24 * 60 * 60 * 1000)
            : null;
        accepted.push(
          await store.createAttachment({
            scope,
            id: newId(),
            conversationId: input.conversationId,
            messageId: input.messageId ?? null,
            filename: attachment.filename,
            mimeType: attachment.mimeType,
            byteSize: attachment.data?.byteLength ?? 0,
            content: retain ? (attachment.data ?? null) : null,
            externalRef: attachment.externalRef ?? null,
            retained: retain,
            expiresAt,
          }),
        );
      }
      return { accepted, ignoredNotice: null };
    },

    async list(scope: BotScope, conversationId: string) {
      return store.listAttachments(scope, conversationId);
    },

    async retrieve(scope: BotScope, id: string) {
      const attachment = await requireAttachment(scope, id);
      if (attachment.retained && attachment.content) {
        return { kind: "content" as const, attachment, content: attachment.content };
      }
      if (attachment.externalRef) {
        return { kind: "reference" as const, attachment, reference: attachment.externalRef };
      }
      return {
        kind: "unavailable" as const,
        attachment,
        message: "The original file was processed transiently and is no longer available.",
      };
    },

    async remove(scope: BotScope, id: string) {
      await requireAttachment(scope, id);
      await store.deleteAttachment(scope, id);
    },

    async assertIngestAllowed(policy: AttachmentPolicy) {
      if (!policy.tenantEnabled)
        throw new ForbiddenError("The tenant is not permitted attachments");
      if (!policy.botEnabled) throw new ForbiddenError("Attachments are disabled for this bot");
    },
  };
}

export type AttachmentService = ReturnType<typeof attachmentService>;
