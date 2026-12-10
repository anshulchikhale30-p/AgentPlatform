"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, jsonRequest } from "./client.ts";

export type ChatConversation = { id: string; externalThread: string };

type HistoryMessage = {
  messageId: string;
  direction: string;
  eventTime: string;
  body: string;
};

type ChatMessage = { id: string; role: "user" | "assistant"; text: string };

type Disclosure = {
  provider: string;
  processingLocation: string;
  languages: string[];
  rawAudioRetention: string;
};

type StreamEvent = { type?: string; delta?: unknown; errorText?: unknown };

/** Derive the browser client id from a canonical web thread `web:<principal>:<client>`. */
export function conversationClientId(thread: string): string {
  const parts = thread.split(":");
  return parts.length >= 3 ? parts.slice(2).join(":") : thread;
}

function newId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "id-" + Date.now().toString(36);
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the recording"));
    reader.readAsDataURL(blob);
  });
}

function preferredAudioType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  return ["audio/webm;codecs=opus", "audio/webm", "audio/ogg", "audio/mp4"].find((type) =>
    MediaRecorder.isTypeSupported(type),
  );
}

/**
 * Authenticated browser chat for one logical bot. Sending goes through the
 * same-origin EVE bridge and renders AI-SDK SSE deltas; the conversation
 * selector is derived from canonical `web:<principal>:<client>` threads so
 * each signed-in user keeps a distinct thread. Voice input is a separate
 * server-side transcription call and replies can be read aloud by the browser.
 */
