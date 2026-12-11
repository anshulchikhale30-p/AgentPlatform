#!/usr/bin/env node
import process from "node:process";
import { configuredDatabase } from "../src/db/client.ts";
import { readDiscordCredentials } from "../src/discord/credentials.ts";
import { createDiscordOutboundTransport } from "../src/discord/outbound.ts";
import { platformServices } from "../src/eve/services.ts";

const INTERVAL_MS = positiveInt(process.env.DISCORD_OUTBOX_INTERVAL_MS, 2_000);

function positiveInt(raw, fallback) {
  const value = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const db = configuredDatabase();
const services = platformServices();
const transport = createDiscordOutboundTransport({
  resolveCredentials: readDiscordCredentials(db, process.env.AGENT_VAULT_KEY),
});

let running = false;

async function drain() {
  if (running) return;
  running = true;
  try {
    const results = await services.outbox.processDue(transport, new Date(), {
      adapters: ["discord"],
    });
    if (results.length > 0) {
      console.log(
        JSON.stringify({
          at: new Date().toISOString(),
          source: "discord-outbox",
          processed: results.length,
          items: results.map((item) => ({
            id: item.id,
            status: item.status,
            attempts: item.attempts,
            error: item.lastError,
          })),
        }),
      );
    }
  } catch (cause) {
    console.error(
      JSON.stringify({
        at: new Date().toISOString(),
        source: "discord-outbox",
        error: cause instanceof Error ? cause.message : String(cause),
      }),
    );
  } finally {
    running = false;
  }
}

const timer = setInterval(drain, INTERVAL_MS);
const stop = () => {
  clearInterval(timer);
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

await drain();
