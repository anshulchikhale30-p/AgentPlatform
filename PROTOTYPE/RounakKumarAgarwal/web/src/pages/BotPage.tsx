import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { Link } from "../lib/router";
import { canEdit, type BotView, type Grants } from "../lib/types";
import { ErrorAlert, Loading, PageHeader, useAction, useLoad } from "../lib/ui";
import { ChatView } from "./ChatView";

const tabs = ["Chat", "Settings", "Channels", "Context", "Secrets", "Requests"] as const;
type Tab = (typeof tabs)[number];

/** One bot: chat with it, and (admins) manage its settings, channels and shared context. */
export function BotPage({ botId }: { botId: string }) {
  const view = useLoad(() => api<BotView>(`/bots/${botId}`), [botId]);
  const [tab, setTab] = useState<Tab>("Chat");
  if (view.error) return <ErrorAlert error={view.error} />;
  if (!view.data) return <Loading />;
  const v = view.data;
  return (
    <div>
      <PageHeader
        title={v.bot.name}
        subtitle={<><Link to={`/t/${v.tenant.id}`} className="link">{v.tenant.name}</Link> · you are {v.role}</>}
      />
      <div role="tablist" className="tabs tabs-box mb-4 w-fit flex-wrap">
        {tabs.filter((t) => t !== "Secrets" || canEdit(v.role)).map((t) => (
          <button key={t} role="tab" className={`tab ${tab === t ? "tab-active" : ""}`} onClick={() => setTab(t)}>{t}</button>
        ))}
      </div>
      {tab === "Chat" && <ChatView botId={botId} />}
      {tab === "Settings" && <Settings view={v} reload={view.reload} />}
      {tab === "Channels" && <Channels view={v} reload={view.reload} />}
      {tab === "Context" && <Context view={v} reload={view.reload} />}
      {tab === "Secrets" && <Secrets view={v} />}
      {tab === "Requests" && <Requests view={v} />}
    </div>
  );
}

function Settings({ view, reload }: { view: BotView; reload: () => Promise<void> }) {
  const editable = canEdit(view.role);
  const [form, setForm] = useState(view.bot);
  const [saved, setSaved] = useState(false);
  const action = useAction();
  useEffect(() => setForm(view.bot), [view.bot]);
  const g: Grants = view.tenant.grants;
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaved(false);
    const { name, systemInstructions, timezone, requireMention, attachmentsEnabled, voiceInputEnabled, internetAccess } = form;
    if (await action.run(() => api(`/bots/${view.bot.id}`, { method: "PATCH", json: { name, systemInstructions: systemInstructions || null, timezone, requireMention, attachmentsEnabled, voiceInputEnabled, internetAccess } }))) {
      setSaved(true);
      await reload();
    }
  };
  const toggle = (field: "requireMention" | "attachmentsEnabled" | "voiceInputEnabled" | "internetAccess", label: string, granted = true, note?: string) => (
    <label className="label cursor-pointer justify-start gap-3">
      <input type="checkbox" className="toggle toggle-sm" checked={form[field]} disabled={!editable || (!granted && !form[field])} onChange={(e) => setForm({ ...form, [field]: e.target.checked })} />
      <span>{label}</span>
      {!granted && <span className="badge badge-ghost badge-sm">not granted to this tenant</span>}
      {note && <span className="text-xs text-base-content/50">{note}</span>}
    </label>
  );
  return (
    <form onSubmit={save} className="card bg-base-100 shadow max-w-3xl">
      <div className="card-body gap-4">
        {!editable && <div className="alert text-sm">Members can view settings; owners and admins can change them.</div>}
        <label className="form-control">
          <span className="label-text mb-1">Name</span>
          <input className="input input-bordered w-full" value={form.name} disabled={!editable} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </label>
        <label className="form-control">
          <span className="label-text mb-1">Bot instructions</span>
          <textarea className="textarea textarea-bordered w-full h-48 font-mono text-sm" value={form.systemInstructions ?? ""} disabled={!editable} onChange={(e) => setForm({ ...form, systemInstructions: e.target.value })}
            placeholder="Who the bot serves, what it may answer, how to hand questions to the team, and what to keep as shared context." />
        </label>
        <label className="form-control max-w-xs">
          <span className="label-text mb-1">Timezone (IANA)</span>
          <input className="input input-bordered" value={form.timezone} disabled={!editable} onChange={(e) => setForm({ ...form, timezone: e.target.value })} />
        </label>
        <div className="flex flex-col">
          {toggle("requireMention", "Require a mention in group channels", true, "Off: the bot answers untagged questions and ignores chit-chat")}
          {toggle("attachmentsEnabled", "Allow attachments", Boolean(g.attachments))}
          {toggle("voiceInputEnabled", "Allow voice input", Boolean(g.voiceInput))}
          {toggle("internetAccess", "Allow public internet", Boolean(g.internet))}
        </div>
        <ErrorAlert error={action.error} />
        {saved && <div className="alert alert-success text-sm">Saved.</div>}
        {editable && <div><button className="btn btn-primary" disabled={action.busy}>Save settings</button></div>}
      </div>
    </form>
  );
}

