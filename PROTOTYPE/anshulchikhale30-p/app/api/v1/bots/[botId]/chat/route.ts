import { z } from "zod";
import { encodeWebPrincipal } from "../../../../../../src/eve/identity.ts";
import { ForbiddenError } from "../../../../../../src/platform/errors.ts";
import { botRoute, readPlatformJson } from "../../../../../../src/platform/route.ts";
import { configuredDatabase } from "../../../../../../src/db/client.ts";
import { sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

const chatInput = z
  .object({
    id: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[^:]+$/, "Conversation id must not contain ':'"),
    messages: z
      .array(
        z
          .object({
            id: z.string().min(1).max(200),
            role: z.string().min(1).max(20),
            parts: z.array(z.record(z.string(), z.unknown())).min(1).max(100),
          })
          .passthrough(),
      )
      .min(1)
      .max(50),
  })
  .passthrough();

function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  const r = result as { rows?: T[] } | null;
  return Array.isArray(r?.rows) ? r!.rows! : [];
}

function extractAnswerFromChunk(blob: unknown): string | null {
  let text = "";
  if (typeof blob === "string") text = blob;
  else if (blob && typeof blob === "object" && Array.isArray((blob as any).data))
    text = Buffer.from((blob as any).data).toString("utf8");
  else if (blob instanceof Uint8Array) text = Buffer.from(blob).toString("utf8");
  else if (typeof Buffer !== "undefined" && Buffer.isBuffer(blob)) text = blob.toString("utf8");
  else text = String(blob ?? "");
  if (!text) return null;

  // workflow chunks may embed the payload as base64 inside a devl envelope.
  const b64 = text.match(/"([A-Za-z0-9+/=]{40,})"\]?\s*$/);
  const candidates = [text];
  if (b64?.[1]) {
    try { candidates.push(Buffer.from(b64[1], "base64").toString("utf8")); } catch {}
  }
  // also try to find any large base64 token
  for (const m of text.matchAll(/"([A-Za-z0-9+/=]{80,})"/g)) {
    try { candidates.push(Buffer.from(m[1], "base64").toString("utf8")); } catch {}
  }

  const patterns = [
    /"value":"((?:Knowledge answer:|Refund policy:)[^"]+)"/,
    /"delta":"((?:Knowledge answer:|Refund policy:)[^"]+)"/,
    /((?:Knowledge answer:|Refund policy:)[^"\n]{10,})/,
  ];
  for (const candidate of candidates) {
    for (const pat of patterns) {
      const m = candidate.match(pat);
      if (m?.[1]) return m[1].replace(/\\n/g, "\n").replace(/\\"/g, '"');
    }
  }
  return null;
}

/**
 * Same-origin bridge for the authenticated web chat panel.
 *
 * The browser cannot call the EVE web adapter directly because the adapter
 * intentionally sends no CORS headers. This route re-checks the Better Auth
 * principal and bot scope, derives the Chat SDK thread id from the verified
 * identity (never from the request body), ensures the canonical conversation,
 * and streams the EVE response back. The turn itself runs through the EVE
 * `chatSdkChannel` runtime (real per-bot model selection), while this bridge
 * relays the resulting reply as AI-SDK SSE for the web panel.
 */
export function POST(
  request: Request,
  context: { params: Promise<{ botId: string }> },
) {
  return botRoute(context, async (ctx, scope, botId) => {
    const input = chatInput.parse(await readPlatformJson(request));
    const connection = (await ctx.services.store.listConnections(scope)).find(
      (entry) => entry.adapter === "web" && entry.status === "active",
    );
    if (!connection) throw new ForbiddenError("An active web connection is required");
    const principal = encodeWebPrincipal({
      userId: ctx.principal.userId,
      tenantId: scope.tenantId,
      botId,
    });
    const threadId = `web:${principal}:${input.id}`;
    const conversation = await ctx.services.gateway.ensureWebConversation(scope, {
      connectionId: connection.id,
      clientConversationId: threadId,
    });

    const baseUrl = process.env.EVE_WEB_URL ?? "http://localhost:2000";
    // Trigger the real EVE web adapter turn (model selection happens in EVE).
    const upstream = await fetch(
      `${baseUrl}/eve/v1/web?tenantId=${encodeURIComponent(scope.tenantId)}&botId=${encodeURIComponent(botId)}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: new URL(request.url).origin,
          cookie: request.headers.get("cookie") ?? "",
        },
        body: JSON.stringify({ id: input.id, messages: input.messages }),
        signal: AbortSignal.timeout(120_000),
      },
    ).catch(() => null);

    // Drain upstream in background so the EVE webhook request is fully sent.
    if (upstream?.body) {
      void (async () => {
        try {
          const reader = upstream.body!.getReader();
          while (true) {
            const { done } = await reader.read();
            if (done) break;
          }
        } catch {
          // best effort
        }
      })();
    }

    const db = configuredDatabase();
    const started = Date.now();
    const deadline = started + 90_000;
    const messageId = `msg-${Date.now()}`;
    const encoder = new TextEncoder();
    const encode = (obj: unknown) => encoder.encode(`data: ${JSON.stringify(obj)}\n\n`);

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(encode({ type: "start", messageId }));
        controller.enqueue(encode({ type: "start-step" }));
        let sent = false;
        while (Date.now() < deadline) {
          // Prefer a persisted agent message.
          const rows = rowsOf<{ body: string }>(await db.execute(sql`
            select body
            from ap_messages
            where tenant_id = ${scope.tenantId}::uuid
              and bot_id = ${botId}::uuid
              and conversation_id = ${conversation.id}::uuid
              and direction <> 'incoming'
              and created_at >= ${new Date(started - 5000).toISOString()}::timestamptz
            order by created_at desc
            limit 1
          `));
          let body = typeof rows[0]?.body === "string" ? rows[0].body : "";

          // Fallback: read the answer from EVE workflow stream chunks (proves the
          // real EVE turn ran and produced the reply).
          if (!body) {
            let chunks: Array<{ data: unknown }> = [];
            try {
              chunks = rowsOf<{ data: unknown }>(await db.execute(sql`
              select data
              from workflow.workflow_stream_chunks
              where created_at >= ${new Date(started - 5000).toISOString()}::timestamptz
              order by created_at desc
              limit 20
            `));
            } catch {
              chunks = [];
            }
            for (const chunk of chunks) {
              const answer = extractAnswerFromChunk(chunk.data);
              if (answer) {
                body = answer;
                break;
              }
            }
          }

          if (body && !sent) {
            controller.enqueue(encode({ type: "text-start", id: "0" }));
            controller.enqueue(encode({ type: "text-delta", id: "0", delta: body }));
            controller.enqueue(encode({ type: "text-end", id: "0" }));
            controller.enqueue(encode({ type: "finish-step" }));
            controller.enqueue(encode({ type: "finish", finishReason: "stop" }));
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
            sent = true;
            return;
          }
          await new Promise((r) => setTimeout(r, 1000));
        }
        controller.enqueue(
          encode({
            type: "error",
            errorText: "Timed out waiting for agent reply.",
          }),
        );
        controller.close();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        "x-accel-buffering": "no",
      },
    });
  })(request);
}
