/**
 * Kesher TV control adapters (pure, no network here): MediaSession transport commands, Kodi JSON-RPC v12 PVR
 * requests, the PIN gate of the optional local MCP endpoint, Watch Next entries for the Android TV home screen and the
 * bilingual (RTL/LTR) labels of the TV remote / EPG card. The caller sends the requests; this file only builds and
 * checks them, so it is easy to test.
 */

/** A transport action the remote can send to the active MediaSession. */
export type TvTransportAction = "play" | "pause" | "toggle" | "stop" | "next" | "previous";

/** The playback state a MediaSession reports. */
export type TvPlaybackState = "playing" | "paused" | "stopped" | "none";

/**
 * Picks the action that makes "play/pause" do the right thing for the active session.
 * @param state The state the active MediaSession reports.
 * @returns `pause` while playing, otherwise `play`.
 */
export function tvToggleAction(state: TvPlaybackState): "play" | "pause" {
  return state === "playing" ? "pause" : "play";
}

/**
 * Turns a transport action into the Android `KeyEvent` key code the TV bridge dispatches to the active session.
 * @param action The wanted action (`toggle` needs the current state).
 * @param state The current playback state, used only by `toggle`.
 * @returns The key code number.
 */
export function tvMediaKeyCode(action: TvTransportAction, state: TvPlaybackState = "none"): number {
  const a = action === "toggle" ? tvToggleAction(state) : action;
  switch (a) {
    case "play":
      return 126; // KEYCODE_MEDIA_PLAY
    case "pause":
      return 127; // KEYCODE_MEDIA_PAUSE
    case "stop":
      return 86; // KEYCODE_MEDIA_STOP
    case "next":
      return 87; // KEYCODE_MEDIA_NEXT
    default:
      return 88; // KEYCODE_MEDIA_PREVIOUS
  }
}

/** One JSON-RPC 2.0 request for Kodi (JSON-RPC API v12). */
export interface KodiRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

/**
 * Builds a Kodi JSON-RPC request.
 * @param id The request id.
 * @param method The method, for example `PVR.GetChannels`.
 * @param params The named parameters.
 */
export function kodiRequest(id: number, method: string, params?: Record<string, unknown>): KodiRequest {
  return params ? { jsonrpc: "2.0", id, method, params } : { jsonrpc: "2.0", id, method };
}

/**
 * Builds the PVR channel list request (TV channels or radio).
 * @param id The request id.
 * @param group `alltv` (default), `allradio` or a channel group id.
 */
export function kodiGetChannels(id: number, group: string | number = "alltv"): KodiRequest {
  return kodiRequest(id, "PVR.GetChannels", {
    channelgroupid: group,
    properties: ["channelnumber", "thumbnail", "broadcastnow", "broadcastnext"],
  });
}

/**
 * Builds the request that plays or pauses the active Kodi player (`Player.PlayPause`, player 1 = video).
 * @param id The request id.
 * @param playerId The Kodi player id.
 */
export function kodiPlayPause(id: number, playerId = 1): KodiRequest {
  return kodiRequest(id, "Player.PlayPause", { playerid: playerId });
}

/** A channel row of the EPG card. */
export interface TvChannel {
  id: number;
  number: string;
  name: string;
  now?: string;
  next?: string;
}

/**
 * Reads the channels out of a `PVR.GetChannels` reply. Anything that is not the expected shape gives an empty list.
 * @param reply The parsed JSON-RPC reply.
 */
export function parseKodiChannels(reply: unknown): TvChannel[] {
  const channels = (reply as { result?: { channels?: unknown } } | null)?.result?.channels;
  if (!Array.isArray(channels)) return [];
  const title = (b: unknown): string | undefined => {
    const t = b && typeof b === "object" ? (b as { title?: unknown }).title : undefined;
    return typeof t === "string" && t ? t : undefined;
  };
  const out: TvChannel[] = [];
  for (const c of channels as Array<Record<string, unknown> | null>) {
    if (!c || typeof c.channelid !== "number" || typeof c.label !== "string") continue;
    const num = typeof c.channelnumber === "number" || typeof c.channelnumber === "string" ? String(c.channelnumber) : "";
    out.push({ id: c.channelid, number: num, name: c.label, now: title(c.broadcastnow), next: title(c.broadcastnext) });
  }
  return out;
}

/**
 * Checks the PIN of the local MCP endpoint in constant time. An unset or invalid PIN means the endpoint is off.
 * @param configured The PIN the owner set (4 to 12 digits).
 * @param given The PIN the client sent.
 * @returns True only when both are valid and equal.
 */
export function tvMcpPinOk(configured: string | undefined, given: string | undefined): boolean {
  if (!configured || !/^\d{4,12}$/.test(configured) || typeof given !== "string") return false;
  let diff = configured.length ^ given.length;
  for (let i = 0; i < configured.length; i++) diff |= configured.charCodeAt(i) ^ (given.charCodeAt(i) || 0);
  return diff === 0;
}

/** The tools the local MCP endpoint lists. */
export const TV_MCP_TOOLS: ReadonlyArray<{ name: string; description: string }> = [
  { name: "tv_play_pause", description: "Play or pause the active media session." },
  { name: "tv_list_channels", description: "List the PVR channels from Kodi." },
];

/** One Watch Next entry (Android TV `WatchNextProgram`). */
export interface TvWatchNextEntry {
  title: string;
  /** 0 continue, 1 next, 2 new, 3 watchlist (`WATCH_NEXT_TYPE_*`). */
  watchNextType: 0 | 1 | 2 | 3;
  lastPlaybackPositionMillis: number;
  durationMillis: number;
  /** The deep link the home screen opens. */
  intentUri: string;
}

/**
 * Builds a Watch Next entry; position is clamped into the duration and a nearly finished item is dropped.
 * @param item The title, its position and duration in ms and its deep link.
 * @returns The entry, or null when there is nothing to continue (no duration, or over 95% watched).
 */
export function buildWatchNextEntry(item: {
  title: string;
  positionMs: number;
  durationMs: number;
  intentUri: string;
}): TvWatchNextEntry | null {
  if (!item.title.trim() || !(item.durationMs > 0)) return null;
  const pos = Math.min(Math.max(0, item.positionMs), item.durationMs);
  if (pos / item.durationMs > 0.95) return null;
  return {
    title: item.title.trim(),
    watchNextType: pos > 0 ? 0 : 1,
    lastPlaybackPositionMillis: Math.round(pos),
    durationMillis: Math.round(item.durationMs),
    intentUri: item.intentUri,
  };
}

/** The language of the remote card. */
export type TvLang = "he" | "en";

const TV_LABELS: Record<TvLang, Record<string, string>> = {
  en: { play: "Play", pause: "Pause", next: "Next", previous: "Previous", stop: "Stop", channels: "Channels", now: "Now", later: "Next" },
  he: { play: "נגן", pause: "השהה", next: "הבא", previous: "הקודם", stop: "עצור", channels: "ערוצים", now: "עכשיו", later: "אחר כך" },
};

/**
 * Labels and text direction for the TV remote / EPG card.
 * @param lang `he` (right to left) or `en` (left to right).
 */
export function tvRemoteLabels(lang: TvLang): { dir: "rtl" | "ltr"; labels: Record<string, string> } {
  return { dir: lang === "he" ? "rtl" : "ltr", labels: TV_LABELS[lang] };
}
