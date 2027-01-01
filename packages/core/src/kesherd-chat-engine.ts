/**
 * The app's side of the `turns.owner` lock (CP9.1; kesherd's is `port/chat_engine.rs`). The app runs every chat turn,
 * answers every approval and saves every rule, whatever the settings say: kesherd cannot run the model, the tools or
 * the approvals yet, so this never asks it to take the group. When `kesherd.owners.turns` says kesherd and it holds
 * the lock anyway (left by another version of the app), the app asks for it back.
 */
import type { KesherConfig } from "./config.js";
import { askKesherdRoute, type KesherdPortOptions } from "./kesherd-port.js";
import { kesherdTarget, type KesherdLink } from "./kesherd-probe.js";

/** What the start of the app reads. */
export interface ChatEngineStart {
  config: Pick<KesherConfig, "kesherd">;
  dataDir: string;
  link?: KesherdLink;
  /** A self-work worker keeps its own chats and asks nothing. */
  worker?: boolean;
  /** Tests. */
  fetch?: typeof fetch;
}

const PATH = "/api/turns/owner";

/** kesherd's answer: who it says holds the group, and the parts it does not run. */
function parse(text: string | undefined): { owner: unknown; closed: string[] } | undefined {
  if (text === undefined) return undefined;
  try {
    const { owner, closed } = JSON.parse(text) as { owner?: unknown; closed?: unknown };
    return { owner, closed: Array.isArray(closed) ? closed.filter((c): c is string => typeof c === "string") : [] };
  } catch {
    return undefined;
  }
}

/**
 * Call once when the app starts. With the settings off nothing is asked.
 *
 * @param o - The settings as the app started, and where kesherd is.
 * @returns Nothing when the settings do not choose kesherd; else the parts kesherd says it does not run (empty when it
 *   did not answer). The turns stay with the app either way.
 */
export async function keepTurnsWithApp(o: ChatEngineStart): Promise<readonly string[] | undefined> {
  if (o.worker || o.config.kesherd.enabled !== true || o.config.kesherd.owners?.["turns"] !== "kesherd") return undefined;
  const options: KesherdPortOptions = { enabled: true, target: kesherdTarget(o.config.kesherd, process.env), ...(o.link ? { link: o.link } : {}), ...(o.fetch ? { fetch: o.fetch } : {}) };
  const state = parse(await askKesherdRoute(PATH, o.dataDir, options));
  if (state?.owner === "kesherd") await askKesherdRoute(PATH, o.dataDir, options, {}, { method: "POST", body: { owner: "app" } });
  console.warn(`[chat-engine] the chat turns stay with the app: the new engine does not run them yet${state?.closed.length ? ` (${state.closed.join(", ")})` : ""}.`);
  return state?.closed ?? [];
}
