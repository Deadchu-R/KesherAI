/**
 * The app's side of the models group (MD-54): who runs the engines that take the graphics card.
 *
 * The app keeps them unless kesherd says it runs them AND takes the app's engine key. kesherd loads nothing without that
 * key, and the app loads nothing on the card after handing it over, so there is one engine and never two. The key is
 * made anew at each start and goes to kesherd in memory only (RUST_DECISIONS 2), on this computer.
 *
 * kesherd answers these routes only with the models chosen for it, the app's data folder named and its owner lock held
 * (kesherd's port/models_engines.rs). While the group is not ready (rust-groups/models.ts) the app asks nothing and hands
 * over no key, whatever the settings file says.
 */
import { randomBytes } from "node:crypto";
import type { KesherConfig } from "./config.js";
import type { LoadReason } from "./llamacpp.js";
import { askKesherdRoute, type KesherdPortOptions, type KesherdRequest } from "./kesherd-port.js";
import { isLoopbackUrl, kesherdTarget, type KesherdLink } from "./kesherd-probe.js";
import { applyModelSettings } from "./rust-groups/models-settings.js";
import { models } from "./rust-groups/models.js";

const STATE = "/api/engines/app";
const KEY = "/api/engines/app/key";
const OUTBOX = "/api/engines/app/outbox";
const LOAD = "/api/engines/app/load";
const STOP = "/api/engines/app/stop";
const VIEW = "/api/engines/llamacpp";
/** Well inside kesherd's lease of the key (60 s). */
const EVERY_MS = 5_000;
/** What the local connection points at while kesherd has no engine: port 0 takes no request, and there is no key. */
const NOWHERE = "http://127.0.0.1:0/v1";
/** A load takes minutes. */
const LOAD_MS = 15 * 60_000;

/** What the app's side needs. */
export interface ModelsEngineOptions {
  /** The app's settings, changed in place by kesherd's waiting changes. */
  config: KesherConfig;
  dataDir: string;
  link?: () => KesherdLink | undefined;
  /** A self-work worker asks nothing. */
  worker?: boolean;
  /** Saves the settings. */
  save: () => Promise<void>;
  /** Registers kesherd's engine as the local model connection; the address moves with each load. */
  register: (baseUrl: string, apiKey: string) => void;
  /** Tests. */
  ready?: boolean;
  /** Tests. */
  fetch?: typeof fetch;
  everyMs?: number;
}

/** Who has the engines, for this run of the app. */
export interface ModelsEngine {
  /** Resolves once it is known: true when kesherd runs them. */
  hosted: () => Promise<boolean>;
  /** Loads a model in kesherd. Only when {@link hosted}; `game`: whether a game runs. Throws when kesherd did not. */
  load: (modelPath: string, why: LoadReason, game: boolean) => Promise<void>;
  /** Unloads kesherd's models. Nothing while the app has the engines. Throws when kesherd did not answer. */
  stop: () => Promise<void>;
  /** Whether kesherd had a model loaded at the last look. */
  running: () => boolean;
  /** kesherd's engine as the Models page shows it; undefined when it did not answer. */
  view: () => Promise<Record<string, unknown> | undefined>;
  /** One round: the key again if kesherd lost it, the address, the waiting settings. */
  sync: () => Promise<void>;
  /** The app is closing: kesherd forgets the key and stops its engines. */
  close: () => Promise<void>;
}

function parse(text: string | undefined): Record<string, unknown> | undefined {
  if (text === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Call once when the app starts, before anything can load a model.
 *
 * @param o - Settings, where kesherd is, and how to save and register.
 * @returns Nothing when the group is not ready or the settings leave the models with the app: nothing is asked then.
 */
export function modelsEngine(o: ModelsEngineOptions): ModelsEngine | undefined {
  const { config } = o;
  if (o.worker || !(o.ready ?? models.ready) || config.kesherd.enabled !== true || config.kesherd.owners?.["models"] !== "kesherd") return undefined;
  const key = randomBytes(32).toString("hex");
  const ask = async (path: string, send?: KesherdRequest, timeoutMs?: number) => {
    const link = o.link?.();
    const options: KesherdPortOptions = { enabled: true, target: kesherdTarget(config.kesherd, process.env), ...(link ? { link } : {}), ...(o.fetch ? { fetch: o.fetch } : {}), ...(timeoutMs ? { timeoutMs } : {}) };
    return parse(await askKesherdRoute(path, o.dataDir, options, {}, send));
  };
  const give = async () => (await ask(KEY, { method: "POST", body: { key } }))?.["ok"] === true;
  const goodbye = () => ask(KEY, { method: "DELETE", body: {} });
  let mine = false;
  let closed = false;
  let timer: NodeJS.Timeout | undefined;
  let address = "";
  let running = false;

  const started = (async () => {
    if ((await ask(STATE))?.["hosted"] !== true) return false;
    if (await give()) return (mine = true);
    // kesherd may have taken it and the answer was lost: it must not hold a key while the app loads.
    await goodbye();
    return false;
  })();

  // A port an engine left is free for any program: the key and the chats must not go there.
  const drop = () => {
    if (!address) return;
    o.register(NOWHERE, "");
    address = "";
  };

  const round = async () => {
    if (!(await started) || closed) return;
    const state = await ask(STATE);
    // No answer: the engine may be gone. The next answer registers it again.
    if (!state) return drop();
    const baseUrl = state["baseUrl"];
    running = typeof baseUrl === "string" && baseUrl !== "";
    // The provider gets the key and the chats: an engine on this computer only.
    if (typeof baseUrl !== "string" || !isLoopbackUrl(baseUrl)) drop();
    else if (baseUrl !== address) {
      o.register(baseUrl, key);
      address = baseUrl;
    }
    if (state["keyHeld"] === false && !(await give())) return drop();
    const applied = applyModelSettings(config, await ask(OUTBOX));
    if (!applied) return;
    // Saved first: a change kesherd forgot and the app lost would be gone.
    await o.save();
    await ask(OUTBOX, { method: "POST", body: { seq: applied } });
  };
  // One round at a time: a slow save must not be overtaken.
  let last: Promise<void> = Promise.resolve();
  const sync = () => (last = last.then(round).catch((err: Error) => console.warn(`[models-engine] ${err.message}`)));

  void started.then((yes) => {
    if (!yes) return console.warn("[models-engine] the local models stay with the app: the new engine does not run them yet.");
    if (closed) return;
    void sync();
    timer = setInterval(() => void sync(), o.everyMs ?? EVERY_MS);
    timer.unref();
  });

  return {
    hosted: () => started,
    load: async (modelPath, why, game) => {
      const body = { modelPath, kind: why.kind, ...(why.byUser ? { byUser: true } : {}), game };
      const answer = await ask(LOAD, { method: "POST", body }, LOAD_MS);
      if (answer?.["ok"] !== true) throw new Error(typeof answer?.["error"] === "string" ? answer["error"] : "The new engine did not load the model. See its log, or give the local models back to the app.");
      await sync();
    },
    stop: async () => {
      if (!(await started) || closed) return;
      if ((await ask(STOP, { method: "POST", body: {} }))?.["ok"] !== true) throw new Error("The new engine did not answer, so its model may still be loaded.");
      running = false;
      await sync();
    },
    running: () => running,
    view: () => ask(VIEW),
    sync,
    close: async () => {
      closed = true;
      if (timer) clearInterval(timer);
      await last;
      drop();
      if (mine || (await started)) await goodbye();
    },
  };
}
