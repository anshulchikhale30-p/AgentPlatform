"use client";

import { useEffect, useState, type FormEvent } from "react";
import { api, authClient, jsonRequest } from "./client.ts";
import { BotVault } from "./bot-vault.tsx";
import { BotWorkspace } from "./bot-workspace.tsx";
import { BotConnections } from "./connections.tsx";

type Tenant = { id: string; name: string; role: string };
type Settings = {
  name: string;
  systemPrompt: string | null;
  requireMention: boolean;
  attachments: boolean;
  voiceInput: boolean;
  internet: boolean;
};
type Bot = {
  id: string;
  name: string;
  system_prompt: string | null;
  require_mention: boolean;
  attachments: boolean;
  voice_input: boolean;
  internet: boolean;
  effective_attachments: boolean;
  effective_voice_input: boolean;
  effective_internet: boolean;
};

const emptySettings: Settings = {
  name: "",
  systemPrompt: null,
  requireMention: true,
  attachments: false,
  voiceInput: false,
  internet: false,
};

function BotEditor({
  tenantId,
  bot,
  onSaved,
  onCancel,
}: {
  tenantId: string;
  bot: Bot | null;
  onSaved: () => Promise<void>;
  onCancel: () => void;
}) {
  const [settings, setSettings] = useState<Settings>(
    bot
      ? {
          name: bot.name,
          systemPrompt: bot.system_prompt,
          requireMention: bot.require_mention,
          attachments: bot.attachments,
          voiceInput: bot.voice_input,
          internet: bot.internet,
        }
      : emptySettings,
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api<Bot>(
        "/api/v1/bots",
        jsonRequest(bot ? "PUT" : "POST", {
          tenantId,
          ...(bot ? { botId: bot.id } : {}),
          settings,
        }),
      );
      await onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save bot");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card bg-base-200" onSubmit={save}>
      <div className="card-body">
        <h2 className="card-title">{bot ? "Edit bot" : "Create bot"}</h2>
        <label>
          Bot name
          <input
            className="input"
            required
            maxLength={200}
            value={settings.name}
            onChange={(event) => setSettings({ ...settings, name: event.target.value })}
          />
        </label>
        <label>
          System prompt
          <textarea
            className="textarea"
            maxLength={50000}
            value={settings.systemPrompt ?? ""}
            onChange={(event) =>
              setSettings({ ...settings, systemPrompt: event.target.value || null })
            }
          />
        </label>
        {(
          [
            ["requireMention", "Require a mention in groups"],
            ["attachments", "Allow attachments"],
            ["voiceInput", "Allow voice input"],
            ["internet", "Allow public internet"],
          ] as const
        ).map(([key, label]) => (
          <label key={key}>
            <input
              type="checkbox"
              className="checkbox"
              checked={settings[key]}
              onChange={(event) => setSettings({ ...settings, [key]: event.target.checked })}
            />
            {label}
          </label>
        ))}
        {error && <p role="alert">{error}</p>}
        <div className="card-actions">
          <button className="btn btn-primary" type="submit" disabled={busy}>
            Save bot
          </button>
          <button className="btn" type="button" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        </div>
      </div>
    </form>
  );
}

