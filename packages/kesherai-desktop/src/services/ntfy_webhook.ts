/**
 * Optional ntfy / UnifiedPush webhook delivery for the desktop.
 *
 * When the phone and the watch are off the local Wi-Fi, the app's own
 * connection cannot reach the computer; an ntfy server in the middle still
 * can. The desktop publishes one JSON message to a topic, the phone's
 * distributor (ntfy or a UnifiedPush app) wakes up and shows it, and Wear OS
 * bridges its action buttons to the watch — so an approval can be answered
 * from the wrist while away from home.
 *
 * Nothing here runs on its own: the caller decides when a notification is
 * worth leaving the local network for. No topic or token is ever written to
 * a log by this module.
 */

/** One button on the notification (ntfy's `http` action: a POST back to the computer). */
export interface NtfyWebhookAction {
  /** The button's text, short enough for a watch face (e.g. "Approve"). */
  label: string;
  /** The address the button opens (absolute `http(s)` URL). */
  url: string;
  /** The HTTP method behind the button; ntfy defaults to `POST`. */
  method?: "GET" | "POST" | "PUT";
  /** Close the notification after the button is tapped (ntfy's `clear`). */
  clear?: boolean;
}

/** Where a message goes: an ntfy server and the topic it listens on. */
export interface NtfyWebhookTarget {
  /** The ntfy base address, e.g. `https://ntfy.sh` (no trailing slash needed). */
  server: string;
  /** The topic name; long and unguessable — whoever can read it can read the messages. */
  topic: string;
  /** Optional access token, sent as `Bearer` (only needed for protected topics). */
  token?: string;
}

/** The message itself, in ntfy's JSON publish format. */
export interface NtfyWebhookPayload {
  /** The notification's body. Keep it short: a watch shows one or two lines. */
  message: string;
  /** One-line heading shown above the body. */
  title?: string;
  /** Urgency 1 (min) to 5 (max); ntfy's default is 3. */
  priority?: number;
  /** Emoji tags (ntfy renders them before the title), e.g. `["hourglass", "white_check_mark"]`. */
  tags?: string[];
  /** Address the whole notification opens when tapped (the chat it belongs to). */
  click?: string;
  /** The action buttons; a watch shows them as-is, which is the point of this module. */
  actions?: NtfyWebhookAction[];
}

/** How to send: a fetch to use (tests pass a stub) and how long to wait. */
export interface NtfyWebhookSendOptions {
  /** The fetch implementation; defaults to the platform's `fetch`. */
  fetchImpl?: typeof fetch;
  /** Milliseconds before the request is aborted; default 15000. */
  timeoutMs?: number;
}

/**
 * Builds the publish address for a target: the server root plus the topic
 * path (ntfy accepts a JSON publish on the server root, the topic travels
 * inside the body).
 *
 * @param target - The server and topic to publish to.
 * @returns The full URL to POST to.
 */
export function ntfyWebhookUrl(target: NtfyWebhookTarget): string {
  return `${target.server.replace(/\/$/, "")}/`;
}

/**
 * Checks a target before anything is sent, so a bad setting fails with a
 * sentence the settings page can show instead of a fetch error.
 *
 * @param target - The server and topic to publish to.
 * @throws When the server is not an http(s) address, a token would go over plain http to another computer, or the topic is empty.
 */
export function checkNtfyWebhookTarget(target: NtfyWebhookTarget): void {
  let parsed: URL;
  try {
    parsed = new URL(target.server);
  } catch {
    throw new Error("The ntfy server must be a full http(s) address.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("The ntfy server must be a full http(s) address.");
  // A token never goes over plain http, except to this computer (a local ntfy server).
  const here = parsed.hostname === "localhost" || parsed.hostname === "[::1]" || /^127\./.test(parsed.hostname);
  if (target.token && parsed.protocol === "http:" && !here) throw new Error("With an access token the ntfy server must be https (plain http only on this computer).");
  if (!target.topic.trim()) throw new Error("The ntfy topic is empty.");
}

/**
 * Sends one notification through the ntfy JSON publish API: a single POST
 * carrying the topic, the text and (when given) the buttons, so a watch can
 * answer an approval without the computer being reachable.
 *
 * @param target - The server, topic and optional token to publish with.
 * @param payload - The message to deliver.
 * @param options - The fetch to use and the timeout.
 * @returns Resolves when ntfy accepted the message (HTTP 2xx).
 * @throws When the target or payload is invalid, the request fails, times out, or ntfy answers with an error status.
 */
export async function sendNtfyWebhook(target: NtfyWebhookTarget, payload: NtfyWebhookPayload, options: NtfyWebhookSendOptions = {}): Promise<void> {
  checkNtfyWebhookTarget(target);
  if (!payload.message) throw new Error("The notification has no message.");
  if (payload.priority !== undefined && (payload.priority < 1 || payload.priority > 5 || !Number.isInteger(payload.priority))) throw new Error("The notification priority must be a whole number from 1 to 5.");
  for (const a of payload.actions ?? []) {
    if (!a.label || !a.url) throw new Error("Every notification button needs a label and an address.");
  }
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (target.token) headers.Authorization = `Bearer ${target.token}`;
  const body = JSON.stringify({
    topic: target.topic,
    message: payload.message,
    ...(payload.title ? { title: payload.title } : {}),
    ...(payload.priority !== undefined ? { priority: payload.priority } : {}),
    ...(payload.tags?.length ? { tags: payload.tags } : {}),
    ...(payload.click ? { click: payload.click } : {}),
    ...(payload.actions?.length
      ? {
          actions: payload.actions.map((a) => ({
            action: "http",
            label: a.label,
            url: a.url,
            method: a.method ?? "POST",
            ...(a.clear !== undefined ? { clear: a.clear } : {}),
          })),
        }
      : {}),
  });
  const res = await (options.fetchImpl ?? fetch)(ntfyWebhookUrl(target), {
    method: "POST",
    headers,
    body,
    signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
  });
  if (!res.ok) throw new Error(`ntfy answered ${res.status}`);
}
