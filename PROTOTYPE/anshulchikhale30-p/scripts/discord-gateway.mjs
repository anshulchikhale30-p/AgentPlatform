#!/usr/bin/env node
import { readFileSync } from "node:fs";
import process from "node:process";
import { createDiscordAdapter } from "@chat-adapter/discord";
import { runDiscordGatewaySupervisor } from "../src/discord/gateway.ts";

const WINDOW_MS = positiveInt(process.env.DISCORD_GATEWAY_WINDOW_MS, 180_000);
const BASE_BACKOFF_MS = positiveInt(process.env.DISCORD_GATEWAY_BASE_BACKOFF_MS, 1_000);
const MAX_BACKOFF_MS = positiveInt(process.env.DISCORD_GATEWAY_MAX_BACKOFF_MS, 60_000);
const MAX_FAILURES = nonNegativeInt(process.env.DISCORD_GATEWAY_MAX_FAILURES, 0);

const eveBase = process.env.EVE_WEB_URL?.replace(/\/+$/u, "");
const forwardUrl = process.env.DISCORD_FORWARD_URL ?? (eveBase ? `${eveBase}/eve/v1/discord` : "");
if (!forwardUrl) {
  throw new Error("DISCORD_FORWARD_URL or EVE_WEB_URL is required");
}

function positiveInt(raw, fallback) {
  const value = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function nonNegativeInt(raw, fallback) {
  const value = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function parseList(raw) {
  return (raw ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

function readToken() {
  const file = process.env.DISCORD_BOT_TOKEN_FILE;
  if (file) {
    try {
      return readFileSync(file, "utf8").trim() || null;
    } catch {
      return null;
    }
  }
  return process.env.DISCORD_BOT_TOKEN?.trim() || null;
}

function adapterConfig(token) {
  const config = {
    botToken: token,
    applicationId: process.env.DISCORD_APPLICATION_ID,
    apiUrl: process.env.DISCORD_API_URL,
    mentionRoleIds: parseList(process.env.DISCORD_MENTION_ROLE_IDS),
    respondToChannelIds: parseList(process.env.DISCORD_RESPOND_TO_CHANNEL_IDS),
    respondToGlobalMentions: process.env.DISCORD_RESPOND_TO_GLOBAL_MENTIONS === "true",
  };
  const publicKey = process.env.DISCORD_PUBLIC_KEY?.trim();
  if (publicKey) config.publicKey = publicKey;
  // Gateway forwarding never verifies inbound signatures; it only needs the
  // adapter to authenticate to Discord and resolve the application identity.
  else config.webhookVerifier = () => false;
  return config;
}

const controller = new AbortController();
const stop = () => controller.abort();
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

await runDiscordGatewaySupervisor(
  {
    resolveToken: async () => readToken(),
    baseBackoffMs: BASE_BACKOFF_MS,
    maxBackoffMs: MAX_BACKOFF_MS,
    maxConsecutiveFailures: MAX_FAILURES,
    onEvent(event) {
      console.log(
        JSON.stringify({ at: new Date().toISOString(), source: "discord-gateway", ...event }),
      );
    },
    async runListener(token, signal) {
      // `startGatewayListener` is the public entry point, but it needs a
      // serverless Chat instance and a `waitUntil` context. A long-lived worker
      // has neither, so run one bounded window directly and supervise it here.
      const adapter = createDiscordAdapter(adapterConfig(token));
      await adapter.runGatewayListener(WINDOW_MS, signal, forwardUrl);
    },
  },
  controller.signal,
);
