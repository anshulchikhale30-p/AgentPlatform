import { useState } from "react";
import { api } from "../lib/api";
import { Link, navigate } from "../lib/router";
import { canEdit, type Bot, type Member, type Role, type TenantView } from "../lib/types";
import { ErrorAlert, Loading, PageHeader, useAction, useLoad } from "../lib/ui";

/** A tenant's bots and members. */
export function Tenant({ tenantId }: { tenantId: string }) {
  const tenant = useLoad(() => api<TenantView>(`/tenants/${tenantId}`), [tenantId]);
  const members = useLoad(() => api<Member[]>(`/tenants/${tenantId}/members`), [tenantId]);
  if (tenant.error) return <ErrorAlert error={tenant.error} />;
  if (!tenant.data) return <Loading />;
  const t = tenant.data;
  return (
    <div className="space-y-8">
      <PageHeader title={t.name} subtitle={`You are ${t.role} of this tenant.`} />
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Bots</h2>
        {t.bots.length === 0 && <p className="text-base-content/70">No bots yet.</p>}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {t.bots.map((b) => (
            <Link key={b.id} to={`/b/${b.id}`} className="card bg-base-100 shadow hover:shadow-md transition">
              <div className="card-body">
                <h3 className="card-title">{b.name}</h3>
                <p className="text-sm text-base-content/70 line-clamp-2">{b.systemInstructions || "No instructions yet."}</p>
              </div>
            </Link>
          ))}
        </div>
        {canEdit(t.role) && <CreateBot tenantId={tenantId} />}
      </section>
      <Members tenantId={tenantId} role={t.role} members={members.data ?? []} reload={members.reload} error={members.error} />
    </div>
  );
}

function CreateBot({ tenantId }: { tenantId: string }) {
  const [name, setName] = useState("");
  const action = useAction();
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    let id = "";
    if (await action.run(async () => (id = (await api<Bot>(`/tenants/${tenantId}/bots`, { method: "POST", json: { name } })).id))) navigate(`/b/${id}`);
  };
  return (
    <form onSubmit={create} className="join max-w-md w-full">
      <input className="input input-bordered join-item w-full" placeholder="New bot name" aria-label="New bot name" value={name} onChange={(e) => setName(e.target.value)} minLength={2} required />
      <button className="btn btn-primary join-item" disabled={action.busy}>Create bot</button>
      <ErrorAlert error={action.error} />
    </form>
  );
}

function Members({ tenantId, role, members, reload, error }: { tenantId: string; role: Role; members: Member[]; reload: () => Promise<void>; error: string | null }) {
  const [email, setEmail] = useState("");
  const [newRole, setNewRole] = useState<Role>("member");
  const action = useAction();
  const owner = role === "owner";
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (await action.run(() => api(`/tenants/${tenantId}/members`, { method: "POST", json: { email, role: newRole } }))) {
      setEmail("");
      await reload();
    }
  };
  const remove = async (m: Member) => {
    if (await action.run(() => api(`/tenants/${tenantId}/members/${m.id}`, { method: "DELETE" }))) await reload();
  };
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Members</h2>
      <p className="text-sm text-base-content/70">Owners manage members; admins manage bots; members can view and chat.</p>
      <ErrorAlert error={error} />
      <div className="overflow-x-auto bg-base-100 rounded-box shadow">
        <table className="table">
          <thead><tr><th>Email</th><th>Role</th>{owner && <th />}</tr></thead>
          <tbody>
            {members.map((m) => (
              <tr key={m.id}>
                <td className="break-all">{m.email}</td>
                <td><span className="badge badge-ghost">{m.role}</span></td>
                {owner && <td className="text-right"><button className="btn btn-ghost btn-xs" onClick={() => remove(m)}>Remove</button></td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {owner && (
        <form onSubmit={add} className="flex flex-wrap gap-2">
          <input className="input input-bordered flex-1 min-w-56" type="email" placeholder="person@example.com" aria-label="Member email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          <select className="select select-bordered" aria-label="Role" value={newRole} onChange={(e) => setNewRole(e.target.value as Role)}>
            <option value="member">member</option>
            <option value="admin">admin</option>
            <option value="owner">owner</option>
          </select>
          <button className="btn" disabled={action.busy}>Add member</button>
        </form>
      )}
      <ErrorAlert error={action.error} />
    </section>
  );
}
