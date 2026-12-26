/**
 * The switch of slice 3.7.4 (docs/KESHERD.md "3.7.4 part 3"): whether kesherd's `SessionHost` owns the open chats. Read
 * once when the app starts, from `kesherd.enabled` and `kesherd.sessions`, and never changed by a request that fails:
 * either this kesherd serves the sessions when the first chat opens, and it owns them for the run, or the app does.
 */
import type { KesherConfig } from "./config.js";
import type { ConversationDeps } from "./conversation-deps.js";
import type { KesherdLink } from "./kesherd-probe.js";
import { kesherdTarget } from "./kesherd-probe.js";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { kesherdSessionHost, type SessionHostClient } from "./kesherd-session-host.js";

/** How often a kesherd that is still starting is asked, and the wait between. */
const TRIES = 6;
const WAIT_MS = 500;

/** What the switch reads. */
export interface SessionHostSwitch {
  config: Pick<KesherConfig, "kesherd">;
  dataDir: string;
  link?: KesherdLink;
  /** A self-work worker keeps its own chats. */
  worker?: boolean;
  /** fetch and the wait between asks (tests). */
  fetch?: typeof fetch;
  waitMs?: number;
}

/**
 * @param o - The settings as the app started, and where kesherd is.
 * @returns The manager's `sessionHost`, or nothing when the setting is off.
 */
export function sessionHostSwitch(o: SessionHostSwitch): Pick<ConversationDeps, "sessionHost"> {
  if (o.worker || o.config.kesherd.enabled !== true || o.config.kesherd.sessions !== true) return {};
  // As at start: a later change of the settings applies when the app starts again.
  const options: KesherdPortOptions = { enabled: true, target: kesherdTarget(o.config.kesherd, process.env), ...(o.link ? { link: o.link } : {}), ...(o.fetch ? { fetch: o.fetch } : {}) };
  const client = kesherdSessionHost(o.dataDir, () => options);
  let chosen: Promise<SessionHostClient | undefined> | undefined;
  const choose = async () => {
    for (let i = 0; i < TRIES; i++) {
      if (await client.ready()) return client;
      await new Promise((done) => setTimeout(done, o.waitMs ?? WAIT_MS));
    }
    console.warn("[session-host] kesherd did not answer: the app keeps the chats until it starts again.");
    return undefined;
  };
  return { sessionHost: () => (chosen ??= choose()) };
}
