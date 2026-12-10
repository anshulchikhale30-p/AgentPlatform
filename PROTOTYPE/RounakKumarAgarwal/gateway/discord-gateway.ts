// Separate process: keeps Discord's live connection (WebSocket) open and forwards every
// event to the EVE server's Discord route. Discord only sends normal messages this way.
// It never handles or sends chat messages itself.
import { createPostgresState } from "@chat-adapter/state-pg";
import { createDiscordAdapter } from "@chat-adapter/discord";
import { Chat } from "chat";

const webhookUrl = process.env.EVE_DISCORD_WEBHOOK_URL ?? "http://localhost:3000/eve/v1/discord";
// The listener reconnects every SESSION_MS.
const SESSION_MS = Number(process.env.GATEWAY_SESSION_MS ?? 30 * 60_000);

const discord = createDiscordAdapter({
  botToken: process.env.DISCORD_BOT_TOKEN,
  applicationId: process.env.DISCORD_APPLICATION_ID,
  publicKey: process.env.DISCORD_PUBLIC_KEY,
});

const chat = new Chat({
  userName: process.env.BOOTSTRAP_BOT_NAME ?? "Front Desk",
  adapters: { discord },
  state: createPostgresState({ keyPrefix: "gateway-listener" }),
});

let stopping = false;
const abort = new AbortController();
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    stopping = true;
    abort.abort();
  });
}

await chat.initialize();
console.log(`Discord Gateway listener forwarding to ${webhookUrl}`);

while (!stopping) {
  const running: Promise<unknown>[] = [];
  const res = await discord.startGatewayListener(
    { waitUntil: (task) => running.push(task) },
    SESSION_MS,
    abort.signal,
    webhookUrl,
  );
  if (!res.ok) {
    console.error("Gateway listener failed to start:", res.status, await res.text());
    await new Promise((r) => setTimeout(r, 10_000));
    continue;
  }
  await Promise.allSettled(running);
}

await chat.shutdown();
console.log("Discord Gateway listener stopped");
