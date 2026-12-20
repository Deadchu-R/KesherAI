/**
 * KesherAI's mobile client: every call the app makes to the PC.
 * The PC address and pairing token come from the link Settings → Phone shows
 * (`http://<ip>:<port>/pair?t=<token>`); we keep them in AsyncStorage.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";

const STORE = "kesher.connection";

export interface Connection {
  /** Base URL, e.g. "http://192.168.1.10:47831" (or a Tailscale 100.x one). */
  baseUrl: string;
  /** Pairing token, sent as ?t= on every request. */
  token: string;
}

/** Reads the saved connection, or null when not paired yet. */
export async function loadConnection(): Promise<Connection | null> {
  const raw = await AsyncStorage.getItem(STORE);
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as Connection;
    return j.baseUrl && j.token ? j : null;
  } catch {
    return null;
  }
}

/** Saves a connection parsed from the pair link (or raw parts). */
export async function saveConnection(link: string): Promise<Connection> {
  let baseUrl = link.trim();
  let token = "";
  const m = /[?&]t=([\w-]+)/.exec(baseUrl);
  if (m) {
    token = m[1];
    baseUrl = baseUrl.slice(0, m.index).replace(/\/$/, "");
  }
  const conn = { baseUrl, token };
  await AsyncStorage.setItem(STORE, JSON.stringify(conn));
  return conn;
}

/** GET/POST JSON with the pairing token. */
async function req<T>(c: Connection, method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${c.baseUrl}${path}${path.includes("?") ? "&" : "?"}t=${c.token}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${r.status} ${await r.text().catch(() => "")}`.trim());
  return (await r.json()) as T;
}

export const api = {
  /** Everything waiting for approval, chats and self-work (inbox.ts). */
  approvals: (c: Connection) => req<{ kind: string; conversationId: string; title: string; requestId: string; tool: string; preview: string; reason: string; at: string }[]>(c, "GET", "/api/approvals"),
  /** Allow / deny one approval from the phone. */
  answer: (c: Connection, conversationId: string, requestId: string, decision: "allow" | "deny") => req(c, "POST", "/api/inbox/answer", { conversationId, requestId, decision }),
  /** One conversation's events since a cursor (`after`): used for live diffs. */
  events: (c: Connection, id: string, after: string) => req(c, "GET", `/api/conversations/${id}/events?after=${encodeURIComponent(after)}`),
  /** Send a message (e.g. dictated text) to a conversation. */
  send: (c: Connection, id: string, text: string) => req(c, "POST", `/api/conversations/${id}/messages`, { text }),
  /** List a chat's files (the desktop workspace). */
  files: (c: Connection, id: string) => req<{ folder: string; files: { path: string; size: number }[] }>(c, "GET", `/api/conversations/${id}/files`),
  /** Download a chat file's text (diffs and previews). */
  filePreview: (c: Connection, id: string, path: string) => fetch(`${c.baseUrl}/api/conversations/${id}/files/preview?path=${encodeURIComponent(path)}&t=${c.token}`).then((r) => (r.ok ? r.text() : `(${r.status})`)),

  /**
   * Uploads a photo in pieces to the chat's workspace (`editor-upload.ts`):
   * the last piece answers `{ done: true, name }`.
   */
  async upload(c: Connection, convId: string, name: string, bytes: Uint8Array, size: number): Promise<string> {
    const total = 1; // photos are small; one piece
    for (let i = 0; i < total; i++) {
      const url = `${c.baseUrl}/api/conversations/${convId}/files/piece?name=${encodeURIComponent(name)}&upload=u${Date.now()}&index=${i}&total=${total}&size=${size}&t=${c.token}`;
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: bytes });
      if (!r.ok) throw new Error(`upload failed: ${r.status}`);
      if (i === total - 1) {
        const j = (await r.json()) as { done?: boolean; name?: string };
        return j.name ?? name;
      }
    }
    return name;
  },

  /**
   * Records sent as WAV are transcribed on the PC (`/api/speech/transcribe`,
   * whisper.cpp there); the phone's own whisper.cpp runs in `voice.ts` first.
   */
  transcribe: (c: Connection, wav: Uint8Array) =>
    fetch(`${c.baseUrl}/api/speech/transcribe?lang=he&t=${c.token}`, { method: "POST", headers: { "content-type": "audio/wav" }, body: wav }).then(async (r) => {
      if (!r.ok) throw new Error(`transcribe failed: ${r.status}`);
      return (await r.json()) as { text?: string };
    }),
};

/**
 * The live push: one EventSource-like reader of `/api/phone-push/stream`
 * (notifications.ts). React Native has no EventSource, so we parse the SSE
 * frames ourselves and call `on` for every notification; on a new approval
 * the app also raises a local notification (push.ts).
 */
export function streamNotifications(c: Connection, on: (title: string, body: string) => void): () => void {
  let stopped = false;
  let ctrl: AbortController | undefined;
  const loop = async () => {
    while (!stopped) {
      ctrl = new AbortController();
      try {
        const r = await fetch(`${c.baseUrl}/api/phone-push/stream?t=${c.token}`, { signal: ctrl.signal });
        if (!r.body) throw new Error("no stream");
        const reader = r.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          for (const line of buf.split("\n")) {
            if (!line.startsWith("data: ")) continue;
            buf = "";
            try {
              const j = JSON.parse(line.slice(6)) as { title?: string; body?: string };
              on(String(j.title ?? "KesherAI"), String(j.body ?? ""));
            } catch {
              /* keep-alive or partial frame */
            }
          }
        }
      } catch {
        if (stopped) return;
      }
      await new Promise((r) => setTimeout(r, 3000)); // reconnect every 3 s
    }
  };
  void loop();
  return () => {
    stopped = true;
    ctrl?.abort();
  };
}
