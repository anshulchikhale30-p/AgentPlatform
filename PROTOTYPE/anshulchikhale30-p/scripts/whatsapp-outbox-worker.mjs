#!/usr/bin/env node
import process from "node:process";
import { configuredDatabase } from "../src/db/client.ts";
import { readWhatsAppCredentials } from "../src/whatsapp/credentials.ts";
import { createWhatsAppOutboundTransport } from "../src/whatsapp/outbound.ts";
import { platformServices } from "../src/eve/services.ts";

const INTERVAL_MS = positiveInt(process.env.WHATSAPP_OUTBOX_INTERVAL_MS, 1_000);

function positiveInt(raw, fallback) {
  const value = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const vaultKey = process.env.AGENT_VAULT_KEY;
if (!vaultKey) throw new Error("AGENT_VAULT_KEY is required to deliver WhatsApp replies");

const db = configuredDatabase();
const services = platformServices();
const transport = createWhatsAppOutboundTransport({
  resolveCredentials: readWhatsAppCredentials(db, vaultKey),
  apiUrl: process.env.WHATSAPP_API_URL,
  apiVersion: process.env.WHATSAPP_API_VERSION,
});

let running = false;

async function drain() {
  if (running) return;
  running = true;
  try {
    const results = await services.outbox.processDue(transport, new Date(), {
      adapters: ["whatsapp"],
    });
    if (results.length > 0) {
      console.log(
        JSON.stringify({
          at: new Date().toISOString(),
          source: "whatsapp-outbox",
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
        source: "whatsapp-outbox",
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
