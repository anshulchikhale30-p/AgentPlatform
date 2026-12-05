"use client";

import { useEffect, useState, type FormEvent } from "react";
import { api, jsonRequest } from "../client.ts";

type Tenant = {
  id: string;
  name: string;
  schedule_override: boolean;
  attachments: boolean;
  voice_input: boolean;
  internet: boolean;
};

function GrantEditor({ tenant, reload }: { tenant: Tenant; reload: () => Promise<void> }) {
  const [grants, setGrants] = useState({
    scheduleOverride: tenant.schedule_override,
    attachments: tenant.attachments,
    voiceInput: tenant.voice_input,
    internet: tenant.internet,
  });
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setStatus("");
    try {
      await api("/api/v1/admin/tenants", jsonRequest("PUT", { tenantId: tenant.id, grants }));
      await reload();
      setStatus("Grants saved");
    } catch (cause) {
      setStatus(String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card bg-base-200" onSubmit={save}>
      <div className="card-body">
        <h2 className="card-title">{tenant.name}</h2>
        {(
          [
            ["scheduleOverride", "Schedule overrides"],
            ["attachments", "Attachments"],
            ["voiceInput", "Voice input"],
            ["internet", "Public internet"],
          ] as const
        ).map(([key, label]) => (
          <label key={key}>
            <input
              type="checkbox"
              className="checkbox"
              checked={grants[key]}
              onChange={(event) => setGrants({ ...grants, [key]: event.target.checked })}
            />
            {label}
          </label>
        ))}
        <button className="btn btn-primary" disabled={busy}>
          Save grants
        </button>
        {status && <p role="status">{status}</p>}
      </div>
    </form>
  );
}

export default function AdminPage() {
  const [tenants, setTenants] = useState<Tenant[] | null>(null);
  const [error, setError] = useState("");

  async function reload() {
    setTenants(await api<Tenant[]>("/api/v1/admin/tenants"));
  }

  useEffect(() => {
    const controller = new AbortController();
    void api<Tenant[]>("/api/v1/admin/tenants", { signal: controller.signal })
      .then(setTenants)
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(String(cause));
      });
    return () => controller.abort();
  }, []);

  return (
    <main className="card bg-base-100">
      <div className="card-body">
        <h1 className="card-title">Platform administration</h1>
        <a href="/">Tenant dashboard</a>
        {error && <p role="alert">{error}</p>}
        {tenants && (
          <>
            <a href="/admin/users">Users</a>
            {tenants.map((tenant) => (
              <GrantEditor key={tenant.id} tenant={tenant} reload={reload} />
            ))}
          </>
        )}
      </div>
    </main>
  );
}