function Channels({ view, reload }: { view: BotView; reload: () => Promise<void> }) {
  const editable = canEdit(view.role);
  const [externalId, setExternalId] = useState("");
  const [role, setRole] = useState<"provider" | "member">("provider");
  const [label, setLabel] = useState("");
  const action = useAction();
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (await action.run(() => api(`/bots/${view.bot.id}/destinations`, { method: "POST", json: { externalId: externalId.trim(), role, label: label || undefined } }))) {
      setExternalId("");
      setLabel("");
      await reload();
    }
  };
  const remove = async (id: string) => (await action.run(() => api(`/bots/${view.bot.id}/destinations/${id}`, { method: "DELETE" }))) && reload();
  const setStatus = async (id: string, status: "active" | "revoked") => (await action.run(() => api(`/bots/${view.bot.id}/connections/${id}/status`, { method: "POST", json: { status } }))) && reload();
  return (
    <div className="space-y-6 max-w-4xl">
      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Connections</h2>
        <p className="text-sm text-base-content/70">The platform identities this bot speaks through. Discord and WhatsApp identities come from the deployment's adapter credentials; web chat is built in.</p>
        <div className="overflow-x-auto bg-base-100 rounded-box shadow">
          <table className="table">
            <thead><tr><th>Platform</th><th>Identity</th><th>Status</th>{editable && <th />}</tr></thead>
            <tbody>
              {view.connections.map((c) => (
                <tr key={c.id}>
                  <td>{c.platform}</td>
                  <td className="font-mono text-xs break-all">{c.externalIdentity}</td>
                  <td><span className={`badge ${c.status === "active" ? "badge-success" : "badge-ghost"}`}>{c.status}</span></td>
                  {editable && (
                    <td className="text-right">
                      {c.status === "active"
                        ? <button className="btn btn-ghost btn-xs" onClick={() => setStatus(c.id, "revoked")}>Revoke</button>
                        : <button className="btn btn-ghost btn-xs" onClick={() => setStatus(c.id, "active")}>Reactivate</button>}
                    </td>
                  )}
                </tr>
              ))}
              {view.connections.length === 0 && <tr><td colSpan={4} className="text-base-content/60">No connections yet. Web chat creates one on first use.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Linked channels</h2>
        <p className="text-sm text-base-content/70">A <b>provider</b> channel is where the bot hands questions to your team (a team channel, or a staff member's direct chat). The bot must already be allowed in that channel on the platform.</p>
        <div className="overflow-x-auto bg-base-100 rounded-box shadow">
          <table className="table">
            <thead><tr><th>Channel</th><th>Label</th><th>Role</th>{editable && <th />}</tr></thead>
            <tbody>
              {view.destinations.map((d) => (
                <tr key={d.id}>
                  <td className="font-mono text-xs break-all">{d.externalId}</td>
                  <td>{d.label ?? ""}</td>
                  <td><span className="badge badge-ghost">{d.role}</span></td>
                  {editable && <td className="text-right"><button className="btn btn-ghost btn-xs" onClick={() => remove(d.id)}>Unlink</button></td>}
                </tr>
              ))}
              {view.destinations.length === 0 && <tr><td colSpan={4} className="text-base-content/60">No linked channels. Without a provider channel the bot says it cannot reach the team.</td></tr>}
            </tbody>
          </table>
        </div>
        {editable && (
          <form onSubmit={add} className="flex flex-wrap gap-2">
            <input className="input input-bordered flex-1 min-w-64 font-mono text-sm" placeholder="discord:<server id>:<channel id>" aria-label="Channel id" value={externalId} onChange={(e) => setExternalId(e.target.value)} required />
            <input className="input input-bordered w-40" placeholder="Label" aria-label="Label" value={label} onChange={(e) => setLabel(e.target.value)} />
            <select className="select select-bordered" aria-label="Channel role" value={role} onChange={(e) => setRole(e.target.value as "provider" | "member")}>
              <option value="provider">provider (team)</option>
              <option value="member">member</option>
            </select>
            <button className="btn" disabled={action.busy}>Link channel</button>
          </form>
        )}
        <ErrorAlert error={action.error} />
      </section>
    </div>
  );
}

function Context({ view, reload }: { view: BotView; reload: () => Promise<void> }) {
  const editable = canEdit(view.role);
  const [content, setContent] = useState("");
  const action = useAction();
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (await action.run(() => api(`/bots/${view.bot.id}/context`, { method: "POST", json: { content } }))) {
      setContent("");
      await reload();
    }
  };
  const retire = async (id: string) => (await action.run(() => api(`/bots/${view.bot.id}/context/${id}`, { method: "DELETE" }))) && reload();
  return (
    <div className="space-y-4 max-w-4xl">
      <p className="text-sm text-base-content/70">
        Shared context is what the bot may use in every conversation. Your team adds it in the provider channel, or you add it here.
        What people say in their own conversations stays there and is never shown here.
      </p>
      {editable && (
        <form onSubmit={add} className="space-y-2">
          <textarea className="textarea textarea-bordered w-full" placeholder="e.g. The office is closed on 25 December." aria-label="New shared context" value={content} onChange={(e) => setContent(e.target.value)} minLength={3} required />
          <button className="btn btn-primary btn-sm" disabled={action.busy}>Add shared context</button>
        </form>
      )}
      <ErrorAlert error={action.error} />
      <ul className="space-y-2">
        {view.sharedContext.map((c) => (
          <li key={c.id} className="bg-base-100 rounded-box shadow p-3 flex gap-3 items-start">
            <p className="flex-1 whitespace-pre-wrap">{c.content}</p>
            <span className="text-xs text-base-content/50 whitespace-nowrap">{new Date(c.createdAt).toLocaleDateString()}</span>
            {editable && <button className="btn btn-ghost btn-xs" onClick={() => retire(c.id)}>Retire</button>}
          </li>
        ))}
        {view.sharedContext.length === 0 && <li className="text-base-content/60">No shared context yet.</li>}
      </ul>
    </div>
  );
}

