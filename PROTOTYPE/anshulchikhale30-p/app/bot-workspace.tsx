"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, jsonRequest } from "./client.ts";
import { BotChat } from "./bot-chat.tsx";

type Adapter = {
  id: string;
  displayName: string;
  requiresExternalCredential: boolean;
  capabilities: Record<string, boolean>;
};
type Connection = {
  id: string;
  adapter: string;
  externalIdentity: string;
  label: string | null;
  credentialName: string | null;
  status: string;
  capabilities: Record<string, boolean>;
  replacedBy: string | null;
};
type Destination = {
  id: string;
  connectionId: string;
  externalKey: string;
  provider: boolean;
  active: boolean;
};
type Conversation = { id: string; destinationId: string; externalThread: string };
type Schedule = {
  id: string;
  kind: string;
  prompt: string;
  timezone: string;
  nextRunAt: string | null;
  active: boolean;
};
type Interaction = {
  id: string;
  category: string;
  summary: string;
  status: string;
  dispatchStatus: string;
  responderConnectionId: string | null;
  responderDestinationId: string | null;
};
type OutboxItem = {
  id: string;
  body: string;
  status: string;
  attempts: number;
  cause: string | null;
  lastError: string | null;
};
type Knowledge = { id: string; body: string; createdAt: string };
type Attachment = {
  id: string;
  filename: string;
  mimeType: string;
  byteSize: number;
  retained: boolean;
};
type WorkspaceData = {
  settings: {
    name: string;
    systemPrompt: string | null;
    context: string | null;
    requireMention: boolean;
    attachments: boolean;
    voiceInput: boolean;
    internet: boolean;
  } | null;
  grants: {
    scheduleOverride: boolean;
    attachments: boolean;
    voiceInput: boolean;
    internet: boolean;
    maxActiveSchedules: number | null;
    minScheduleIntervalSeconds: number | null;
  };
  ai: { configured: boolean; baseUrl: string | null; model: string | null; hasApiKey: boolean };
  connections: Connection[];
  destinations: Destination[];
  schedules: Schedule[];
  interactions: Interaction[];
  outbox: OutboxItem[];
  knowledge: Knowledge[];
  conversations: Conversation[];
  adapters: Adapter[];
  voice: { provider: string; processingLocation: string; languages: string[] };
};

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="card bg-base-200">
      <div className="card-body">
        <h3 className="card-title">{title}</h3>
        {children}
      </div>
    </section>
  );
}

function Status({ value }: { value: string }) {
  const tone =
    value === "active" || value === "confirmed" || value === "resolved" || value === "succeeded"
      ? "badge-success"
      : value === "failed" || value === "revoked" || value === "cancelled"
        ? "badge-error"
        : "badge-warning";
  return <span className={`badge ${tone}`}>{value}</span>;
}

function ErrorText({ value }: { value: string }) {
  return value ? <p role="alert">{value}</p> : null;
}

