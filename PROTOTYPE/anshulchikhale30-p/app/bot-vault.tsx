"use client";

import { useEffect, useState, type FormEvent } from "react";
import { api, jsonRequest } from "./client.ts";

type Entry = { name: string; access_scope: string; origin: string; destinations: string[] };
type Vault = {
  entries: Entry[];
  destinations: { id: string; external_key: string }[];
};

export function BotVault({ tenantId, botId }: { tenantId: string; botId: string }) {
  const [vault, setVault] = useState<Vault | null>(null);
  const [assignments, setAssignments] = useState("");
  const [origin, setOrigin] = useState("");
  const [kind, setKind] = useState<"all" | "provider">("provider");
  const [destinations, setDestinations] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const scope = { tenantId, botId };
  const path = "/api/v1/bot-secrets";
  const query = new URLSearchParams(scope).toString();

  useEffect(() => {
    const controller = new AbortController();
    void api<Vault>(path + "?" + query, { signal: controller.signal })
      .then(setVault)
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(String(cause));
      });
    return () => controller.abort();
  }, [query]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const submitted = assignments;
    setAssignments("");
    try {
      await api(
        path,
        jsonRequest("POST", {
          scope,
          assignments: submitted,
          origin,
          access: kind === "all" ? { kind } : { kind, destinations },
        }),
      );
      setVault(await api<Vault>(path + "?" + query));
    } catch {
      setError("Secret save failed. Re-enter values to try again.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(name: string) {
    if (!window.confirm("Remove " + name + "?")) return;
    setBusy(true);
    setError("");
    try {
      await api(path, jsonRequest("DELETE", { scope, name }));
      setVault(await api<Vault>(path + "?" + query));
    } catch {
      setError("Secret removal failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card bg-base-200">
      <div className="card-body">
        <h2 className="card-title">Bot secret vault</h2>
        {error && <p role="alert">{error}</p>}
        {vault && (
          <>
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Value</th>
                  <th>Approved origin</th>
                  <th>Access</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {vault.entries.map((entry) => (
                  <tr key={entry.name}>
                    <td>{entry.name}</td>
                    <td>••••••••</td>
                    <td>{entry.origin}</td>
                    <td>
                      {entry.access_scope === "all"
                        ? "All conversations"
                        : entry.destinations
                            .map(
                              (id) =>
                                vault.destinations.find((destination) => destination.id === id)
                                  ?.external_key ?? "Unavailable destination",
                            )
                            .join(", ")}
                    </td>
                    <td>
                      <button
                        className="btn"
                        disabled={busy}
                        onClick={() => void remove(entry.name)}
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <form onSubmit={save}>
              <p>Submit new values or rotate existing names. Saved values are never displayed.</p>
              <label>
                KEY=VALUE assignments
                <textarea
                  className="textarea"
                  autoComplete="off"
                  spellCheck={false}
                  required
                  maxLength={60000}
                  value={assignments}
                  onChange={(event) => setAssignments(event.target.value)}
                />
              </label>
              <label>
                Approved HTTPS origin
                <input
                  className="input"
                  type="url"
                  required
                  value={origin}
                  onChange={(event) => setOrigin(event.target.value)}
                />
              </label>
              <label>
                Access
                <select
                  className="select"
                  value={kind}
                  onChange={(event) => setKind(event.target.value === "all" ? "all" : "provider")}
                >
                  <option value="provider">Selected provider destinations</option>
                  <option value="all">All authorized conversations</option>
                </select>
              </label>
              {kind === "provider" && (
                <>
                  {vault.destinations.length === 0 && (
                    <p>No active provider destinations are available.</p>
                  )}
                  {vault.destinations.map((destination) => (
                    <label key={destination.id}>
                      <input
                        type="checkbox"
                        className="checkbox"
                        checked={destinations.includes(destination.id)}
                        onChange={(event) =>
                          setDestinations((current) =>
                            event.target.checked
                              ? [...current, destination.id]
                              : current.filter((id) => id !== destination.id),
                          )
                        }
                      />
                      {destination.external_key}
                    </label>
                  ))}
                </>
              )}
              <button
                className="btn btn-primary"
                disabled={busy || (kind === "provider" && destinations.length === 0)}
              >
                Save secrets
              </button>
            </form>
          </>
        )}
      </div>
    </section>
  );
}
