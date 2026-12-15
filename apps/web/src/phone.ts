import { api, withToken } from "./api";
import { createConversation, toast } from "./library";
import { getLocale, he$ } from "./i18n";
import { isUnreachable, outboxAdd, outboxDone, outboxDue, type PhoneOutboxItem } from "@kesher/shared";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

interface Shared {
  text?: string;
  subject?: string;
  files?: Array<{ path: string; name: string; mime: string; size: number }>;
  action?: "new" | "talk" | "photo" | "text";
}
interface SharePlugin {
  take(): Promise<Shared>;
  read(o: { path: string }): Promise<{ data: string }>;
  remove(o: { path: string }): Promise<void>;
  addListener(event: "shared", cb: () => void): unknown;
}

/** What a new conversation starts with: a draft in the box, voice mode, or the camera. */
export interface Opening {
  draft?: string;
  voice?: boolean;
  photo?: boolean;
}
const OPENING = "kesher-opening";

/** Takes (once) what a new conversation should open with. */
export function takeOpening(id: string): Opening | undefined {
  try {
    const raw = sessionStorage.getItem(`${OPENING}:${id}`);
    if (!raw) return undefined;
    sessionStorage.removeItem(`${OPENING}:${id}`);
    return JSON.parse(raw) as Opening;
  } catch {
    return undefined;
  }
}
/**
 * Opens a conversation with a line ready in its message box (e.g. "Open in chat" on the Unity page).
 *
 * @param id - The conversation.
 * @param draft - What to put in the box.
 */
export function openWithDraft(id: string, draft: string): void {
  setOpening(id, { draft });
  location.hash = `#/c/${id}`;
  // Already showing that chat: tell it.
  setTimeout(() => dispatchEvent(new CustomEvent("kesher-opening", { detail: id })), 50);
}

/**
 * Opens a conversation in voice mode (console mode's Voice tile, as the phone widget's voice button).
 *
 * @param id - The conversation.
 */
export function openWithVoice(id: string): void {
  setOpening(id, { voice: true });
  location.hash = `#/c/${id}`;
  setTimeout(() => dispatchEvent(new CustomEvent("kesher-opening", { detail: id })), 50);
}

function setOpening(id: string, o: Opening): void {
  try {
    sessionStorage.setItem(`${OPENING}:${id}`, JSON.stringify(o));
  } catch {
    // only a convenience
  }
}

/**
 * Sends a file to a conversation's folder on the computer.
 *
 * @param id - The conversation.
 * @param name - The file's name.
 * @param data - Its bytes.
 * @returns The path on the computer.
 */
export async function uploadToConversation(id: string, name: string, data: Blob): Promise<string> {
  const res = await fetch(withToken(`/api/conversations/${id}/files?name=${encodeURIComponent(name)}`), { method: "POST", headers: { "content-type": "application/octet-stream" }, body: data });
  const j = (await res.json()) as { path?: string; error?: string };
  if (!res.ok || !j.path) throw new Error(j.error ?? String(res.status));
  return j.path;
}

/**
 * Sends one file of a folder from this device to the chat's folder on the computer, keeping its place in the folder.
 *
 * @param id - The chat.
 * @param folder - The folder's name (it becomes `shared/<folder>/`).
 * @param rel - The file's path inside the folder ("src/main.ts").
 * @param data - The file.
 * @returns The folder's path on the computer.
 */
export async function uploadFolderFile(id: string, folder: string, rel: string, data: Blob): Promise<string> {
  const res = await fetch(withToken(`/api/conversations/${id}/files?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(rel)}`), { method: "POST", headers: { "content-type": "application/octet-stream" }, body: data });
  const j = (await res.json()) as { folder?: string; error?: string };
  if (!res.ok || !j.folder) throw new Error(j.error ?? String(res.status));
  return j.folder;
}

const fromBase64 = (b64: string, type: string) => new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type });

/**
 * Inside the Android app: "Share → KesherAI" from other apps, and the
 * home-screen widget's buttons, open a new chat here (with the shared text
 * and files, in voice mode, or with the camera).
 */