function Requests({ view }: { view: BotView }) {
  return (
    <div className="overflow-x-auto bg-base-100 rounded-box shadow max-w-5xl">
      <table className="table">
        <thead><tr><th>Ref</th><th>Question</th><th>Status</th><th>Team answer</th></tr></thead>
        <tbody>
          {view.requests.map((r) => (
            <tr key={r.id}>
              <td className="font-mono text-xs">#{r.id.slice(0, 6).toUpperCase()}</td>
              <td>{r.summary}</td>
              <td><span className="badge badge-ghost">{r.status}</span></td>
              <td className="text-sm">{r.response ?? ""}</td>
            </tr>
          ))}
          {view.requests.length === 0 && <tr><td colSpan={4} className="text-base-content/60">No questions handed to the team yet.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

interface SecretRow {
  id: string;
  name: string;
  destinationIds: string[] | null;
  updatedAt: string;
}

function Secrets({ view }: { view: BotView }) {
  const secrets = useLoad(() => api<SecretRow[]>(`/bots/${view.bot.id}/secrets`), [view.bot.id]);
  const [text, setText] = useState("");
  const [everywhere, setEverywhere] = useState(true);
  const [chosen, setChosen] = useState<string[]>([]);
  const [saved, setSaved] = useState<string | null>(null);
  const action = useAction();
  const label = (id: string) => {
    const d = view.destinations.find((x) => x.id === id);
    return d ? d.label ?? d.externalId : "removed channel";
  };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaved(null);
    let n = 0;
    const ok = await action.run(async () => {
      n = (await api<{ saved: number }>(`/bots/${view.bot.id}/secrets`, { method: "POST", json: { assignments: text, destinationIds: everywhere ? null : chosen } })).saved;
    });
    if (ok) {
      setText("");
      setSaved(`Saved ${n} secret(s). Values are never shown again.`);
      await secrets.reload();
    }
  };
  const remove = async (id: string) => (await action.run(() => api(`/bots/${view.bot.id}/secrets/${id}`, { method: "DELETE" }))) && secrets.reload();
  return (
    <div className="space-y-4 max-w-4xl">
      <p className="text-sm text-base-content/70">
        Secrets for APIs this bot may call (for example an API key named in the bot's instructions). They are encrypted, write-only and
        never shown to anyone or to the AI; the trusted request executor that will use them is not built yet.
      </p>
      <div className="overflow-x-auto bg-base-100 rounded-box shadow">
        <table className="table">
          <thead><tr><th>Name</th><th>Value</th><th>Usable in</th><th>Updated</th><th /></tr></thead>
          <tbody>
            {(secrets.data ?? []).map((s) => (
              <tr key={s.id}>
                <td className="font-mono text-sm">{s.name}</td>
                <td className="font-mono">••••••••</td>
                <td className="text-sm">{s.destinationIds ? s.destinationIds.map(label).join(", ") : "all conversations"}</td>
                <td className="text-sm">{new Date(s.updatedAt).toLocaleString()}</td>
                <td className="text-right"><button className="btn btn-ghost btn-xs" onClick={() => remove(s.id)}>Remove</button></td>
              </tr>
            ))}
            {secrets.data?.length === 0 && <tr><td colSpan={5} className="text-base-content/60">No secrets.</td></tr>}
          </tbody>
        </table>
      </div>
      <form onSubmit={save} className="card bg-base-100 shadow">
        <div className="card-body gap-3">
          <h3 className="font-semibold">Add or rotate secrets</h3>
          <textarea className="textarea textarea-bordered font-mono text-sm h-28" placeholder={"WEATHER_API_KEY=...\nBOOKING_TOKEN=..."} aria-label="KEY=VALUE assignments" value={text} onChange={(e) => setText(e.target.value)} required autoComplete="off" spellCheck={false} />
          <label className="label cursor-pointer justify-start gap-2">
            <input type="checkbox" className="checkbox checkbox-sm" checked={everywhere} onChange={(e) => setEverywhere(e.target.checked)} />
            <span>Usable in all conversations</span>
          </label>
          {!everywhere && (
            <div className="flex flex-wrap gap-3">
              {view.destinations.length === 0 && <span className="text-sm text-base-content/60">Link a channel first.</span>}
              {view.destinations.map((d) => (
                <label key={d.id} className="label cursor-pointer gap-2">
                  <input type="checkbox" className="checkbox checkbox-sm" checked={chosen.includes(d.id)} onChange={(e) => setChosen(e.target.checked ? [...chosen, d.id] : chosen.filter((x) => x !== d.id))} />
                  <span className="text-sm">{d.label ?? d.externalId}</span>
                </label>
              ))}
            </div>
          )}
          <div><button className="btn btn-primary btn-sm" disabled={action.busy}>Save secrets</button></div>
          {saved && <div className="alert alert-success text-sm">{saved}</div>}
          <ErrorAlert error={action.error ?? secrets.error} />
        </div>
      </form>
    </div>
  );
}
