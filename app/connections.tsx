"use client";

import { useEffect, useState, type FormEvent } from "react";
import { api, jsonRequest } from "./client.ts";

type Adapter = { id: string; label: string; credentialFields: string[] };
type Destination = {
  id: string;
  external_key: string;
  provider: boolean;
  active: boolean;
};
type Connection = {
  id: string;
  name: string;
  adapter: string;
  external_identity: string;
  active: boolean;
  revoked_at: string | null;
  updated_at: string;
  has_credentials: boolean;
  destinations: Destination[];
};
type Connections = { adapters: Adapter[]; connections: Connection[] };

function parseCredentials(input: string) {
  const credentials: Record<string, string> = {};
  for (const line of input.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const separator = line.indexOf("=");
    if (separator < 1) throw new Error("Expected KEY=VALUE");
    const name = line.slice(0, separator).trim();
    const value = line.slice(separator + 1);
    if (!name || !value) throw new Error("Expected KEY=VALUE");
    credentials[name] = value;
  }
  return credentials;
}

function ConnectionCard({
  connection,
  adapters,
  tenantId,
  botId,
  reload,
}: {
  connection: Connection;
  adapters: Adapter[];
  tenantId: string;
  botId: string;
  reload: () => Promise<void>;
}) {
  const adapter = adapters.find((row) => row.id === connection.adapter);
  const [panel, setPanel] = useState<"credentials" | "identity" | null>(null);
  const [credentials, setCredentials] = useState("");
  const [identity, setIdentity] = useState(connection.external_identity);
  const [externalKey, setExternalKey] = useState("");
  const [provider, setProvider] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const scope = { tenantId, botId, connectionId: connection.id };

  async function run(operation: () => Promise<unknown>, failure: string) {
    setBusy(true);
    setError("");
    try {
      await operation();
      await reload();
      setPanel(null);
      setCredentials("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="card bg-base-100">
      <div className="card-body">
        <h3 className="card-title">{connection.name}</h3>
        <p>
          Adapter: {adapter?.label ?? connection.adapter}; identity: {connection.external_identity};
          status: {connection.revoked_at ? "revoked" : connection.active ? "active" : "inactive"}
        </p>
        <p>
          Credentials: {connection.has_credentials ? "configured" : "none"} (values never shown)
        </p>
        <p>Last updated: {new Date(connection.updated_at).toISOString()}</p>
        <h4>Destinations</h4>
        {connection.destinations.length === 0 && <p>No destinations linked.</p>}
        <ul>
          {connection.destinations.map((destination) => (
            <li key={destination.id}>
              <span>
                {destination.external_key}
                {destination.provider ? " (provider)" : ""}
                {destination.active ? "" : " (unlinked)"}
              </span>
              {destination.active && !connection.revoked_at && (
                <button
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () =>
                        api(
                          "/api/v1/destinations",
                          jsonRequest("DELETE", {
                            tenantId,
                            botId,
                            destinationId: destination.id,
                          }),
                        ),
                      "Could not unlink destination",
                    )
                  }
                >
                  Unlink {destination.external_key}
                </button>
              )}
            </li>
          ))}
        </ul>
        {!connection.revoked_at && (
          <>
            <form
              onSubmit={(event: FormEvent<HTMLFormElement>) => {
                event.preventDefault();
                void run(
                  () =>
                    api(
                      "/api/v1/destinations",
                      jsonRequest("POST", {
                        ...scope,
                        externalKey,
                        provider,
                      }),
                    ),
                  "Could not link destination",
                ).then(() => setExternalKey(""));
              }}
            >
              <label>
                Destination external key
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
                />
                Provider destination
              </label>
              <button className="btn" disabled={busy}>
                Link destination
              </button>
            </form>
            <div className="card-actions">
              <button
                className="btn btn-sm"
                disabled={busy}
                onClick={() => setPanel(panel === "credentials" ? null : "credentials")}
              >
                Rotate credentials
              </button>
              <button
                className="btn btn-sm"
                disabled={busy}
                onClick={() => setPanel(panel === "identity" ? null : "identity")}
              >
                Replace identity
              </button>
              <button
                className="btn btn-sm"
                disabled={busy}
                onClick={() => {
                  if (!window.confirm("Revoke " + connection.name + "?")) return;
                  void run(
                    () => api("/api/v1/connections", jsonRequest("DELETE", scope)),
                    "Could not revoke connection",
                  );
                }}
              >
                Revoke connection
              </button>
            </div>
            {panel === "credentials" && (
              <form
                onSubmit={(event: FormEvent<HTMLFormElement>) => {
                  event.preventDefault();
                  void run(
                    () =>
                      api(
                        "/api/v1/connections",
                        jsonRequest("PUT", {
                          ...scope,
                          credentials: parseCredentials(credentials),
                        }),
                      ),
                    "Could not rotate credentials",
                  );
                }}
              >
                <label>
                  New credentials
                  <textarea
                    className="textarea"
                    autoComplete="off"
                    spellCheck={false}
                    required
                    value={credentials}
                    onChange={(event) => setCredentials(event.target.value)}
                  />
                </label>
                <button className="btn btn-primary" disabled={busy}>
                  Save credentials
                </button>
              </form>
            )}
            {panel === "identity" && (
              <form
                onSubmit={(event: FormEvent<HTMLFormElement>) => {
                  event.preventDefault();
                  void run(
                    () =>
                      api(
                        "/api/v1/connections",
                        jsonRequest("PUT", { ...scope, externalIdentity: identity }),
                      ),
                    "Could not replace identity",
                  );
                }}
              >
                <label>
                  Replacement external identity
                  <input
                    className="input"
                    required
                    value={identity}
                    onChange={(event) => setIdentity(event.target.value)}
                  />
                </label>
                <button className="btn btn-primary" disabled={busy}>
                  Save identity
                </button>
              </form>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </article>
  );
}

export function BotConnections({ tenantId, botId }: { tenantId: string; botId: string }) {
  const [data, setData] = useState<Connections | null>(null);
  const [adapter, setAdapter] = useState("");
  const [name, setName] = useState("");
  const [externalIdentity, setExternalIdentity] = useState("");
  const [credentials, setCredentials] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const query = new URLSearchParams({ tenantId, botId }).toString();

  async function reload() {
    const next = await api<Connections>("/api/v1/connections?" + query);
    setData(next);
    setAdapter((current) =>
      next.adapters.some((row) => row.id === current) ? current : (next.adapters[0]?.id ?? ""),
    );
  }

  useEffect(() => {
    const controller = new AbortController();
    void api<Connections>("/api/v1/connections?" + query, { signal: controller.signal })
      .then((next) => {
        setData(next);
        setAdapter(next.adapters[0]?.id ?? "");
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(String(cause));
      });
    return () => controller.abort();
  }, [query]);

  const selected = data?.adapters.find((row) => row.id === adapter);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(
        "/api/v1/connections",
        jsonRequest("POST", {
          tenantId,
          botId,
          adapter,
          name,
          externalIdentity,
          ...(selected && selected.credentialFields.length > 0
            ? { credentials: parseCredentials(credentials) }
            : {}),
        }),
      );
      setName("");
      setExternalIdentity("");
      setCredentials("");
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create connection");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card bg-base-200">
      <div className="card-body">
        <h2 className="card-title">Connections</h2>
        {error && <p role="alert">{error}</p>}
        {data === null && <p role="status">Loading connections</p>}
        {data?.connections.map((connection) => (
          <ConnectionCard
            key={connection.id}
            connection={connection}
            adapters={data.adapters}
            tenantId={tenantId}
            botId={botId}
            reload={reload}
          />
        ))}
        {data && (
          <form className="card bg-base-100" onSubmit={create}>
            <div className="card-body">
              <h3 className="card-title">Add connection</h3>
              <label>
                Adapter
                <select
                  className="select"
                  value={adapter}
                  onChange={(event) => setAdapter(event.target.value)}
                >
                  {data.adapters.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Connection name
                <input
                  className="input"
                  required
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <label>
                External identity
                <input
                  className="input"
                  required
                  value={externalIdentity}
                  onChange={(event) => setExternalIdentity(event.target.value)}
                />
              </label>
              {selected && selected.credentialFields.length > 0 && (
                <label>
                  Credentials ({selected.credentialFields.join(", ")})
                  <textarea
                    className="textarea"
                    autoComplete="off"
                    spellCheck={false}
                    required
                    value={credentials}
                    onChange={(event) => setCredentials(event.target.value)}
                  />
                </label>
              )}
              <button className="btn btn-primary" disabled={busy}>
                Add connection
              </button>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
