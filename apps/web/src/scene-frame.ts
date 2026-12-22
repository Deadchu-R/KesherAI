/**
 * The newest live-view frame of a chat, kept so the next message can carry it to the model (S3). The scenes panel
 * (a lazy chunk) puts the frame here while its "model sees the view" switch is on and the pane is visible; the chat's
 * send path (the main chunk) takes it. Kept tiny on purpose: it sits in the chat page's bundle.
 */
import { t } from "./i18n";
import { uploadToConversation } from "./phone";

const frames = new Map<string, Blob>();
/** The frame of the last send (the step's "before"), kept only while the pair switch is on. */
const befores = new Map<string, Blob>();
/** Which chats send a "before + after" pair (S4). */
const pairs = new Set<string>();

/** What one send carried: the chat and how many frames went to the model (S4's per-step log). */
export interface FrameSend { conv: string; images: number }

const sends = new Set<(s: FrameSend) => void>();

/**
 * Turns the per-step budget of a chat between "one frame after the step" (off) and a "before + after" pair (on)
 * (S4).
 *
 * @param conv - The chat.
 * @param on - Whether the model gets the before-frame too.
 */
export function setFramePair(conv: string, on: boolean): void {
  if (on) pairs.add(conv);
  else { pairs.delete(conv); befores.delete(conv); }
}

/** Whether this chat sends a before + after pair. */
export function framePair(conv: string): boolean {
  return pairs.has(conv);
}

/**
 * Sets (or, with no blob, clears) the frame the next message of a chat will carry.
 *
 * @param conv - The chat.
 * @param jpeg - The newest frame, already downscaled (`frameDownscale`) and JPEG; omit to clear.
 */
export function setPendingFrame(conv: string, jpeg?: Blob): void {
  if (jpeg) frames.set(conv, jpeg);
  else frames.delete(conv);
}

/**
 * Notifies when a chat's message was built with its frames: the live view pane logs the step's image count and its
 * token estimate from it.
 *
 * @param fn - Called once per send.
 * @returns A function that stops listening.
 */
export function onFrameSend(fn: (s: FrameSend) => void): () => void {
  sends.add(fn);
  return () => { sends.delete(fn); };
}

/**
 * Takes the pending frame of a chat (once: the next frame comes from the live view) and sends it to the chat's
 * folder like any attached picture.
 *
 * @param conv - The chat.
 * @param upload - How a frame reaches the chat's folder; the real upload by default, a stand-in in tests.
 * @returns The `[attached: path]` line to add to the message, or "" when there is no frame or it failed to upload.
 */
export async function takeFrameLine(
  conv: string,
  upload: (conv: string, name: string, blob: Blob) => Promise<string> = uploadToConversation,
): Promise<string> {
  const jpeg = frames.get(conv);
  if (!jpeg) return "";
  frames.delete(conv);
  // S4: with the pair on, the step's before-frame goes too, oldest first (default: one frame, after the step).
  const pair = pairs.has(conv);
  const before = pair ? befores.get(conv) : undefined;
  try {
    const paths: string[] = [];
    if (before) paths.push(await upload(conv, "scene-view-before.jpg", before));
    paths.push(await upload(conv, "scene-view.jpg", jpeg));
    if (pair) befores.set(conv, jpeg);
    else befores.delete(conv);
    for (const fn of sends) fn({ conv, images: paths.length });
    return paths.map((p) => `\n[${t("attached")}: ${p}]`).join("");
  } catch {
    return "";
  }
}
