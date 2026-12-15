import { withToken } from "./api";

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

/**
 * Keeps what a new conversation opens with, for {@link takeOpening}.
 *
 * @param id - The conversation.
 * @param o - The draft, voice mode or the camera.
 */
export function setOpening(id: string, o: Opening): void {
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