function ConnectionsManager({
  tenantId,
  botId,
  data,
  reload,
}: {
  tenantId: string;
  botId: string;
  data: WorkspaceData;
  reload: () => Promise<void>;
}) {
  const [adapter, setAdapter] = useState(data.adapters[0]?.id ?? "web");
  const [externalIdentity, setExternalIdentity] = useState("");
  const [label, setLabel] = useState("");
  const [credentialName, setCredentialName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(
        `/api/v1/bots/${botId}/connections?tenantId=${tenantId}`,
        jsonRequest("POST", {
          adapter,
          externalIdentity,
          label: label || null,
          credentialName: credentialName || null,
        }),
      );
      setExternalIdentity("");
      setLabel("");
      setCredentialName("");
      await reload();
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function act(connectionId: string, body: unknown) {
    setError("");
    try {
      await api(
        `/api/v1/bots/${botId}/connections/${connectionId}?tenantId=${tenantId}`,
        jsonRequest("PATCH", body),
      );
      await reload();
    } catch (cause) {
      setError(String(cause));
    }
  }

  return (
    <Panel title="Connections">
      <ul className="list">
        {data.connections.map((connection) => (
          <li key={connection.id} className="list-row">
            <div>
              <strong>{connection.label ?? connection.externalIdentity}</strong>{" "}
              <span className="badge">{connection.adapter}</span>{" "}
              <Status value={connection.status} />
              <div className="text-xs opacity-70">
                identity {connection.externalIdentity}
                {connection.credentialName ? ` · credential ${connection.credentialName}` : ""}
              </div>
            </div>
            <div className="join">
              <button
                className="btn btn-xs"
                onClick={() => act(connection.id, { action: "verify" })}
              >
                Verify
              </button>
              <button
                className="btn btn-xs"
                onClick={() => act(connection.id, { action: "revoke" })}
              >
                Revoke
              </button>
            </div>
          </li>
        ))}
        {data.connections.length === 0 && <li>No connections yet.</li>}
      </ul>
      <form className="grid gap-2" onSubmit={add}>
        <label>
          Adapter
          <select
            className="select"
            value={adapter}
            onChange={(event) => setAdapter(event.target.value)}
          >
            {data.adapters.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.displayName}
              </option>
            ))}
          </select>
        </label>
        <label>
          Provider identity
          <input
            className="input"
            required
            value={externalIdentity}
            onChange={(event) => setExternalIdentity(event.target.value)}
            placeholder="bot account or workspace id"
          />
        </label>
        <label>
          Label
          <input
            className="input"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
          />
        </label>
        <label>
          Vault credential name (required for Discord/WhatsApp)
          <input
            className="input"
            value={credentialName}
            onChange={(event) => setCredentialName(event.target.value)}
          />
        </label>
        <ErrorText value={error} />
        <button className="btn btn-primary" disabled={busy}>
          Add connection
        </button>
      </form>
    </Panel>
  );
}

function DestinationsManager({
  tenantId,
  botId,
  data,
  reload,
}: {
  tenantId: string;
  botId: string;
  data: WorkspaceData;
  reload: () => Promise<void>;
}) {
  const activeConnections = data.connections.filter((entry) => entry.status === "active");
  const [connectionId, setConnectionId] = useState(activeConnections[0]?.id ?? "");
  const [externalKey, setExternalKey] = useState("");
  const [provider, setProvider] = useState(false);
  const [error, setError] = useState("");

  async function link(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    try {
      await api(
        `/api/v1/bots/${botId}/destinations?tenantId=${tenantId}`,
        jsonRequest("POST", { connectionId, externalKey, provider }),
      );
      setExternalKey("");
      await reload();
    } catch (cause) {
      setError(String(cause));
    }
  }

  async function patch(destinationId: string, body: unknown) {
    setError("");
    try {
      await api(
        `/api/v1/bots/${botId}/destinations/${destinationId}?tenantId=${tenantId}`,
        jsonRequest("PATCH", body),
      );
      await reload();
    } catch (cause) {
      setError(String(cause));
    }
  }

  async function unlink(destinationId: string) {
    setError("");
    try {
      await api(`/api/v1/bots/${botId}/destinations/${destinationId}?tenantId=${tenantId}`, {
        method: "DELETE",
      });
      await reload();
    } catch (cause) {
      setError(String(cause));
    }
  }

  return (
    <Panel title="Destinations">
      <ul className="list">
        {data.destinations.map((destination) => (
          <li key={destination.id} className="list-row">
            <div>
              <code>{destination.externalKey}</code>{" "}
              <Status value={destination.active ? "active" : "inactive"} />
              {destination.provider && <span className="badge badge-info">provider</span>}
            </div>
            <div className="join">
              <button
                className="btn btn-xs"
                onClick={() => patch(destination.id, { provider: !destination.provider })}
              >
                {destination.provider ? "Unmark provider" : "Mark provider"}
              </button>
              <button className="btn btn-xs" onClick={() => unlink(destination.id)}>
                Unlink
              </button>
            </div>
          </li>
        ))}
        {data.destinations.length === 0 && <li>No destinations linked.</li>}
      </ul>
      <form className="grid gap-2" onSubmit={link}>
        <label>
          Connection
          <select
            className="select"
            value={connectionId}
            onChange={(event) => setConnectionId(event.target.value)}
          >
            {activeConnections.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.adapter} · {entry.label ?? entry.externalIdentity}
              </option>
            ))}
          </select>
        </label>
        <label>
          External key
          <input
            className="input"
            required
            value={externalKey}
            onChange={(event) => setExternalKey(event.target.value)}
          />
        </label>
        <label>
          <input
            type="checkbox"
            className="checkbox"
            checked={provider}
            onChange={(event) => setProvider(event.target.checked)}
          />{" "}
          Provider-owned destination (shared knowledge allowed)
        </label>
        <ErrorText value={error} />
        <button className="btn btn-primary" disabled={!connectionId}>
          Link destination
        </button>
      </form>
    </Panel>
  );
}

