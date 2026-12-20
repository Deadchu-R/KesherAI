import { authHeaders, loadConnection } from "./config";

/**
 * Minimal client for the desktop core API (same routes the phone app uses).
 */

/** A pending approval on the desktop. */
export interface Approval {
  id: string;
  title: string;
  detail: string;
}

/** Fetches the list of approvals waiting on the desktop. */
export async function listApprovals(): Promise<Approval[]> {
  const cfg = loadConnection();
  if (!cfg) return [];
  const res = await fetch(`${cfg.base}/api/inbox`, { headers: authHeaders() });
  if (!res.ok) return [];
  return (await res.json()) as Approval[];
}

/** Answers an approval (approve / deny). */
export async function answerApproval(id: string, approved: boolean): Promise<void> {
  const cfg = loadConnection();
  if (!cfg) return;
  await fetch(`${cfg.base}/api/inbox/${encodeURIComponent(id)}`, {
    method: "POST",
    headers: { ...authHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({ approved }),
  });
}

/** Streams diffs from the desktop as newline-delimited JSON chunks. */
export async function streamDiffs(onChunk: (text: string) => void, signal?: AbortSignal): Promise<void> {
  const cfg = loadConnection();
  if (!cfg) return;
  const res = await fetch(`${cfg.base}/api/git/status`, { headers: authHeaders(), signal });
  if (!res.ok) return;
  const reader = res.body?.getReader();
  if (!reader) return;
  const dec = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    onChunk(dec.decode(value, { stream: true }));
  }
}

/** Uploads a file (path on device) to the desktop workspace. */
export async function uploadFile(name: string, data: Uint8Array): Promise<boolean> {
  const cfg = loadConnection();
  if (!cfg) return false;
  const form = new FormData();
  form.append("file", new Blob([data as BlobPart]), name);
  const res = await fetch(`${cfg.base}/api/files/upload`, {
    method: "POST",
    headers: authHeaders(),
    body: form,
  });
  return res.ok;
}

/** Sends recorded audio to whisper.cpp running in the app and returns the text. */
export async function transcribeLocal(wavBase64: string): Promise<string> {
  // The whisper.cpp native module is installed with react-native-whisper on first
  // networked install; until then this falls back to empty text.
  const mod = (globalThis as Record<string, unknown>).__KESHER_WHISPER__ as
    | { transcribe: (b64: string) => Promise<string> }
    | undefined;
  if (!mod) return "";
  return (await mod.transcribe(wavBase64)).trim();
}
