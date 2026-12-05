"use client";

import { useEffect, useState, type FormEvent } from "react";
import { api } from "../../client.ts";

type Directory = {
  total: number;
  page: number;
  pageSize: number;
  rows: {
    id: string;
    name: string;
    email: string;
    email_verified: boolean;
    created_at: string;
    platform_admin: boolean;
    tenants: { id: string; name: string; role: string }[];
  }[];
};

export default function UsersPage() {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const [tenantId, setTenantId] = useState("");
  const [tenantFilter, setTenantFilter] = useState("");
  const [page, setPage] = useState(1);
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ search: filter, page: String(page), pageSize: "25" });
    if (tenantFilter) query.set("tenantId", tenantFilter);
    setDirectory(null);
    setError("");
    setNotice("");
    void api<Directory>("/api/v1/admin/users?" + query, { signal: controller.signal })
      .then(setDirectory)
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(String(cause));
      });
    return () => controller.abort();
  }, [filter, tenantFilter, page]);

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setFilter(search);
    setTenantFilter(tenantId);
  }

  async function copyEmails() {
    if (!directory) return;
    const visible = [...new Set(directory.rows.map((row) => row.email).filter(Boolean))];
    try {
      await navigator.clipboard.writeText(visible.join("\n"));
      setNotice(`Copied ${visible.length} visible email addresses`);
    } catch {
      setNotice("Clipboard access failed");
    }
  }

  return (
    <main className="card bg-base-100">
      <div className="card-body">
        <h1 className="card-title">Users</h1>
        <a href="/admin">Platform administration</a>
        <form onSubmit={apply}>
          <label>
            Search name or email
            <input
              className="input"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <label>
            Tenant ID (optional)
            <input
              className="input"
              value={tenantId}
              onChange={(event) => setTenantId(event.target.value)}
            />
          </label>
          <button className="btn">Apply filters</button>
        </form>
        {error && <p role="alert">{error}</p>}
        {directory && (
          <>
            <p>{directory.total} matching users</p>
            <button
              className="btn btn-primary"
              disabled={directory.rows.length === 0}
              onClick={() => void copyEmails()}
            >
              Copy visible emails
            </button>
            {notice && <p role="status">{notice}</p>}
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Email</th>
                  <th>Tenants and roles</th>
                  <th>Registered</th>
                  <th>Verification</th>
                </tr>
              </thead>
              <tbody>
                {directory.rows.map((row) => (
                  <tr key={row.id}>
                    <td>{row.name}</td>
                    <td>{row.email}</td>
                    <td>
                      {row.platform_admin && <div>Platform administrator</div>}
                      {row.tenants.map((tenant) => (
                        <div key={tenant.id}>
                          {tenant.name} ({tenant.role})
                        </div>
                      ))}
                    </td>
                    <td>{new Date(row.created_at).toLocaleDateString()}</td>
                    <td>{row.email_verified ? "Verified" : "Unverified"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <button className="btn" disabled={page === 1} onClick={() => setPage(page - 1)}>
              Previous
            </button>
            <button
              className="btn"
              disabled={page * directory.pageSize >= directory.total}
              onClick={() => setPage(page + 1)}
            >
              Next
            </button>
          </>
        )}
      </div>
    </main>
  );
}