function AiConfigPanel({
  tenantId,
  botId,
  data,
  reload,
}: {
  tenantId: string;
  botId: string;
  data: WorkspaceData;
  reload: () => Promise<void>;
}) {
  const [baseUrl, setBaseUrl] = useState(data.ai.baseUrl ?? "");
  const [model, setModel] = useState(data.ai.model ?? "");
  const [apiKey, setApiKey] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setNotice("");
    try {
      await api(
        `/api/v1/bots/${botId}/ai?tenantId=${tenantId}`,
        jsonRequest("PUT", {
          baseUrl,
          model: model || null,
          apiKey: apiKey || undefined,
        }),
      );
      setApiKey("");
      setNotice("Per-bot AI configuration saved");
      await reload();
    } catch (cause) {
      setError(String(cause));
    }
  }

  async function remove() {
    setError("");
    try {
      await api(`/api/v1/bots/${botId}/ai?tenantId=${tenantId}`, { method: "DELETE" });
      setNotice("Per-bot override removed; the shared configuration is used");
      await reload();
    } catch (cause) {
      setError(String(cause));
    }
  }

  return (
    <Panel title="AI configuration">
      <p>
        {data.ai.configured ? (
          <>
            Using bot override at <code>{data.ai.baseUrl}</code>
            {data.ai.model ? ` · ${data.ai.model}` : ""} · key{" "}
            {data.ai.hasApiKey ? "stored" : "none"}
          </>
        ) : (
          "No bot override; the deployment-wide CHATBOT_AI_CONFIG is used."
        )}
      </p>
      <form className="grid gap-2" onSubmit={save}>
        <label>
          OpenAI-compatible base URL
          <input
            className="input"
            required
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
            placeholder="https://api.openai.com/v1"
          />
        </label>
        <label>
          Model
          <input
            className="input"
            value={model}
            onChange={(event) => setModel(event.target.value)}
          />
        </label>
        <label>
          API key (leave blank to keep the current key)
          <input
            className="input"
            type="password"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
          />
        </label>
        <ErrorText value={error} />
        {notice && <p role="status">{notice}</p>}
        <div className="card-actions">
          <button className="btn btn-primary">Save override</button>
          <button className="btn" type="button" onClick={remove} disabled={!data.ai.configured}>
            Remove override
          </button>
        </div>
      </form>
    </Panel>
  );
}

