// The built-in Chat view: talks to the bot through the Chat SDK Web adapter (/eve/v1/web),
// the same EVE channel as Discord and WhatsApp. History comes from the saved conversation,
// so answers that arrive later (e.g. from the team) show up after a refresh.
import { useChat } from "@chat-adapter/web/react";
import type { UIMessage } from "ai";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import type { ChatSummary, TranscriptMessage } from "../lib/types";
import { ErrorAlert, useLoad } from "../lib/ui";

const newKey = (botId: string) => `${botId}.${crypto.randomUUID().replaceAll("-", "")}`;

export function ChatView({ botId }: { botId: string }) {
  const chats = useLoad(() => api<ChatSummary[]>(`/bots/${botId}/chats`), [botId]);
  const [key, setKey] = useState(() => newKey(botId));
  const [initial, setInitial] = useState<UIMessage[] | null>([]);

  const open = async (conversationKey: string) => {
    setInitial(null);
    setKey(conversationKey);
    const rows = await api<TranscriptMessage[]>(`/bots/${botId}/chats/${conversationKey}`);
    setInitial(rows.map((m) => ({ id: m.id, role: m.role === "agent" ? "assistant" : "user", parts: [{ type: "text", text: m.text }] })));
  };
  const startNew = () => {
    setKey(newKey(botId));
    setInitial([]);
  };

  return (
    <div className="grid gap-4 md:grid-cols-[14rem_1fr]">
      <aside className="bg-base-100 rounded-box shadow p-2 h-fit">
        <button className="btn btn-primary btn-sm w-full mb-2" onClick={startNew}>New chat</button>
        <ul className="menu menu-sm p-0">
          {(chats.data ?? []).map((c) => (
            <li key={c.id}>
              <button className={c.conversationKey === key ? "menu-active" : ""} onClick={() => open(c.conversationKey)}>
                <span className="truncate">{c.title ?? "New conversation"}</span>
              </button>
            </li>
          ))}
        </ul>
      </aside>
      {initial === null ? (
        <div className="bg-base-100 rounded-box shadow p-6"><span className="loading loading-spinner" /></div>
      ) : (
        <Conversation key={key} threadId={key} initial={initial} onSent={() => void chats.reload()} onRefresh={() => open(key)} />
      )}
    </div>
  );
}

function Conversation({ threadId, initial, onSent, onRefresh }: { threadId: string; initial: UIMessage[]; onSent: () => void; onRefresh: () => void }) {
  const { messages, sendMessage, status, stop, error } = useChat({ api: "/eve/v1/web", threadId, messages: initial });
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages]);
  const busy = status === "submitted" || status === "streaming";
  // A new message interrupts any reply being read aloud.
  useEffect(() => {
    if (busy && typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
  }, [busy]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = text.trim();
    if (!value || busy) return;
    setText("");
    await sendMessage({ text: value });
    onSent();
  };

  return (
    <section className="bg-base-100 rounded-box shadow flex flex-col h-[70vh] min-h-96" aria-label="Chat">
      <div className="flex items-center justify-between px-4 py-2 border-b border-base-200">
        <span className="text-sm text-base-content/60">Web chat · same bot, context and rules as on Discord and WhatsApp</span>
        <button className="btn btn-ghost btn-xs" onClick={onRefresh} title="Load answers that arrived later">Refresh</button>
      </div>
      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {messages.length === 0 && <p className="text-base-content/60 text-center mt-10">Ask the bot something.</p>}
        {messages.map((m) => (
          <div key={m.id} className={`chat ${m.role === "user" ? "chat-end" : "chat-start"}`}>
            <div className={`chat-bubble whitespace-pre-wrap ${m.role === "user" ? "chat-bubble-primary" : ""}`}>
              {m.parts.map((p, i) => (p.type === "text" ? <span key={i}>{p.text}</span> : null))}
            </div>
            {m.role === "assistant" && <Speak text={m.parts.map((p) => (p.type === "text" ? p.text : "")).join("")} />}
          </div>
        ))}
        {status === "submitted" && <div className="chat chat-start"><div className="chat-bubble"><span className="loading loading-dots loading-sm" /></div></div>}
        <div ref={end} />
      </div>
      <ErrorAlert error={error ? error.message : null} />
      <form onSubmit={submit} className="p-3 border-t border-base-200 flex gap-2">
        <input className="input input-bordered flex-1" placeholder="Type a message" aria-label="Message" value={text} onChange={(e) => setText(e.target.value)} />
        {busy ? <button type="button" className="btn" onClick={stop}>Stop</button> : <button className="btn btn-primary" disabled={!text.trim()}>Send</button>}
      </form>
    </section>
  );
}

/** Read a reply aloud with the browser's own speech synthesis (text stays on this device). */
function Speak({ text }: { text: string }) {
  const [speaking, setSpeaking] = useState(false);
  if (typeof speechSynthesis === "undefined" || !text) return null;
  const toggle = () => {
    speechSynthesis.cancel();
    if (speaking) return setSpeaking(false);
    const u = new SpeechSynthesisUtterance(text);
    u.onend = u.onerror = () => setSpeaking(false);
    setSpeaking(true);
    speechSynthesis.speak(u);
  };
  return (
    <div className="chat-footer">
      <button className="btn btn-ghost btn-xs" onClick={toggle} title="Spoken by your browser's built-in voice">
        {speaking ? "Stop" : "Listen"}
      </button>
    </div>
  );
}
