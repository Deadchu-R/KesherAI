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
  /** The ntfy base address, e.g. `https://ntfy.sh` (no trailing slash needed); `http` only on this computer or the home network. */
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

/** This computer or the home network: loopback, a private or link-local IPv4 address, or a `.local` name. */
function isHomeHost(host: string): boolean {
  // `new URL` writes every form of an IPv4 address as four numbers, so a name like `10.example.com` does not match.
  return host === "localhost" || host === "[::1]" || host.endsWith(".local") || /^(127|10|192\.168|169\.254|172\.(1[6-9]|2\d|3[01]))(\.\d{1,3})+$/.test(host) && /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
}

/**
 * Checks a target before anything is sent, so a bad setting fails with a
 * sentence the settings page can show instead of a fetch error.
 *
 * @param target - The server and topic to publish to.
 * @throws When the server is not an http(s) address, is plain `http` outside this computer and the home network (the
 *   token and the topic would travel readable over the internet), or the topic is empty.
 */
export function checkNtfyWebhookTarget(target: NtfyWebhookTarget): void {
  let parsed: URL;
  try {
    parsed = new URL(target.server);
  } catch {
    throw new Error("The ntfy server must be a full http(s) address.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("The ntfy server must be a full http(s) address.");
  if (parsed.protocol === "http:" && !isHomeHost(parsed.hostname)) throw new Error("The ntfy server must use https: over plain http the access token can be read on the way. http is allowed only for a server on this computer or your home network.");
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
