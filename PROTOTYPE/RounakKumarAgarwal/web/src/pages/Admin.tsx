import { useState } from "react";
import { api } from "../lib/api";
import { Link } from "../lib/router";
import type { Grants } from "../lib/types";
import { ErrorAlert, Loading, PageHeader, useAction, useLoad } from "../lib/ui";

interface AdminTenant {
  id: string;
  name: string;
  slug: string;
  grants: Grants;
  bots: number;
}

interface UserRow {
  email: string;
  name: string | null;
  registered_at: string | null;
  signed_in: boolean;
  memberships: { tenantName: string; role: string }[];
}

/** Platform administration: tenants with their capability grants, and the Users directory. */
export function Admin() {
  const [tab, setTab] = useState<"Tenants" | "Users">("Tenants");
  const tenants = useLoad(() => api<AdminTenant[]>("/admin/tenants"), []);
  return (
    <div>
      <PageHeader title="Platform administration" subtitle="Visible only to platform administrators." />
      <div role="tablist" className="tabs tabs-box mb-4 w-fit">
        {(["Tenants", "Users"] as const).map((t) => (
          <button key={t} role="tab" className={`tab ${tab === t ? "tab-active" : ""}`} onClick={() => setTab(t)}>{t}</button>
        ))}
      </div>
      <ErrorAlert error={tenants.error} />
      {!tenants.data ? <Loading /> : tab === "Tenants" ? <Tenants tenants={tenants.data} reload={tenants.reload} /> : <Users tenants={tenants.data} />}
    </div>
  );
}

const grantLabels: [keyof Grants, string][] = [
  ["attachments", "Attachments"],
  ["voiceInput", "Voice input"],
  ["internet", "Public internet"],
  ["scheduleOverrides", "Schedule overrides"],
];

function Tenants({ tenants, reload }: { tenants: AdminTenant[]; reload: () => Promise<void> }) {
  return (
    <div className="space-y-3 max-w-4xl">
      <p className="text-sm text-base-content/70">Grants decide which optional features a tenant may switch on for its bots. Revoking a grant switches it off on every bot of that tenant.</p>
      {tenants.map((t) => <TenantGrants key={t.id} tenant={t} reload={reload} />)}
    </div>
  );
}

function TenantGrants({ tenant, reload }: { tenant: AdminTenant; reload: () => Promise<void> }) {
  const [grants, setGrants] = useState<Grants>(tenant.grants);
  const [saved, setSaved] = useState(false);
  const action = useAction();
  const save = async () => {
    setSaved(false);
    const body = Object.fromEntries(grantLabels.map(([k]) => [k, Boolean(grants[k])]));
    if (await action.run(() => api(`/admin/tenants/${tenant.id}/grants`, { method: "PUT", json: body }))) {
      setSaved(true);
      await reload();
    }
  };
  return (
    <div className="card bg-base-100 shadow">
      <div className="card-body gap-3">
        <div className="flex flex-wrap justify-between gap-2">
          <h2 className="card-title"><Link to={`/t/${tenant.id}`} className="link link-hover">{tenant.name}</Link></h2>
          <span className="text-sm text-base-content/60">{tenant.bots} bot(s)</span>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          {grantLabels.map(([k, label]) => (
            <label key={k} className="label cursor-pointer gap-2">
              <input type="checkbox" className="checkbox checkbox-sm" checked={Boolean(grants[k])} onChange={(e) => setGrants({ ...grants, [k]: e.target.checked })} />
              <span>{label}</span>
            </label>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <button className="btn btn-sm" onClick={save} disabled={action.busy}>Save grants</button>
          {saved && <span className="text-sm text-success">Grants saved</span>}
        </div>
        <ErrorAlert error={action.error} />
      </div>
    </div>
  );
}

function Users({ tenants }: { tenants: AdminTenant[] }) {
  const [search, setSearch] = useState("");
  const [tenantId, setTenantId] = useState("");
  const [role, setRole] = useState("");
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState({ search: "", tenantId: "", role: "", page: 1 });
  const [copied, setCopied] = useState<string | null>(null);
  const pageSize = 25;
  const users = useLoad(
    () => api<{ total: number; rows: UserRow[] }>(`/admin/users?${new URLSearchParams({ ...query, page: String(query.page), pageSize: String(pageSize) })}`),
    [query],
  );
  const apply = (e?: React.FormEvent) => {
    e?.preventDefault();
    setPage(1);
    setQuery({ search, tenantId, role, page: 1 });
  };
  const goTo = (p: number) => {
    setPage(p);
    setQuery({ ...query, page: p });
  };
  const rows = users.data?.rows ?? [];
  const total = users.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  // Only the rows on screen: distinct, non-empty emails.
  const copyVisible = async () => {
    const emails = [...new Set(rows.map((r) => r.email).filter(Boolean))];
    await navigator.clipboard.writeText(emails.join(", "));
    setCopied(`Copied ${emails.length} email(s) from this page`);
  };
  return (
    <div className="space-y-3">
      <form onSubmit={apply} className="flex flex-wrap gap-2 items-end">
        <input className="input input-bordered flex-1 min-w-56" placeholder="Search name or email" aria-label="Search users" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="select select-bordered" aria-label="Tenant filter" value={tenantId} onChange={(e) => setTenantId(e.target.value)}>
          <option value="">All tenants</option>
          {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <select className="select select-bordered" aria-label="Role filter" value={role} onChange={(e) => setRole(e.target.value)}>
          <option value="">All roles</option>
          <option value="owner">owner</option>
          <option value="admin">admin</option>
          <option value="member">member</option>
        </select>
        <button className="btn">Apply filters</button>
      </form>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm text-base-content/70">
          {total === 0 ? "No users" : `Showing ${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total)} of ${total}`}
        </span>
        <div className="flex items-center gap-2">
          {copied && <span className="text-sm text-success">{copied}</span>}
          <button className="btn btn-sm" onClick={copyVisible} disabled={rows.length === 0}>Copy visible emails</button>
        </div>
      </div>
      <ErrorAlert error={users.error} />
      <div className="overflow-x-auto bg-base-100 rounded-box shadow">
        <table className="table">
          <thead><tr><th>Name</th><th>Email</th><th>Tenants and roles</th><th>Registered</th><th>Status</th></tr></thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.email}>
                <td>{u.name ?? "—"}</td>
                <td className="break-all">{u.email}</td>
                <td className="text-sm">{u.memberships.length ? u.memberships.map((m) => `${m.tenantName} (${m.role})`).join(", ") : "—"}</td>
                <td className="text-sm">{u.registered_at ? new Date(u.registered_at).toLocaleDateString() : "—"}</td>
                <td><span className={`badge badge-sm ${u.signed_in ? "badge-success" : "badge-ghost"}`}>{u.signed_in ? "signed in" : "invited"}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="join">
        <button className="btn btn-sm join-item" disabled={page <= 1} onClick={() => goTo(page - 1)}>«</button>
        <span className="btn btn-sm join-item pointer-events-none">Page {page} of {pages}</span>
        <button className="btn btn-sm join-item" disabled={page >= pages} onClick={() => goTo(page + 1)}>»</button>
      </div>
    </div>
  );
}
