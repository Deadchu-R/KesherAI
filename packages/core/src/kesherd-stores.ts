/**
 * The app's side of the data group's switch (SD-44; kesherd's side is `port/stores_owner.rs`): which stores kesherd owns,
 * so the app never writes their files. A store is kesherd's when `kesherd.enabled` is on, `kesherd.owners.<id>` is
 * `kesherd` and kesherd took the store's lock when the app started. Turning a switch off gives the store back; turning
 * one on counts from the next start. A kesherd that does not answer at start leaves every store with the app.
 *
 * With the settings as they are no store is asked for, nothing is sent to kesherd and nothing changes.
 */
import { resolve } from "node:path";
import { askKesherdStore, type KesherdPortOptions } from "./kesherd-port.js";

/** The stores kesherd says are ready (SD-43), by what the app calls their files. */
const STORES = {
  prompts: "sd-prompts",
  canvas: "sd-canvases",
  "design-proposal": "sd-design-proposals",
  sheet: "sd-sheets",
  deck: "sd-decks",
  page: "sd-pages",
  idea: "sd-ideas",
  course: "sd-study",
  "study-goal": "sd-study",
  "study-prefs": "sd-study",
  "study-grades": "sd-study",
  "study-timetable": "sd-study",
  "study-energy": "sd-study",
  "study-activity": "sd-study",
  "study-recordings": "sd-study",
  "study-removed": "sd-study",
  "study-plans": "sd-study",
} as const;

/** Every store with its own `kesherd.owners` entry. */
const ALL_STORES: readonly string[] = [...new Set(Object.values(STORES))];

/** Stores with their own setting that the data switch leaves out: not whole yet (docs/RUST_SPLIT.md, SD-43). */
const NOT_SWITCHED: ReadonlySet<string> = new Set(["sd-study"]);

/** Their ids in `kesherd.owners`: what the data group's switch writes (rust-groups/data.ts). */
export const DATA_STORES: readonly string[] = ALL_STORES.filter((id) => !NOT_SWITCHED.has(id));

/** How often a kesherd that is still starting is asked, and the wait between. */
const TRIES = 6;
const WAIT_MS = 500;

/** What the switch needs of the app. */
export interface KesherdStoresOptions {
  /** `kesherd.enabled` and `kesherd.owners`, as they are now. */
  settings: () => { enabled?: boolean; owners?: Record<string, string> };
  /** Where kesherd is. */
  kesherd: () => KesherdPortOptions;
  /** The app's data folder. */
  dataDir: string;
  /** The wait between asks (tests). */
  waitMs?: number;
}

interface Claim {
  o: KesherdStoresOptions;
  /** The stores whose lock kesherd took. */
  held: Set<string>;
  asked: Promise<void>;
}

/** The claims of this process, by data folder. Only a start with a switch on makes one. */
const claims = new Map<string, Claim>();

/** Whether the settings now give a store to kesherd. */
function wanted(o: KesherdStoresOptions, id: string): boolean {
  const s = o.settings();
  return s.enabled === true && s.owners?.[id] === "kesherd";
}

/** Asks `/store/owners`; the stores kesherd owns and whether it holds each, undefined when it did not say. */
async function ask(o: KesherdStoresOptions, method: "GET" | "POST"): Promise<Array<{ id?: unknown; owner?: unknown; held?: unknown }> | undefined> {
  try {
    // Enabled even when the main toggle was just turned off: that is when kesherd must hear of it.
    const answer = await askKesherdStore(method, "/store/owners", undefined, o.dataDir, { ...o.kesherd(), enabled: true });
    if (answer?.status !== 200) return undefined;
    const { stores } = JSON.parse(answer.body) as { stores?: unknown };
    return Array.isArray(stores) ? stores : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The app's start: asks kesherd to take the stores the settings give it. Does nothing when they give none.
 *
 * @param o - Settings, where kesherd is and the data folder.
 * @returns Settles when kesherd answered or was given up on; writes wait for it where they must.
 */
export function startKesherdStores(o: KesherdStoresOptions): Promise<void> {
  const key = resolve(o.dataDir);
  claims.delete(key);
  const ids = ALL_STORES.filter((id) => wanted(o, id));
  if (!ids.length) return Promise.resolve();
  const held = new Set<string>();
  const run = async () => {
    for (let i = 0; i < TRIES; i++) {
      if (i) await new Promise((done) => setTimeout(done, o.waitMs ?? WAIT_MS));
      const stores = await ask(o, "POST");
      if (!stores) continue;
      for (const s of stores) if (typeof s.id === "string" && ids.includes(s.id) && s.owner === "kesherd" && s.held === true) held.add(s.id);
      if (held.size < ids.length) console.warn("[stores] kesherd did not take every store: the app keeps the others until it starts again.");
      return;
    }
    console.warn("[stores] kesherd did not answer: the app keeps the stores until it starts again.");
  };
  const asked = run();
  claims.set(key, { o, held, asked });
  return asked;
}

/**
 * After a switch was turned off (and saved): kesherd lets the lock go, and the app may write again.
 *
 * @param dataDir - The app's data folder.
 */
export async function kesherdStoresChanged(dataDir: string): Promise<void> {
  const claim = claims.get(resolve(dataDir));
  if (!claim) return;
  await claim.asked;
  if (![...claim.held].some((id) => !wanted(claim.o, id))) return;
  // Asked again at the next write until kesherd says it let go (or it is gone, and its locks with it).
  const stores = await ask(claim.o, "GET");
  for (const s of stores ?? []) if (typeof s.id === "string" && s.held === false) claim.held.delete(s.id);
}

/**
 * Whether kesherd owns a store now, so the app must not write it.
 *
 * @param dataDir - The app's data folder.
 * @param name - `prompts`, or a file's name at kesherd (`sheet/<id>`).
 * @returns True only for a store kesherd took at start and whose switch is still on.
 */
export async function kesherdKeeps(dataDir: string, name: string): Promise<boolean> {
  const claim = claims.get(resolve(dataDir));
  const kind = name.split("/")[0]!;
  if (!claim || !Object.hasOwn(STORES, kind)) return false;
  const id = STORES[kind as keyof typeof STORES];
  await claim.asked;
  if (!claim.held.has(id)) return false;
  if (wanted(claim.o, id)) return true;
  await kesherdStoresChanged(dataDir);
  return false;
}

/** What a caller gets when kesherd owns the store and did not make the change. */
export function storeNotSaved(): Error {
  return Object.assign(new Error("The new engine (Rust) keeps this and did not make the change, so nothing was saved. Try again, or turn the new engine off in Settings."), { statusCode: 503 });
}