function SchedulesManager({
  tenantId,
  botId,
  data,
  reload,
}: {
  tenantId: string;
  botId: string;
  data: WorkspaceData;
  reload: () => Promise<void>;
}) {
  const [kind, setKind] = useState("daily");
  const [prompt, setPrompt] = useState("");
  const [timezone, setTimezone] = useState(
    Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  );
  const [hour, setHour] = useState(9);
  const [minute, setMinute] = useState(0);
  const [intervalSeconds, setIntervalSeconds] = useState(3600);
  const [runAt, setRunAt] = useState("");
  const [error, setError] = useState("");

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const body: Record<string, unknown> = { kind, prompt, timezone };
    if (kind === "interval") body.intervalSeconds = intervalSeconds;
    else if (kind === "once") body.runAt = runAt;
    else {
      body.hour = hour;
      body.minute = minute;
    }
    if (kind === "weekly") body.weekday = 1;
    if (kind === "monthly") body.dayOfMonth = 1;
    if (kind === "yearly") {
      body.dayOfMonth = 1;
      body.month = 1;
    }
    try {
      await api(`/api/v1/bots/${botId}/schedules?tenantId=${tenantId}`, jsonRequest("POST", body));
      setPrompt("");
      await reload();
    } catch (cause) {
      setError(String(cause));
    }
  }

  async function act(scheduleId: string, action: string) {
    setError("");
    try {
      await api(
        `/api/v1/bots/${botId}/schedules/${scheduleId}?tenantId=${tenantId}`,
        jsonRequest("PATCH", { action }),
      );
      await reload();
    } catch (cause) {
      setError(String(cause));
    }
  }

  async function remove(scheduleId: string) {
    setError("");
    try {
      await api(`/api/v1/bots/${botId}/schedules/${scheduleId}?tenantId=${tenantId}`, {
        method: "DELETE",
      });
      await reload();
    } catch (cause) {
      setError(String(cause));
    }
  }

  return (
    <Panel title="Schedules">
      <ul className="list">
        {data.schedules.map((schedule) => (
          <li key={schedule.id} className="list-row">
            <div>
              <span className="badge">{schedule.kind}</span>{" "}
              <Status value={schedule.active ? "active" : "paused"} />
              <div>{schedule.prompt}</div>
              <div className="text-xs opacity-70">
                {schedule.timezone} · next {schedule.nextRunAt ?? "none"}
              </div>
            </div>
            <div className="join">
              <button
                className="btn btn-xs"
                onClick={() => act(schedule.id, schedule.active ? "pause" : "resume")}
              >
                {schedule.active ? "Pause" : "Resume"}
              </button>
              <button className="btn btn-xs" onClick={() => remove(schedule.id)}>
                Deactivate
              </button>
            </div>
          </li>
        ))}
        {data.schedules.length === 0 && <li>No schedules.</li>}
      </ul>
      <form className="grid gap-2" onSubmit={create}>
        <label>
          Kind
          <select className="select" value={kind} onChange={(event) => setKind(event.target.value)}>
            {["once", "daily", "weekly", "monthly", "yearly", "interval", "event"].map((entry) => (
              <option key={entry} value={entry}>
                {entry}
              </option>
            ))}
          </select>
        </label>
        <label>
          Prompt
          <textarea
            className="textarea"
            required
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
          />
        </label>
        <label>
          Timezone (IANA)
          <input
            className="input"
            required
            value={timezone}
            onChange={(event) => setTimezone(event.target.value)}
          />
        </label>
        {kind === "once" && (
          <label>
            Run at
            <input
              type="datetime-local"
              className="input"
              required
              value={runAt}
              onChange={(event) => setRunAt(event.target.value)}
            />
          </label>
        )}
        {kind === "interval" && (
          <label>
            Interval seconds
            <input
              type="number"
              className="input"
              min={1}
              required
              value={intervalSeconds}
              onChange={(event) => setIntervalSeconds(Number(event.target.value))}
            />
          </label>
        )}
        {["daily", "weekly", "monthly", "yearly"].includes(kind) && (
          <div className="flex gap-2">
            <label>
              Hour
              <input
                type="number"
                className="input"
                min={0}
                max={23}
                value={hour}
                onChange={(event) => setHour(Number(event.target.value))}
              />
            </label>
            <label>
              Minute
              <input
                type="number"
                className="input"
                min={0}
                max={59}
                value={minute}
                onChange={(event) => setMinute(Number(event.target.value))}
              />
            </label>
          </div>
        )}
        <ErrorText value={error} />
        <button className="btn btn-primary">Create schedule</button>
      </form>
    </Panel>
  );
}

