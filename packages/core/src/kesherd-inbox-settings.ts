/**
 * Settings > Task inbox through kesherd's patch (K98, design D3): the fields that only set a limit, a time or a model.
 * A field that decides whether a task may start, what it may touch, whether it asks first or which service may train
 * on it is not listed, so no patch can change it: `PUT /api/task-inbox/settings` does those itself.
 */
import { changeFromKesherd, type Allowed } from "./kesherd-settings.js";
import type { KesherServices } from "./services.js";

/** What a patch may change at all: `true` is a field, a list names a section's fields. */
const MOVED: Readonly<Record<string, true | readonly string[]>> = {
  fetchMinutes: true,
  maxMinutes: true,
  stallMinutes: true,
  maxRequests: true,
  gpuBusyPercent: true,
  hangMinutes: true,
  moveStaleHours: true,
  localThinking: true,
  model: true,
  stuckStop: ["minutes"],
  opencode: ["small", "strong", "dailyCap", "thinking"],
  ghostcli: ["parallel", "hours", "dailyCap", "models", "thinking"],
  geminiCode: ["dailyCap", "model", "thinking"],
  geminiChat: ["dailyCap"],
  claude: ["fiveHourMax", "weekMax", "maxTurns", "maxTokens", "sameFailureStop", "model", "effort"],
};

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The listed fields this request names: a patch may touch nothing the user did not ask to change. */
function asked(body: Record<string, unknown>): Record<string, Allowed> | undefined {
  const out: Record<string, Allowed> = {};
  for (const [key, value] of Object.entries(body)) {
    const may = Object.hasOwn(MOVED, key) ? MOVED[key] : undefined;
    if (may === true) out[key] = true;
    else if (may && isObject(value) && Object.keys(value).every((f) => may.includes(f))) out[key] = Object.fromEntries(Object.keys(value).map((f) => [f, true as const]));
    else return undefined;
  }
  return out;
}

/**
 * Applies a settings change through kesherd's patch, when the whole request is one kesherd may answer.
 *
 * @param body - The request's body.
 * @param s - The services.
 * @returns True when the settings in memory were changed (the caller saves); false when the route must do it itself.
 */
export async function inboxSettingsFromKesherd(body: unknown, s: Pick<KesherServices, "config" | "paths" | "kesherd">): Promise<boolean> {
  const fields = isObject(body) ? asked(body) : undefined;
  if (!fields) return false;
  return changeFromKesherd("/api/task-inbox/settings", body, { taskInbox: fields }, s);
}
