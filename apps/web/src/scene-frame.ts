/**
 * The newest live-view frame of a chat, kept so the next message can carry it to the model (S3). The scenes panel
 * (a lazy chunk) puts the frame here while its "model sees the view" switch is on and the pane is visible; the chat's
 * send path (the main chunk) takes it. Kept tiny on purpose: it sits in the chat page's bundle.
 */
import { t } from "./i18n";
import { uploadToConversation } from "./phone";

const frames = new Map<string, Blob>();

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
 * Takes the pending frame of a chat (once: the next frame comes from the live view) and sends it to the chat's
 * folder like any attached picture.
 *
 * @param conv - The chat.
 * @returns The `[attached: path]` line to add to the message, or "" when there is no frame or it failed to upload.
 */
export async function takeFrameLine(conv: string): Promise<string> {
  const jpeg = frames.get(conv);
  if (!jpeg) return "";
  frames.delete(conv);
  try {
    const path = await uploadToConversation(conv, "scene-view.jpg", jpeg);
    return `\n[${t("attached")}: ${path}]`;
  } catch {
    return "";
  }
}