function InteractionsManager({
  tenantId,
  botId,
  data,
  reload,
}: {
  tenantId: string;
  botId: string;
  data: WorkspaceData;
  reload: () => Promise<void>;
}) {
  const [error, setError] = useState("");
  const messages = useRef(new Map<string, { id: string; conversationId: string }[]>());

  async function act(interactionId: string, body: unknown) {
    setError("");
    try {
      await api(
        `/api/v1/bots/${botId}/interactions/${interactionId}?tenantId=${tenantId}`,
        jsonRequest("PATCH", body),
      );
      await reload();
    } catch (cause) {
      setError(String(cause));
    }
  }

  async function loadMessages(conversationId: string) {
    setError("");
    try {
      const result = await api<{ messages: { messageId: string; conversationId: string }[] }>(
        `/api/v1/bots/${botId}/conversations/${conversationId}/messages?tenantId=${tenantId}&limit=10`,
      );
      messages.current.set(
        conversationId,
        result.messages.map((message) => ({
          id: message.messageId,
          conversationId: message.conversationId,
        })),
      );
      await reload();
    } catch (cause) {
      setError(String(cause));
    }
  }

  const eligible = data.connections.filter(
    (connection) => connection.status === "active" && connection.capabilities.outboundInitiation,
  );

  return (
    <Panel title="Linked interactions">
      <ul className="list">
        {data.interactions.map((interaction) => (
          <li key={interaction.id} className="list-row">
            <div>
              <Status value={interaction.status} />{" "}
              <span className="badge">{interaction.category}</span>
              <div>{interaction.summary}</div>
              <div className="text-xs opacity-70">dispatch: {interaction.dispatchStatus}</div>
            </div>
            <div className="join">
              {interaction.status === "open" && (
                <button
                  className="btn btn-xs"
                  onClick={() =>
                    act(interaction.id, {
                      action: "route",
                      connectionId: eligible[0]?.id,
                      destinationId: data.destinations.find(
                        (destination) =>
                          destination.connectionId === eligible[0]?.id &&
                          destination.provider &&
                          destination.active,
                      )?.id,
                      idempotencyKey: `interaction:${interaction.id}:${Date.now()}`,
                    })
                  }
                  disabled={eligible.length === 0}
                >
                  Route to provider
                </button>
              )}
              {interaction.status === "waiting-for-response" && (
                <button
                  className="btn btn-xs"
                  onClick={() => {
                    const conversationId = interaction.responderConnectionId
                      ? data.conversations[0]?.id
                      : data.conversations[0]?.id;
                    if (conversationId) void loadMessages(conversationId);
                  }}
                >
                  Load response candidates
                </button>
              )}
              <button
                className="btn btn-xs"
                onClick={() => act(interaction.id, { action: "resolve" })}
              >
                Resolve
              </button>
              <button
                className="btn btn-xs"
                onClick={() => act(interaction.id, { action: "cancel" })}
              >
                Cancel
              </button>
            </div>
          </li>
        ))}
        {data.interactions.length === 0 && <li>No interactions.</li>}
      </ul>
      {error && <ErrorText value={error} />}
    </Panel>
  );
}

function OutboxPanel({ data }: { data: WorkspaceData }) {
  return (
    <Panel title="Outbound delivery">
      <ul className="list">
        {data.outbox.map((item) => (
          <li key={item.id} className="list-row">
            <div>
              <Status value={item.status} /> <span className="text-xs">{item.cause}</span>
              <div>{item.body}</div>
              {item.lastError && <div className="text-error">{item.lastError}</div>}
            </div>
            <span className="text-xs">attempts {item.attempts}</span>
          </li>
        ))}
        {data.outbox.length === 0 && <li>No outbound messages.</li>}
      </ul>
    </Panel>
  );
}

