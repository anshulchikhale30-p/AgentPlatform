/**
 * Capture #12 organizational SME assistant evidence with a real headless
 * Chromium plus the live product APIs.
 *
 * Creates a dedicated validation organization, authorizes one provider
 * destination for shared company context, keeps an ordinary staff thread
 * isolated, runs the trusted executor against real public HTTPS sources,
 * and records a durable deadline-coordination schedule. Screenshots, a
 * walkthrough GIF and issue-12-validation.json land in docs/mvp-evidence.
 *
 * Run from the project root while the local stack is up:
 *   node scripts/capture-issue12-evidence.mjs
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import postgres from "postgres";
import { chromium } from "playwright";

const ROOT = process.cwd();
const BASE = process.env.BASE_URL || "http://localhost:13000";
const EVE = process.env.EVE_WEB_URL || "http://localhost:2000";
const DB_URL = process.env.DB_URL || process.env.DATABASE_URL;
const FFMPEG = process.env.FFMPEG || "ffmpeg";
const SCREENS = path.join(ROOT, "docs", "mvp-evidence", "screens");
const CLIPS = path.join(ROOT, "docs", "mvp-evidence", "clips");

const ORG_NAME = `SME Demo Org (Validation) ${Date.now()}`;
const BOT_NAME = "SME Assistant (Validation)";
const TAG = "KB-SME-GRANT-2026";
const SECRET_NAME = "SME_DEMO_TOKEN";
const SECRET_VALUE = "sme-demo-local-token";
const PROVIDER_CLIENT = "sme-provider";
const PRIVATE_CLIENT = "sme-private";

if (!DB_URL) throw new Error("DB_URL or DATABASE_URL is required");
fs.mkdirSync(SCREENS, { recursive: true });
fs.mkdirSync(CLIPS, { recursive: true });

const checks = [];
const external = [];
const turns = [];
const screenshots = [];
const sql = postgres(DB_URL);

function check(name, ok, detail = "") {
  checks.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 900) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${String(detail).slice(0, 200)}` : ""}`);
  return Boolean(ok);
}

function cookiesFrom(response) {
  const setCookies =
    typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const found = setCookies.find((value) => value.startsWith("better-auth.session_token="));
  return found ? found.split(";")[0] : "";
}

async function raw(pathname, { method = "GET", body, cookie } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  if (method !== "GET") headers.origin = BASE;
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: response.status, text, json, headers: response.headers };
}

async function api(cookie, pathname, options = {}) {
  const result = await raw(pathname, { ...options, cookie });
  if (result.status >= 400) {
    throw new Error(`${options.method ?? "GET"} ${pathname} failed ${result.status}: ${result.text}`);
  }
  return result;
}

async function signUp(prefix) {
  const email = `${prefix}.${Date.now()}.${randomBytes(3).toString("hex")}@example.com`;
  const password = "Password123!";
  const created = await raw("/api/auth/sign-up/email", {
    method: "POST",
    body: { email, password, name: prefix },
  });
  if (created.status !== 200) throw new Error(`sign-up failed ${created.status} ${created.text}`);
  await sql`update ap_auth_user set email_verified = true where email = ${email}`;
  const signedIn = await raw("/api/auth/sign-in/email", { method: "POST", body: { email, password } });
  if (signedIn.status !== 200) throw new Error(`sign-in failed ${signedIn.status} ${signedIn.text}`);
  const cookie = cookiesFrom(signedIn);
  if (!cookie) throw new Error("no session cookie");
  const [user] = await sql`select id from ap_auth_user where email = ${email}`;
  return { email, cookie, userId: user.id };
}

function threadId(userId, tenantId, botId, clientConversationId) {
  const principal = `ap_${Buffer.from(`${userId}|${tenantId}|${botId}`, "utf8").toString("base64url")}`;
  return `web:${principal}:${clientConversationId}`;
}

async function webChat({ cookie, tenantId, botId, clientConversationId, text }) {
  const response = await fetch(
    `${BASE}/api/v1/bots/${botId}/chat?tenantId=${tenantId}`,
    {
      method: "POST",
      headers: { "content-type": "application/json", cookie, origin: BASE },
      body: JSON.stringify({
        id: clientConversationId,
        messages: [
          {
            id: `issue12-${Date.now()}-${randomBytes(2).toString("hex")}`,
            role: "user",
            parts: [{ type: "text", text }],
          },
        ],
      }),
    },
  );
  const stream = await response.text();
  let reply = "";
  for (const line of stream.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    try {
      const event = JSON.parse(data);
      if (event.type === "text-delta" && typeof event.delta === "string") reply += event.delta;
      if (event.type === "error") reply += `[error] ${event.errorText ?? ""}`;
    } catch {}
  }
  return { status: response.status, reply };
}

async function latestAgentReply({ cookie, botId, tenantId, conversationId, excludeIds = [] }) {
  const excluded = new Set(excludeIds.filter(Boolean));
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const history = await api(
      cookie,
      `/api/v1/bots/${botId}/conversations/${conversationId}/messages?tenantId=${tenantId}`,
    );
    const messages = history.json?.messages ?? [];
    const match = [...messages].reverse().find(
      (message) => message.direction !== "incoming" && !excluded.has(message.messageId),
    );
    if (match?.body) return match.body;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return "";
}

function visibleText(html) {
  return String(html)
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function snippetFor(label, body) {
  if (label === "EnterpriseSG grant sitemap") {
    const locs = [...body.matchAll(/<loc>([^<]*(?:grant|fund|scheme)[^<]*)<\/loc>/gi)]
      .map((match) => match[1])
      .slice(0, 6);
    return locs.join("\n");
  }
  const text = visibleText(body);
  const needle =
    label === "EnterpriseSG grant detail"
      ? "Enterprise Development Grant"
      : label === "GeBIZ tender portal"
        ? "Tender"
        : "X-Api-Key";
  const at = text.toLowerCase().indexOf(needle.toLowerCase());
  if (at < 0) return text.slice(0, 400);
  return text.slice(Math.max(0, at - 120), at + 400);
}

async function main() {
  let browser;
  let videoPath = null;
  try {
    // ---- dedicated test organization ----
    const owner = await signUp("sme-owner");
    await sql`insert into ap_platform_admins (user_id) values (${owner.userId}) on conflict (user_id) do nothing`;
    const created = await api(owner.cookie, "/api/v1/tenants", {
      method: "POST",
      body: { name: ORG_NAME },
    });
    const tenantId = created.json?.tenantId;
    if (!tenantId) throw new Error("tenant was not created");

    await api(owner.cookie, "/api/v1/admin/tenants", {
      method: "PUT",
      body: {
        tenantId,
        grants: { scheduleOverride: true, attachments: true, voiceInput: true, internet: true },
      },
    });

    const botCreated = await api(owner.cookie, "/api/v1/bots", {
      method: "POST",
      body: {
        tenantId,
        settings: {
          name: BOT_NAME,
          systemPrompt:
            "You are the SME assistant for this validation test organization. Answer precisely and cite verified shared context when it is available.",
          requireMention: false,
          attachments: false,
          voiceInput: false,
          internet: true,
        },
      },
    });
    const botId = botCreated.json?.id;
    if (!botId) throw new Error("bot was not created");

    await api(owner.cookie, `/api/v1/bots/${botId}/ai?tenantId=${tenantId}`, {
      method: "PUT",
      body: { baseUrl: "http://localhost:18080/v1", model: "mock-model", apiKey: "local-validation-key" },
    });

    const botList = await api(owner.cookie, `/api/v1/bots?tenantId=${tenantId}`);
    const configured = (botList.json ?? []).find((bot) => bot.id === botId);
    const tenantList = await api(owner.cookie, "/api/v1/tenants");
    const tenants = Array.isArray(tenantList.json) ? tenantList.json : tenantList.json?.tenants ?? [];
    const tenant = tenants.find((entry) => entry.id === tenantId);
    check(
      "dedicated test organization is listed with the expected name",
      tenant?.name === ORG_NAME,
      `tenant=${tenant?.name ?? "missing"}`,
    );
    check(
      "dedicated test organization has an internet-enabled bot",
      configured?.effective_internet === true,
      `${ORG_NAME} · effective_internet=${configured?.effective_internet}`,
    );

    const connection = await api(owner.cookie, `/api/v1/bots/${botId}/connections?tenantId=${tenantId}`, {
      method: "POST",
      body: { adapter: "web", externalIdentity: "sme-validation-web", label: "Validation web chat" },
    });
    const connectionId = connection.json?.id;
    await api(
      owner.cookie,
      `/api/v1/bots/${botId}/connections/${connectionId}?tenantId=${tenantId}`,
      { method: "PATCH", body: { action: "verify" } },
    );

    const providerThread = threadId(owner.userId, tenantId, botId, PROVIDER_CLIENT);
    const destination = await api(owner.cookie, `/api/v1/bots/${botId}/destinations?tenantId=${tenantId}`, {
      method: "POST",
      body: { connectionId, externalKey: providerThread, provider: true },
    });
    check(
      "one provider destination is authorized for shared knowledge",
      destination.status === 200 && destination.json?.provider === true && destination.json?.active === true,
      destination.text,
    );

    const conversation = await api(owner.cookie, `/api/v1/bots/${botId}/conversations?tenantId=${tenantId}`, {
      method: "POST",
      body: { connectionId, clientConversationId: providerThread, provider: true },
    });
    const providerConversationId = conversation.json?.id;
    if (!providerConversationId) throw new Error("provider conversation was not created");

    // Seed a citable source message in the authorized thread (no KB tag in the
    // user text: the tag must come only from retained shared context).
    const seed = await webChat({
      cookie: owner.cookie,
      tenantId,
      botId,
      clientConversationId: PROVIDER_CLIENT,
      text: "Our validation filing window closes at the end of the month; please keep that on record.",
    });
    const history = await api(
      owner.cookie,
      `/api/v1/bots/${botId}/conversations/${providerConversationId}/messages?tenantId=${tenantId}`,
    );
    const sourceMessage = (history.json?.messages ?? []).find((message) => message.direction === "incoming");
    check(
      "authorized provider conversation records a citable message",
      seed.status === 200 && Boolean(sourceMessage?.messageId),
      `seed=${seed.status} message=${sourceMessage?.messageId ?? "none"}`,
    );

    const retained = await api(owner.cookie, `/api/v1/bots/${botId}/knowledge?tenantId=${tenantId}`, {
      method: "POST",
      body: {
        conversationId: providerConversationId,
        sourceMessageId: sourceMessage.messageId,
        body: `${TAG}: The validation test organization prepares its Enterprise Development Grant application 14 days before each filing window closes.`,
        explicitRetention: true,
      },
    });
    const knowledgeList = await api(owner.cookie, `/api/v1/bots/${botId}/knowledge?tenantId=${tenantId}`);
    check(
      "shared knowledge is retained only with an explicit provider source",
      retained.status === 200 &&
        retained.json?.sourceMessageId === sourceMessage.messageId &&
        (knowledgeList.json ?? []).some((entry) => entry.body.includes(TAG)),
      retained.text,
    );

    const providerBefore = (await api(
      owner.cookie,
      `/api/v1/bots/${botId}/conversations/${providerConversationId}/messages?tenantId=${tenantId}`,
    )).json?.messages ?? [];
    const providerBeforeIds = providerBefore.filter((m) => m.direction !== "incoming").map((m) => m.messageId);
    const providerTurn = await webChat({
      cookie: owner.cookie,
      tenantId,
      botId,
      clientConversationId: PROVIDER_CLIENT,
      text: "Using our shared context, which grant filing should we prepare?",
    });
    const providerReply = await latestAgentReply({
      cookie: owner.cookie,
      botId,
      tenantId,
      conversationId: providerConversationId,
      excludeIds: providerBeforeIds,
    });
    turns.push({
      thread: PROVIDER_CLIENT,
      provider: true,
      question: "Using our shared context, which grant filing should we prepare?",
      answer: providerReply || providerTurn.reply,
    });
    check(
      "authorized thread answers from shared organization context",
      providerTurn.status === 200 && (providerReply || providerTurn.reply).includes(TAG),
      providerReply || providerTurn.reply,
    );

    // ---- ordinary staff conversation stays isolated ----
    const privateConversation = await api(
      owner.cookie,
      `/api/v1/bots/${botId}/conversations?tenantId=${tenantId}`,
      {
        method: "POST",
        body: { connectionId, clientConversationId: threadId(owner.userId, tenantId, botId, PRIVATE_CLIENT), provider: false },
      },
    );
    const privateConversationId = privateConversation.json?.id;
    const privateBefore = (await api(
      owner.cookie,
      `/api/v1/bots/${botId}/conversations/${privateConversationId}/messages?tenantId=${tenantId}`,
    )).json?.messages ?? [];
    const privateBeforeIds = privateBefore.filter((m) => m.direction !== "incoming").map((m) => m.messageId);
    const privateTurn = await webChat({
      cookie: owner.cookie,
      tenantId,
      botId,
      clientConversationId: PRIVATE_CLIENT,
      text: "Can you summarize the internal project notes for this thread only?",
    });
    const privateReply = await latestAgentReply({
      cookie: owner.cookie,
      botId,
      tenantId,
      conversationId: privateConversationId,
      excludeIds: privateBeforeIds,
    });
    turns.push({
      thread: PRIVATE_CLIENT,
      provider: false,
      question: "Can you summarize the internal project notes for this thread only?",
      answer: privateReply || privateTurn.reply,
    });
    check(
      "ordinary staff thread does not receive shared organization context",
      privateTurn.status === 200 && !(privateReply || privateTurn.reply).includes("KB-"),
      privateReply || privateTurn.reply,
    );

    const privateHistory = await api(
      owner.cookie,
      `/api/v1/bots/${botId}/conversations/${privateConversationId}/messages?tenantId=${tenantId}`,
    );
    const privateIncoming = (privateHistory.json?.messages ?? []).find((message) => message.direction === "incoming");
    const promotion = await raw(`/api/v1/bots/${botId}/knowledge?tenantId=${tenantId}`, {
      method: "POST",
      cookie: owner.cookie,
      body: {
        conversationId: privateConversationId,
        sourceMessageId: privateIncoming?.messageId,
        body: "KB-PRIVATE: must never become shared knowledge",
        explicitRetention: true,
      },
    });
    check(
      "ordinary conversation cannot promote a private note to shared knowledge",
      promotion.status === 403,
      promotion.text,
    );
    const afterPromotion = await api(owner.cookie, `/api/v1/bots/${botId}/knowledge?tenantId=${tenantId}`);
    check(
      "denied promotion leaves shared knowledge unchanged",
      !(afterPromotion.json ?? []).some((entry) => entry.body.includes("KB-PRIVATE")),
      `${afterPromotion.json?.length ?? 0} shared entries`,
    );

    // ---- real authorized external capability through the trusted executor ----
    await api(owner.cookie, "/api/v1/bot-secrets", {
      method: "POST",
      body: {
        scope: { tenantId, botId },
        assignments: `${SECRET_NAME}=${SECRET_VALUE}`,
        origin: "https://httpbin.org",
        access: { kind: "all" },
      },
    });

    const sources = [
      {
        label: "EnterpriseSG grant sitemap",
        url: "https://www.enterprisesg.gov.sg/sitemap.xml",
      },
      {
        label: "EnterpriseSG grant detail",
        url: "https://www.enterprisesg.gov.sg/financial-support/enterprise-development-grant",
      },
      {
        label: "GeBIZ tender portal",
        url: "https://www.gebiz.gov.sg/ptn/opportunity/BOAdvancedSearch.xhtml?origin=advanced",
      },
      {
        label: "Scoped secret request",
        url: "https://httpbin.org/headers",
        headers: { "X-Api-Key": `\${${SECRET_NAME}}` },
      },
    ];

    for (const source of sources) {
      const at = new Date().toISOString();
      const result = await api(owner.cookie, `/api/v1/bots/${botId}/executor?tenantId=${tenantId}`, {
        method: "POST",
        body: {
          conversationId: providerConversationId,
          url: source.url,
          ...(source.headers ? { headers: source.headers } : {}),
          timeoutMs: 25_000,
        },
      });
      const body = result.json?.body ?? "";
      const entry = {
        label: source.label,
        url: source.url,
        at,
        status: result.status,
        httpStatus: result.json?.status,
        truncated: result.json?.truncated,
        usedSecrets: result.json?.usedSecrets ?? [],
        snippet: snippetFor(source.label, body),
        bytes: body.length,
      };
      if (result.status >= 400) entry.error = result.text.slice(0, 400);
      external.push(entry);
      console.log(`EXTERNAL  ${source.label}: HTTP ${entry.httpStatus} (${entry.bytes} bytes)`);
    }

    const sitemap = external.find((entry) => entry.label === "EnterpriseSG grant sitemap");
    const grantPage = external.find((entry) => entry.label === "EnterpriseSG grant detail");
    const gebiz = external.find((entry) => entry.label === "GeBIZ tender portal");
    const secretCall = external.find((entry) => entry.label === "Scoped secret request");
    check(
      "real HTTPS grant discovery through the trusted executor",
      sitemap?.httpStatus === 200 && /grant|scheme|fund/i.test(sitemap?.snippet ?? ""),
      sitemap?.snippet?.split("\n")[0] ?? sitemap?.error ?? "",
    );
    check(
      "real HTTPS grant detail page is reachable",
      grantPage?.httpStatus === 200 && /Enterprise Development Grant/i.test(grantPage?.snippet ?? ""),
      grantPage?.snippet?.slice(0, 180) ?? grantPage?.error ?? "",
    );
    check(
      "real HTTPS tender portal is reachable",
      gebiz?.httpStatus === 200 && /tender|quotation/i.test(gebiz?.snippet ?? ""),
      gebiz?.snippet?.slice(0, 180) ?? gebiz?.error ?? "",
    );
    check(
      "trusted executor resolves a scoped secret and redacts it",
      secretCall?.httpStatus === 200 &&
        secretCall?.usedSecrets?.includes(SECRET_NAME) &&
        !external.some((entry) => JSON.stringify(entry).includes(SECRET_VALUE)),
      `usedSecrets=${JSON.stringify(secretCall?.usedSecrets ?? [])}`,
    );

    // ---- durable deadline coordination ----
    const schedule = await api(owner.cookie, `/api/v1/bots/${botId}/schedules?tenantId=${tenantId}`, {
      method: "POST",
      body: {
        prompt: `Before each filing window, review ${TAG} and the authorized EnterpriseSG/GeBIZ sources, then prepare the application checklist for ${ORG_NAME}.`,
        timezone: "Asia/Singapore",
        kind: "interval",
        intervalSeconds: 3600,
      },
    });
    const scheduleId = schedule.json?.id;
    check(
      "deadline coordination is a durable schedule with a next run",
      schedule.status === 200 && Boolean(scheduleId) && Boolean(schedule.json?.nextRunAt),
      schedule.text,
    );
    await api(owner.cookie, `/api/v1/bots/${botId}/schedules/${scheduleId}?tenantId=${tenantId}`, {
      method: "PATCH",
      body: { action: "pause" },
    });
    const resumed = await api(owner.cookie, `/api/v1/bots/${botId}/schedules/${scheduleId}?tenantId=${tenantId}`, {
      method: "PATCH",
      body: { action: "resume" },
    });
    check("deadline schedule can be paused and resumed", resumed.json?.active === true, resumed.text);

    // ---- real browser evidence from the product dashboard ----
    browser = await chromium.launch({ headless: true, channel: "chromium" });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      recordVideo: { dir: CLIPS, size: { width: 1440, height: 1000 } },
    });
    await context.addCookies([
      {
        name: "better-auth.session_token",
        value: owner.cookie.slice("better-auth.session_token=".length),
        domain: "localhost",
        path: "/",
        httpOnly: true,
        secure: false,
        sameSite: "Lax",
      },
    ]);
    const page = await context.newPage();
    const shot = async (name) => {
      const file = path.join(SCREENS, `issue-12-${name}.png`);
      await page.screenshot({ path: file, fullPage: true });
      screenshots.push(file);
      return file;
    };

    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    await page.locator("select").first().selectOption(tenantId);
    await page.getByText(BOT_NAME, { exact: true }).first().waitFor({ timeout: 30_000 });
    await page.getByRole("button", { name: "Open workspace" }).click();
    await page.getByRole("tablist").waitFor();

    await page.getByRole("tab", { name: "Destinations" }).click();
    await page.getByText("Provider-owned destination (shared knowledge allowed)").first().waitFor({ timeout: 20_000 });
    await shot("org-workspace");

    await page.getByRole("tab", { name: "Knowledge" }).click();
    await page.getByText(TAG, { exact: false }).first().waitFor({ timeout: 20_000 });
    await shot("shared-knowledge");

    await page.getByRole("tab", { name: "Schedules" }).click();
    await page.getByText("application checklist", { exact: false }).first().waitFor({ timeout: 20_000 });
    await shot("deadline-schedule");

    await page.getByRole("tab", { name: "Chat" }).click();
    const conversationSelect = page.getByLabel("Conversation");
    await conversationSelect.selectOption(PROVIDER_CLIENT);
    const chatLog = page.getByRole("log");
    await chatLog.getByText(TAG, { exact: false }).last().waitFor({ timeout: 20_000 });
    await shot("provider-chat");

    await conversationSelect.selectOption(PRIVATE_CLIENT);
    await page.waitForTimeout(2_000);
    const privateTagCount = await chatLog.getByText("KB-", { exact: false }).count();
    check(
      "browser shows ordinary staff thread without shared knowledge",
      privateTagCount === 0,
      `KB tags visible in private thread: ${privateTagCount}`,
    );
    await shot("private-isolation");

    check(
      "browser rendered the real dashboard evidence",
      screenshots.length === 5 && screenshots.every((file) => fs.existsSync(file) && fs.statSync(file).size > 0),
      `${screenshots.length} non-empty screenshots`,
    );

    const video = page.video();
    await context.close();
    if (video) {
      videoPath = path.join(CLIPS, "issue-12-sme-assistant.webm");
      await video.saveAs(videoPath);
    }
    await browser.close();
    browser = null;

    let gifPath = null;
    if (videoPath) {
      gifPath = path.join(CLIPS, "issue-12-sme-assistant.gif");
      const filter =
        "fps=10,scale=1200:-1:flags=lanczos,split [a][b];[a] palettegen [p];[b][p] paletteuse";
      const result = spawnSync(FFMPEG, ["-y", "-i", videoPath, "-vf", filter, gifPath], {
        encoding: "utf8",
      });
      if (result.status !== 0) {
        console.log("gif conversion failed:", (result.stderr || "").slice(-400));
        gifPath = null;
      } else {
        fs.unlinkSync(videoPath);
        videoPath = null;
        for (const file of fs.readdirSync(CLIPS)) {
          if (file.startsWith("page@") && file.endsWith(".webm")) fs.unlinkSync(path.join(CLIPS, file));
        }
      }
    }

    const report = {
      at: new Date().toISOString(),
      source: "capture-issue12-evidence",
      organization: {
        name: ORG_NAME,
        tenantId,
        botId,
        botName: BOT_NAME,
        connectionId,
        providerDestinationId: destination.json?.id,
        providerConversationId,
        privateConversationId,
        owner: owner.email,
      },
      checks,
      summary: {
        total: checks.length,
        passed: checks.filter((entry) => entry.ok).length,
        failed: checks.filter((entry) => !entry.ok).length,
      },
      sharedKnowledgeTag: TAG,
      conversations: turns,
      externalSources: external,
      schedule: {
        id: scheduleId,
        prompt: schedule.json?.prompt,
        timezone: schedule.json?.timezone,
        nextRunAt: schedule.json?.nextRunAt,
        active: resumed.json?.active,
      },
      screenshots: screenshots.map((file) => path.relative(ROOT, file).replaceAll("\\", "/")),
      gif: gifPath ? path.relative(ROOT, gifPath).replaceAll("\\", "/") : null,
      limits:
        "The AI endpoint, test organization, records and workflow are local validation fixtures supplied by this capture; no organization knowledge, business records or workflows are bundled with the platform. Trusted-executor requests were real public HTTPS calls; the scoped secret value is a local test token. No restricted tenant data was used.",
    };
    const outFile = path.join(ROOT, "docs", "mvp-evidence", "issue-12-validation.json");
    fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    console.log("report:", outFile);
    if (report.summary.failed > 0) process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (videoPath && fs.existsSync(videoPath)) fs.unlinkSync(videoPath);
    await sql.end({ timeout: 5 }).catch(() => {});
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