function TenantDashboard() {
  const [tenants, setTenants] = useState<Tenant[] | null>(null);
  const [tenantId, setTenantId] = useState("");
  const [bots, setBots] = useState<Bot[]>([]);
  const [editor, setEditor] = useState<Bot | null | undefined>(undefined);
  const [workspace, setWorkspace] = useState<Bot | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [admin, setAdmin] = useState(false);
  const [busy, setBusy] = useState(false);

  async function loadTenants() {
    const rows = await api<Tenant[]>("/api/v1/tenants");
    setTenants(rows);
    setTenantId((current) =>
      rows.some((row) => row.id === current) ? current : (rows[0]?.id ?? ""),
    );
  }

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    void api<Tenant[]>("/api/v1/tenants", options)
      .then((rows) => {
        setTenants(rows);
        setTenantId(rows[0]?.id ?? "");
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(String(cause));
      });
    void fetch("/api/v1/admin/tenants", { ...options, cache: "no-store" })
      .then((response) => setAdmin(response.ok))
      .catch(() => setAdmin(false));
    return () => controller.abort();
  }, []);

  useEffect(() => {
    setBots([]);
    setEditor(undefined);
    setWorkspace(null);
    if (!tenantId) return;
    const controller = new AbortController();
    void api<Bot[]>("/api/v1/bots?tenantId=" + encodeURIComponent(tenantId), {
      signal: controller.signal,
    })
      .then(setBots)
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(String(cause));
      });
    return () => controller.abort();
  }, [tenantId]);

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/v1/tenants", jsonRequest("POST", { name }));
      await loadTenants();
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {admin && <a href="/admin">Platform administration</a>}
      <h2>Tenant dashboard</h2>
      {error && <p role="alert">{error}</p>}
      {tenants === null && <p role="status">Loading tenants</p>}
      {tenants?.length === 0 && (
        <form onSubmit={register}>
          <label>
            Tenant name
            <input
              className="input"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
            />
          </label>
          <button className="btn btn-primary" disabled={busy}>
            Register tenant
          </button>
        </form>
      )}
      {tenants && tenants.length > 0 && (
        <>
          <label>
            Tenant
            <select
              className="select"
              value={tenantId}
              onChange={(event) => setTenantId(event.target.value)}
            >
              {tenants.map((tenant) => (
                <option key={tenant.id} value={tenant.id}>
                  {tenant.name}
                </option>
              ))}
            </select>
          </label>
          <h3>Logical bots</h3>
          <button className="btn btn-primary" onClick={() => setEditor(null)}>
            Create bot
          </button>
          <ul>
            {bots.map((bot) => (
              <li key={bot.id}>
                <button className="btn" onClick={() => setEditor(bot)}>
                  {bot.name}
                </button>
                <span>
                  Attachments: {bot.effective_attachments ? "enabled" : "disabled"}; voice:{" "}
                  {bot.effective_voice_input ? "enabled" : "disabled"}; internet:{" "}
                  {bot.effective_internet ? "enabled" : "disabled"}
                </span>{" "}
                <button className="btn btn-sm" onClick={() => setWorkspace(bot)}>
                  Open workspace
                </button>
              </li>
            ))}
          </ul>
          {workspace && (
            <BotWorkspace
              key={workspace.id}
              tenantId={tenantId}
              botId={workspace.id}
              botName={workspace.name}
            />
          )}
          {editor && <BotVault key={editor.id} tenantId={tenantId} botId={editor.id} />}
          {editor && (
            <BotConnections
              key={"connections-" + editor.id}
              tenantId={tenantId}
              botId={editor.id}
            />
          )}
          {editor !== undefined && (
            <BotEditor
              key={editor?.id ?? "new"}
              tenantId={tenantId}
              bot={editor}
              onCancel={() => setEditor(undefined)}
              onSaved={async () => {
                setBots(await api<Bot[]>("/api/v1/bots?tenantId=" + encodeURIComponent(tenantId)));
                setEditor(undefined);
              }}
            />
          )}
        </>
      )}
    </>
  );
}

export default function Page() {
  const { data, isPending, error } = authClient.useSession();
  const [failure, setFailure] = useState("");
  return (
    <main className="card bg-base-100">
      <div className="card-body">
        <h1 className="card-title">Agent Platform</h1>
        {error && <p role="alert">Authentication is unavailable.</p>}
        {failure && <p role="alert">{failure}</p>}
        {isPending && <p role="status">Checking session</p>}
        {!isPending && !data && !error && (
          <button
            className="btn btn-primary"
            onClick={() => {
              void authClient.signIn
                .social({ provider: "google", callbackURL: "/" })
                .then((result) => {
                  if (result.error) setFailure("Google sign-in failed");
                })
                .catch(() => setFailure("Google sign-in failed"));
            }}
          >
            Sign in with Google
          </button>
        )}
        {data && (
          <>
            <p>{data.user.email}</p>
            <button
              className="btn"
              onClick={() => {
                void authClient
                  .signOut()
                  .then((result) => {
                    if (result.error) setFailure("Sign-out failed");
                    else location.reload();
                  })
                  .catch(() => setFailure("Sign-out failed"));
              }}
            >
              Sign out
            </button>
            <TenantDashboard key={data.user.id} />
          </>
        )}
      </div>
    </main>
  );
}