function AttachmentsManager({
  tenantId,
  botId,
  data,
  reload,
}: {
  tenantId: string;
  botId: string;
  data: WorkspaceData;
  reload: () => Promise<void>;
}) {
  const [conversationId, setConversationId] = useState(data.conversations[0]?.id ?? "");
  const [items, setItems] = useState<Attachment[]>([]);
  const [error, setError] = useState("");
  const [retain, setRetain] = useState(false);

  const enabled = data.grants.attachments && (data.settings?.attachments ?? false);

  useEffect(() => {
    if (!conversationId) {
      setItems([]);
      return;
    }
    const controller = new AbortController();
    void api<Attachment[]>(
      `/api/v1/bots/${botId}/attachments?tenantId=${tenantId}&conversationId=${conversationId}`,
      { signal: controller.signal },
    )
      .then(setItems)
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(String(cause));
      });
    return () => controller.abort();
  }, [botId, tenantId, conversationId, data.conversations.length]);

  async function upload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file || !conversationId) return;
    setError("");
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      await api(`/api/v1/bots/${botId}/attachments?tenantId=${tenantId}`, {
        ...jsonRequest("POST", {
          conversationId,
          filename: file.name,
          mimeType: file.type || "application/octet-stream",
          base64: btoa(binary),
          retentionRequested: retain,
        }),
      });
      await reload();
      setItems(
        await api<Attachment[]>(
          `/api/v1/bots/${botId}/attachments?tenantId=${tenantId}&conversationId=${conversationId}`,
        ),
      );
      event.target.value = "";
    } catch (cause) {
      setError(String(cause));
    }
  }

  return (
    <Panel title="Attachments">
      <p className="text-sm opacity-70">
        {enabled
          ? "Uploads are authorized by the tenant grant and this bot's attachment toggle."
          : "Attachments are disabled for this tenant or bot; uploads are rejected server-side."}
      </p>
      <label>
        Conversation
        <select
          className="select"
          value={conversationId}
          onChange={(event) => setConversationId(event.target.value)}
        >
          {data.conversations.map((conversation) => (
            <option key={conversation.id} value={conversation.id}>
              {conversation.externalThread}
            </option>
          ))}
        </select>
      </label>
      <label>
        <input
          type="checkbox"
          className="checkbox"
          checked={retain}
          onChange={(event) => setRetain(event.target.checked)}
        />{" "}
        Retain the original file
      </label>
      <input
        type="file"
        className="file-input"
        disabled={!enabled || !conversationId}
        onChange={upload}
      />
      <ul className="list">
        {items.map((item) => (
          <li key={item.id} className="list-row">
            <div>
              <a
                className="link"
                href={`/api/v1/bots/${botId}/attachments/${item.id}?tenantId=${tenantId}`}
              >
                {item.filename}
              </a>
              <div className="text-xs opacity-70">
                {item.mimeType} · {item.byteSize} bytes · {item.retained ? "retained" : "transient"}
              </div>
            </div>
          </li>
        ))}
        {items.length === 0 && <li>No attachments for this conversation.</li>}
      </ul>
      <ErrorText value={error} />
    </Panel>
  );
}

function KnowledgeManager({
  tenantId,
  botId,
  data,
  reload,
}: {
  tenantId: string;
  botId: string;
  data: WorkspaceData;
  reload: () => Promise<void>;
}) {
  const [conversationId, setConversationId] = useState(data.conversations[0]?.id ?? "");
  const [body, setBody] = useState("");
  const [error, setError] = useState("");

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    try {
      const messages = await api<{ messages: { messageId: string }[] }>(
        `/api/v1/bots/${botId}/conversations/${conversationId}/messages?tenantId=${tenantId}&limit=1`,
      );
      const sourceMessageId = messages.messages[0]?.messageId;
      if (!sourceMessageId) throw new Error("The conversation has no stored message to cite");
      await api(
        `/api/v1/bots/${botId}/knowledge?tenantId=${tenantId}`,
        jsonRequest("POST", {
          conversationId,
          sourceMessageId,
          body,
          explicitRetention: true,
        }),
      );
      setBody("");
      await reload();
    } catch (cause) {
      setError(String(cause));
    }
  }

  return (
    <Panel title="Shared bot knowledge">
      <ul className="list">
        {data.knowledge.map((entry) => (
          <li key={entry.id} className="list-row">
            <div>{entry.body}</div>
            <span className="text-xs opacity-70">{entry.createdAt}</span>
          </li>
        ))}
        {data.knowledge.length === 0 && <li>No shared knowledge.</li>}
      </ul>
      <form className="grid gap-2" onSubmit={add}>
        <label>
          Provider conversation
          <select
            className="select"
            value={conversationId}
            onChange={(event) => setConversationId(event.target.value)}
          >
            {data.conversations.map((conversation) => (
              <option key={conversation.id} value={conversation.id}>
                {conversation.externalThread}
              </option>
            ))}
          </select>
        </label>
        <label>
          Knowledge
          <textarea
            className="textarea"
            required
            value={body}
            onChange={(event) => setBody(event.target.value)}
          />
        </label>
        <ErrorText value={error} />
        <button className="btn btn-primary" disabled={!conversationId}>
          Remember
        </button>
      </form>
    </Panel>
  );
}

