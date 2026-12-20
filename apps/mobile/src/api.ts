/**
 * The one place the app talks to the desktop server (packages/core routes, no new endpoints):
 * approvals (/api/approvals, /api/inbox/answer), chat diffs (/api/conversations/:id),
 * chunked editor upload (/api/conversations/:id/editor-upload) and dictation (POST /api/speech).
 */

/** Where the desktop KesherAI server is (set once after pairing, kept by the app). */
let base = "";

/** Sets the server address, e.g. `http://192.168.1.10:3717`. */
export function setServer(url: string): void {
  base = url.replace(/\/$/, "");
}

/** The server address now in use. */
export function serverUrl(): string {
  return base;
}

/** A GET or POST to the server as JSON. */
async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${base}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`${r.status}: ${await r.text().catch(() => r.statusText)}`);
  return (await r.json()) as T;
}

/** One approval waiting in the desktop app (chats and self-work). */
export interface Approval {
  kind: "chat" | "self-work";
  conversationId: string;
  title: string;
  requestId: string;
  tool: string;
  preview: string;
  reason: string;
  at: string;
}

/** Everything waiting for approval. */
export async function fetchApprovals(): Promise<Approval[]> {
  const list = await call<Approval[]>("/api/approvals");
  return Array.isArray(list) ? list : [];
}

/** Allow or deny one approval card (the same route the notifications page uses). */
export function answerApproval(a: Approval, decision: "allow" | "deny"): Promise<{ ok: boolean }> {
  return call("/api/inbox/answer", {
    method: "POST",
    body: JSON.stringify({ kind: a.kind, conversationId: a.conversationId, requestId: a.requestId, decision }),
  });
}

/** A chat event as the desktop server keeps it. */
export interface ChatEvent {
  type: string;
  seq?: number;
  text?: string;
  name?: string;
  diff?: string;
}

/** A chat's events since a point in time, polled for the streaming diff view. */
export async function fetchChat(id: string, since = 0): Promise<{ events: ChatEvent[] }> {
  return call(`/api/conversations/${encodeURIComponent(id)}?since=${since}`);
}

/** The newest file diffs of a chat (events the model's writes produced), newest first. */
export function chatDiffs(events: ChatEvent[]): Array<{ seq: number; path: string; diff: string }> {
  return events
    .flatMap((e) => (e.type === "tool_result" && e.diff && e.name ? [{ seq: e.seq ?? 0, path: e.name, diff: e.diff }] : []))
    .reverse();
}

/** Sends one chunked piece of a file into the chat's `shared/` folder (editor-upload route). */
export async function uploadFile(conversationId: string, name: string, bytes: Uint8Array, mimeType: string, onPiece?: (done: number, total: number) => void): Promise<void> {
  const total = Math.max(1, Math.ceil(bytes.length / (8 * 1024 * 1024)));
  const id = Array.from({ length: 24 }, () => "abcdefghjkmnpqrstuvwxyz23456789"[Math.floor(Math.random() * 31)]).join("");
  for (let i = 0; i < total; i++) {
    const q = `name=${encodeURIComponent(name)}&upload=${id}&index=${i}&total=${total}&size=${bytes.length}`;
    const r = await fetch(`${base}/api/conversations/${encodeURIComponent(conversationId)}/editor-upload?${q}`, {
      method: "POST",
      headers: { "content-type": mimeType || "application/octet-stream" },
      body: bytes.slice(i * 8 * 1024 * 1024, (i + 1) * 8 * 1024 * 1024) as unknown as BodyInit,
    });
    if (!r.ok) throw new Error(`upload failed: ${r.status}`);
    onPiece?.(i + 1, total);
  }
}

/** Sends a short WAV recording to the desktop for dictation; the server transcribes it and puts the text in the chat. */
export async function sendDictation(conversationId: string, wav: ArrayBuffer, language: string): Promise<{ text?: string }> {
  const q = `conversation=${encodeURIComponent(conversationId)}&language=${encodeURIComponent(language)}`;
  const r = await fetch(`${base}/api/speech?${q}`, {
    method: "POST",
    headers: { "content-type": "audio/wav" },
    body: wav,
  });
  if (!r.ok) throw new Error(`dictation failed: ${r.status}`);
  return (await r.json()) as { text?: string };
}
