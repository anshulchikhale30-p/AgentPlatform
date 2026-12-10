import { useState } from "react";
import { api, type Viewer } from "../lib/api";
import { Link, navigate } from "../lib/router";
import type { TenantView } from "../lib/types";
import { ErrorAlert, useAction } from "../lib/ui";

/** Start page: the tenants this person belongs to, platform admin, and registering a tenant. */
export function Home({ viewer, onChanged }: { viewer: Viewer; onChanged: () => Promise<void> }) {
  const [name, setName] = useState("");
  const action = useAction();

  const register = async (e: React.FormEvent) => {
    e.preventDefault();
    let id = "";
    const ok = await action.run(async () => {
      id = (await api<TenantView>("/tenants", { method: "POST", json: { name } })).id;
    });
    if (ok) {
      await onChanged();
      navigate(`/t/${id}`);
    }
  };

  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-semibold">Welcome, {viewer.name.split(" ")[0]}</h1>
      <div className="grid gap-4 sm:grid-cols-2">
        {viewer.isPlatformAdmin && (
          <Link to="/admin" className="card bg-base-100 shadow hover:shadow-md transition">
            <div className="card-body">
              <h2 className="card-title">Platform administration</h2>
              <p className="text-base-content/70">Tenants, capability grants and users.</p>
            </div>
          </Link>
        )}
        {viewer.memberships.map((m) => (
          <Link key={m.tenantId} to={`/t/${m.tenantId}`} className="card bg-base-100 shadow hover:shadow-md transition">
            <div className="card-body">
              <h2 className="card-title">{m.tenantName}</h2>
              <p className="text-base-content/70">Bots and members · you are {m.role}</p>
            </div>
          </Link>
        ))}
      </div>
      {!viewer.isPlatformAdmin && viewer.memberships.length === 0 && (
        <div className="alert">You don't belong to a tenant yet. Register your organization below, or ask its owner to add {viewer.email}.</div>
      )}
      <form onSubmit={register} className="card bg-base-100 shadow max-w-xl">
        <div className="card-body gap-3">
          <h2 className="card-title">Register a tenant</h2>
          <p className="text-sm text-base-content/70">A tenant is your organization. You become its owner and can create bots and add your team.</p>
          <div className="join w-full">
            <input className="input input-bordered join-item w-full" placeholder="Organization name" aria-label="Organization name" value={name} onChange={(e) => setName(e.target.value)} minLength={2} required />
            <button className="btn btn-primary join-item" disabled={action.busy}>Register</button>
          </div>
          <ErrorAlert error={action.error} />
        </div>
      </form>
    </div>
  );
}