export function startPhoneShare(): void {
  const plugin = (window as unknown as { Capacitor?: { Plugins?: { KesherShare?: SharePlugin } } }).Capacitor?.Plugins?.KesherShare;
  if (!plugin) return;
  let busy = false;
  /** Sends one share to the computer; throws when it could not (the caller keeps it in the outbox). */
  const deliver = async (s: Shared, later = false) => {
    // "KesherAI" in another app's selection menu: the Text Helper, not a new chat.
      if (s.action === "text") {
        const r = await api<{ chatId: string; id: string }>("/api/text-helper/open", { method: "POST", body: { text: s.text ?? "" } });
        location.hash = `#/text/${encodeURIComponent(r.chatId)}/${encodeURIComponent(r.id)}`;
        return;
      }
      // One picture shared, nothing else: the lens can take it (design ScreenLens), or a chat as before.
      const pic = !s.text && !s.action && s.files?.length === 1 && /^image\//.test(s.files[0]!.mime) ? s.files[0]! : undefined;
      if (pic && !later && confirm(L("לפתוח את התמונה בעדשה? (ביטול: צ'אט חדש)", "Open the picture in the lens? (Cancel: a new chat)"))) {
        try {
          const { data } = await plugin.read({ path: pic.path });
          const url = URL.createObjectURL(fromBase64(data, pic.mime));
          const im = new Image();
          im.src = url;
          await im.decode();
          const c = document.createElement("canvas");
          const k = Math.min(1, 2560 / Math.max(im.naturalWidth, im.naturalHeight));
          c.width = Math.round(im.naturalWidth * k);
          c.height = Math.round(im.naturalHeight * k);
          c.getContext("2d")!.drawImage(im, 0, 0, c.width, c.height);
          URL.revokeObjectURL(url);
          const r = await api<{ id: string }>("/api/lens/shot", { method: "POST", body: { data: c.toDataURL("image/png").split(",")[1] } });
          location.hash = `#/lens/${r.id}`;
        } catch (e) {
          // The computer is away: the picture stays on the phone for the outbox.
          if (!isUnreachable(e)) void plugin.remove({ path: pic.path }).catch(() => undefined);
          throw e;
        }
        void plugin.remove({ path: pic.path }).catch(() => undefined);
        return;
      }
      const id = await createConversation({ kind: "chat" });
      if (!id) return;
      if (s.action === "talk") return setOpening(id, { voice: true });
      if (s.action === "photo") return setOpening(id, { photo: true });
      if (s.action === "new") return;
      const lines: string[] = [];
      if (s.subject && !s.text?.includes(s.subject)) lines.push(s.subject);
      if (s.text) lines.push(s.text);
      for (const f of s.files ?? []) {
        try {
          const { data } = await plugin.read({ path: f.path });
          const path = await uploadToConversation(id, f.name, fromBase64(data, f.mime));
          lines.push(`[${L("קובץ מצורף", "Attached")}: ${path}]`);
        } catch (e) {
          toast(`${f.name}: ${(e as Error).message}`);
        } finally {
          void plugin.remove({ path: f.path }).catch(() => undefined);
        }
      }
      setOpening(id, { draft: `${lines.join("\n")}\n` });
      // The conversation page may already be showing: tell it.
      dispatchEvent(new CustomEvent("kesher-opening", { detail: id }));
  };
  /** Sends what waits in the outbox, oldest first; stops at the first one the computer cannot take yet. */
  const drain = async () => {
    for (const item of outboxDue(readOutbox(), Date.now())) {
      try {
        await deliver(item.payload, true);
        writeOutbox(outboxDone(readOutbox(), item.id, true, Date.now()));
        toast(L("פריט ששותף בלי רשת נשלח למחשב", "A post shared while offline reached the computer"));
      } catch (e) {
        const box = readOutbox();
        // The computer said no (not "could not be reached"): it will not take it later either.
        writeOutbox(isUnreachable(e) ? outboxDone(box, item.id, false, Date.now()) : outboxDone(box, item.id, true, Date.now()));
        if (isUnreachable(e)) return;
        toast((e as Error).message);
      }
    }
  };
  const handle = async () => {
    if (busy) return;
    busy = true;
    try {
      await drain();
      const s = await plugin.take();
      if (!s || (!s.text && !s.subject && !s.files?.length && !s.action)) return;
      // Buttons that only open a screen (new chat, voice, camera) are not worth keeping for later.
      const keepable = !s.action || s.action === "text";
      if (keepable && !navigator.onLine) return keep(s);
      try {
        await deliver(s);
      } catch (e) {
        if (keepable && isUnreachable(e)) return keep(s);
        throw e;
      }
    } catch (e) {
      toast((e as Error).message);
    } finally {
      busy = false;
    }
  };
  const keep = (s: Shared) => {
    const now = Date.now();
    writeOutbox(outboxAdd(readOutbox(), { id: `s${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`, kind: "share", at: now, tries: 0, nextAt: now, payload: s }, now));
    toast(L("אין חיבור למחשב: השיתוף נשמר בטלפון וישלח כשהמחשב יענה", "No connection to the computer: the share is kept on the phone and sent when the computer answers"));
  };
  plugin.addListener("shared", () => void handle());
  addEventListener("online", () => void handle());
  // The computer may come back without the phone's network changing (it woke up, Tailscale reconnected).
  setInterval(() => {
    if (!busy && readOutbox().length) void handle();
  }, 60_000);
  void handle();
}

const OUTBOX = "kesher-phone-outbox";

/** The phone's outbox of shares the computer did not get yet (kept in this device's storage). */
function readOutbox(): PhoneOutboxItem<Shared>[] {
  try {
    const v = JSON.parse(localStorage.getItem(OUTBOX) ?? "[]") as unknown;
    return Array.isArray(v) ? (v as PhoneOutboxItem<Shared>[]) : [];
  } catch {
    return [];
  }
}

function writeOutbox(box: PhoneOutboxItem<Shared>[]): void {
  try {
    if (box.length) localStorage.setItem(OUTBOX, JSON.stringify(box));
    else localStorage.removeItem(OUTBOX);
  } catch {
    // storage full or blocked: the share is lost, as before the outbox
  }
}