export function BotChat({
  tenantId,
  botId,
  botName,
  conversations,
  activeWeb,
  reload,
}: {
  tenantId: string;
  botId: string;
  botName: string;
  conversations: readonly ChatConversation[];
  activeWeb: boolean;
  reload: () => Promise<void>;
}) {
  const [clientId, setClientId] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [tts, setTts] = useState(false);
  const [disclosure, setDisclosure] = useState<Disclosure | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const query = new URLSearchParams({ tenantId, botId }).toString();

  const webConversations = conversations.filter((row) => row.externalThread.startsWith("web:"));
  const clientIds = webConversations.map((row) => conversationClientId(row.externalThread));
  const firstClientId = clientIds[0] ?? "";
  const options = clientId && !clientIds.includes(clientId) ? [...clientIds, clientId] : clientIds;
  const selected =
    webConversations.find((row) => conversationClientId(row.externalThread) === clientId) ?? null;
  const selectedId = selected?.id ?? "";

  useEffect(() => {
    if (!clientId && firstClientId) setClientId(firstClientId);
  }, [clientId, firstClientId]);

  useEffect(() => {
    const controller = new AbortController();
    void api<Disclosure>(`/api/v1/bots/${botId}/voice?${query}`, { signal: controller.signal })
      .then(setDisclosure)
      .catch(() => setDisclosure(null));
    return () => controller.abort();
  }, [botId, query]);

  useEffect(() => {
    if (!clientId || !selectedId) {
      setMessages([]);
      return;
    }
    const controller = new AbortController();
    void api<{ messages: HistoryMessage[] }>(
      `/api/v1/bots/${botId}/conversations/${selectedId}/messages?${query}&limit=100`,
      { signal: controller.signal },
    )
      .then((page) => {
        const restored = page.messages
          .slice()
          .sort((a, b) => a.eventTime.localeCompare(b.eventTime))
          .filter((row) => row.body.trim().length > 0)
          .map((row) => ({
            id: row.messageId,
            role: row.direction === "incoming" ? ("user" as const) : ("assistant" as const),
            text: row.body,
          }));
        setMessages(restored);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(
            cause instanceof Error ? cause.message : "Could not load conversation history",
          );
        }
      });
    return () => controller.abort();
  }, [clientId, selectedId, botId, query]);

  useEffect(() => {
    return () => {
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
      recorderRef.current?.stream.getTracks().forEach((track) => track.stop());
    };
  }, []);

  function speak(text: string) {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
  }

  function toggleTts(next: boolean) {
    setTts(next);
    if (!next && typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }

  function startConversation() {
    setClientId(newId());
    setMessages([]);
    setError("");
  }

  async function startRecording() {
    setError("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("This browser does not expose a microphone.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = preferredAudioType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
        void transcribe(blob);
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Microphone access was denied.");
    }
  }

  function stopRecording() {
    recorderRef.current?.stop();
    recorderRef.current = null;
    setRecording(false);
  }

  async function transcribe(blob: Blob) {
    setTranscribing(true);
    setError("");
    try {
      if (blob.size === 0) throw new Error("The recording was empty.");
      const audioBase64 = await blobToBase64(blob);
      const result = await api<{ text: string; source: string }>(
        `/api/v1/bots/${botId}/voice?${query}`,
        jsonRequest("POST", { audioBase64, mimeType: blob.type || "audio/webm" }),
      );
      setInput((current) => (current.trim() ? current.trim() + " " + result.text : result.text));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not transcribe the recording.");
    } finally {
      setTranscribing(false);
    }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = input.trim();
    if (!text || busy || !clientId || !activeWeb) return;
    const userMessage: ChatMessage = { id: newId(), role: "user", text };
    const assistantId = newId();
    setBusy(true);
    setError("");
    setInput("");
    setMessages((current) => [
      ...current,
      userMessage,
      { id: assistantId, role: "assistant", text: "" },
    ]);
    try {
      const response = await fetch(
        `/api/v1/bots/${botId}/chat?${query}`,
        jsonRequest("POST", {
          id: clientId,
          messages: [{ id: userMessage.id, role: "user", parts: [{ type: "text", text }] }],
        }),
      );
      if (!response.ok || !response.body) {
        let detail = "";
        try {
          const payload = (await response.json()) as { error?: unknown };
          if (typeof payload.error === "string") detail = ": " + payload.error;
        } catch {
          // non-JSON error body
        }
        throw new Error("Chat failed (" + response.status + ")" + detail);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let answer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf("\n");
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          let streamEvent: StreamEvent;
          try {
            streamEvent = JSON.parse(payload) as StreamEvent;
          } catch {
            continue;
          }
          if (streamEvent.type === "text-delta" && typeof streamEvent.delta === "string") {
            answer += streamEvent.delta;
            setMessages((current) =>
              current.map((message) =>
                message.id === assistantId ? { ...message, text: answer } : message,
              ),
            );
          } else if (streamEvent.type === "error") {
            throw new Error(
              typeof streamEvent.errorText === "string"
                ? streamEvent.errorText
                : "The agent reported an error.",
            );
          }
        }
      }
      if (!answer.trim()) throw new Error("The agent did not return a reply.");
      if (tts) speak(answer);
      try {
        await reload();
      } catch {
        // The conversation list refresh is best effort; the turn is already persisted.
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Chat failed.";
      setError(message);
      setMessages((current) =>
        current.filter((row) => row.id !== assistantId || row.text.trim().length > 0),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card bg-base-200">
      <div className="card-body">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="card-title">Browser chat</h3>
          <div className="flex flex-wrap items-center gap-2">
            <label className="label cursor-pointer gap-2">
              <input
                type="checkbox"
                className="checkbox"
                checked={tts}
                onChange={(event) => toggleTts(event.target.checked)}
              />
              <span className="label-text">Read replies aloud</span>
            </label>
            <button
              className="btn btn-sm"
              type="button"
              onClick={startConversation}
              disabled={busy}
            >
              New conversation
            </button>
          </div>
        </div>
        {error && <p role="alert">{error}</p>}
        {!activeWeb && (
          <p role="status">
            An active web connection is required before chat can start. Add and verify a web
            connection in the Connections tab.
          </p>
        )}
        <label>
          Conversation
          <select
            className="select"
            value={clientId}
            onChange={(event) => setClientId(event.target.value)}
            disabled={busy}
          >
            {options.length === 0 && <option value="">No conversations yet</option>}
            {options.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        </label>
        <ul className="list bg-base-100" role="log" aria-live="polite">
          {messages.length === 0 && (
            <li className="list-row">
              <span className="opacity-70">
                Start the conversation. History is saved for this bot.
              </span>
            </li>
          )}
          {messages.map((message) => (
            <li key={message.id} className="list-row">
              <div>
                <span
                  className={`badge ${
                    message.role === "user" ? "badge-neutral" : "badge-primary"
                  }`}
                >
                  {message.role === "user" ? "You" : botName}
                </span>
                <p className="whitespace-pre-wrap">{message.text || (busy ? "…" : "")}</p>
              </div>
            </li>
          ))}
        </ul>
        <form className="grid gap-2" onSubmit={send}>
          <label>
            Message
            <textarea
              className="textarea"
              rows={3}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder="Ask this bot anything"
              disabled={busy || !activeWeb}
            />
          </label>
          <div className="card-actions items-center">
            <button
              className="btn btn-primary"
              type="submit"
              disabled={busy || !activeWeb || !clientId}
            >
              Send message
            </button>
            {!recording ? (
              <button
                className="btn"
                type="button"
                onClick={() => void startRecording()}
                disabled={busy || transcribing || !activeWeb}
              >
                {transcribing ? "Transcribing…" : "Record voice"}
              </button>
            ) : (
              <button className="btn btn-error" type="button" onClick={stopRecording}>
                Stop recording
              </button>
            )}
          </div>
        </form>
        <p className="text-xs opacity-70">
          {disclosure
            ? `Speech is processed on the server (${disclosure.provider}); raw audio is not stored.`
            : "Speech is transcribed on the server; raw audio is not stored."}
        </p>
      </div>
    </section>
  );
}