function ConversationList({ data }: { data: WorkspaceData }) {
  return (
    <Panel title="Conversations">
      <ul className="list">
        {data.conversations.map((conversation) => (
          <li key={conversation.id} className="list-row">
            <div>
              <code>{conversation.externalThread}</code>
            </div>
            <span className="text-xs opacity-70">{conversation.id.slice(0, 8)}</span>
          </li>
        ))}
        {data.conversations.length === 0 && <li>No conversations yet.</li>}
      </ul>
    </Panel>
  );
}

export function BotWorkspace({
  tenantId,
  botId,
  botName,
}: {
  tenantId: string;
  botId: string;
  botName: string;
}) {
  const [data, setData] = useState<WorkspaceData | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState("connections");

  async function reload() {
    setData(await api<WorkspaceData>(`/api/v1/bots/${botId}/workspace?tenantId=${tenantId}`));
  }

  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError("");
    void api<WorkspaceData>(`/api/v1/bots/${botId}/workspace?tenantId=${tenantId}`, {
      signal: controller.signal,
    })
      .then(setData)
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(String(cause));
      });
    return () => controller.abort();
  }, [botId, tenantId]);

  if (!data) {
    return (
      <Panel title={`${botName} workspace`}>
        {error ? <ErrorText value={error} /> : <p role="status">Loading workspace</p>}
      </Panel>
    );
  }

  const tabs: [string, string][] = [
    ["connections", "Connections"],
    ["destinations", "Destinations"],
    ["ai", "AI"],
    ["schedules", "Schedules"],
    ["interactions", "Interactions"],
    ["outbox", "Outbox"],
    ["attachments", "Attachments"],
    ["knowledge", "Knowledge"],
    ["chat", "Chat"],
    ["conversations", "Conversations"],
  ];

  return (
    <div className="grid gap-4">
      <h2>{botName} workspace</h2>
      <div role="tablist" className="tabs tabs-box">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            role="tab"
            className={`tab ${tab === id ? "tab-active" : ""}`}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "connections" && (
        <ConnectionsManager tenantId={tenantId} botId={botId} data={data} reload={reload} />
      )}
      {tab === "destinations" && (
        <DestinationsManager tenantId={tenantId} botId={botId} data={data} reload={reload} />
      )}
      {tab === "ai" && (
        <AiConfigPanel tenantId={tenantId} botId={botId} data={data} reload={reload} />
      )}
      {tab === "schedules" && (
        <SchedulesManager tenantId={tenantId} botId={botId} data={data} reload={reload} />
      )}
      {tab === "interactions" && (
        <InteractionsManager tenantId={tenantId} botId={botId} data={data} reload={reload} />
      )}
      {tab === "outbox" && <OutboxPanel data={data} />}
      {tab === "attachments" && (
        <AttachmentsManager tenantId={tenantId} botId={botId} data={data} reload={reload} />
      )}
      {tab === "knowledge" && (
        <KnowledgeManager tenantId={tenantId} botId={botId} data={data} reload={reload} />
      )}
      {tab === "chat" && (
        <BotChat
          tenantId={tenantId}
          botId={botId}
          botName={botName}
          conversations={data.conversations}
          activeWeb={data.connections.some(
            (connection) => connection.adapter === "web" && connection.status === "active",
          )}
          reload={reload}
        />
      )}
      {tab === "conversations" && <ConversationList data={data} />}
    </div>
  );
}
