/**
 * The app's side of plugins run by kesherd (CX2.5, JSH-06; kesherd's side is `kc/plugins/link.rs`). The setting is
 * `app` unless it says `kesherd`, and then a plugin runs in the app's own {@link PluginProcess}, as before. The way
 * back: kesherd is told to stop them all, and the next load runs them here. A plugin also runs here when kesherd cannot
 * be reached, or when kesherd says so (one with model providers).
 *
 * Only plugins the owner installed (a folder directly in the user's plugin folder) go to kesherd, and only with the
 * connectors group chosen and its lock held, which kesherd's list of missing work keeps the app from taking
 * (docs/security/plugin-host.md). Shipped plugins and folders under development always run in the app.
 */
import type { CategoryDefinition } from "@kesher/shared";
import type { KesherTool } from "@kesher/plugin-sdk";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { KesherConfig } from "./config.js";
import { connectorsOwner } from "./kesherd-connectors.js";
import { askKesherdRoute } from "./kesherd-port.js";
import { kesherdTarget, type KesherdLink } from "./kesherd-probe.js";
import { PluginApprovals } from "./plugin-approvals.js";
import { PluginProcess, runnerFile, type PluginParts } from "./plugin-process.js";

/** Where plugins run. */
export type PluginsWhere = "app" | "kesherd";

/** Sends one command to kesherd and gives its answer. */
export type PluginLink = (command: Record<string, unknown>) => Promise<unknown>;

/** What the user agreed to when turning a plugin on: a hash of its folder and the permissions shown. */
export interface PluginApproval {
  fingerprint: string;
  permissions: string[];
}

/** What the app knows about a plugin it starts. */
export type PluginOptions = ConstructorParameters<typeof PluginProcess>[0];

/** A plugin that runs, here or in kesherd. */
export type RunningPlugin = Pick<PluginProcess, "start" | "stop" | "sandboxedFiles">;

interface Answer {
  ok?: boolean;
  error?: string;
  app?: boolean;
  files?: boolean;
  value?: unknown;
  tools?: Array<{ name: string; description?: string; inputSchema?: unknown }>;
  categories?: CategoryDefinition[];
  fingerprint?: string;
  permissions?: string[];
}

/** Bytes cross as `{"$bytes": base64}` (kc/plugins/bridge.mjs). */
function bytes(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(bytes);
  if (!v || typeof v !== "object") return v;
  const entries = Object.entries(v);
  if (entries.length === 1 && entries[0]![0] === "$bytes" && typeof entries[0]![1] === "string") return Buffer.from(entries[0]![1], "base64");
  return Object.fromEntries(entries.map(([k, x]) => [k, bytes(x)]));
}

async function ask(link: PluginLink, command: Record<string, unknown>): Promise<Answer> {
  const answer = (await link(command)) as Answer | undefined;
  if (answer?.ok !== true) throw new Error(answer?.error ?? "kesherd did not answer about the plugin.");
  return answer;
}

/**
 * The approval of a plugin's folder as it is now, to keep when the user turns it on.
 *
 * @param link - To kesherd.
 * @param dir - The plugin's folder.
 */
export async function approvePlugin(link: PluginLink, dir: string): Promise<PluginApproval> {
  const answer = await ask(link, { op: "approve", dir });
  return { fingerprint: answer.fingerprint!, permissions: answer.permissions! };
}

/**
 * The way back: kesherd ends every plugin's process.
 *
 * @param link - To kesherd.
 */
export async function stopKesherdPlugins(link: PluginLink): Promise<void> {
  await ask(link, { op: "stopAll" });
}

class KesherdPlugin implements RunningPlugin {
  sandboxedFiles = false;
  private local?: RunningPlugin;

  constructor(
    private readonly link: PluginLink,
    private readonly o: PluginOptions,
    private readonly approval: PluginApproval | undefined,
    private readonly inApp: (o: PluginOptions) => RunningPlugin,
  ) {}

  async start(timeoutMs?: number): Promise<PluginParts> {
    let answer: Answer | undefined;
    try {
      answer = (await this.link({ op: "start", id: this.o.id, dir: this.o.dir, dataDir: this.o.dataDir, settings: this.o.settings, approval: this.approval ?? null })) as Answer;
    } catch (err) {
      this.o.log("warn", `kesherd could not be reached (${(err as Error).message}); the plugin runs in the app.`);
      // The start may still be on its way there: it must not run in both places.
      await this.link({ op: "stop", id: this.o.id }).catch(() => undefined);
    }
    // A refusal is final: only "not here" and no answer at all send the plugin to the app.
    if (answer && answer.ok !== true) throw new Error(answer.error ?? "kesherd refused the plugin.");
    if (!answer || answer.app) {
      this.local = this.inApp(this.o);
      const parts = await this.local.start(timeoutMs);
      this.sandboxedFiles = this.local.sandboxedFiles;
      return parts;
    }
    this.sandboxedFiles = answer.files === true;
    return { tools: (answer.tools ?? []).map((t) => this.tool(t)), categories: answer.categories ?? [], factories: [] };
  }

  private tool(t: { name: string; description?: string; inputSchema?: unknown }): KesherTool {
    return {
      name: t.name,
      description: t.description ?? "",
      inputSchema: (t.inputSchema ?? { type: "object" }) as KesherTool["inputSchema"],
      run: async (input, signal) => {
        if (signal?.aborted) throw new Error("Cancelled");
        const callId = randomUUID();
        const cancel = () => void this.link({ op: "cancel", callId }).catch(() => undefined);
        signal?.addEventListener("abort", cancel, { once: true });
        try {
          return bytes((await ask(this.link, { op: "call", id: this.o.id, callId, name: t.name, input })).value) as Awaited<ReturnType<KesherTool["run"]>>;
        } finally {
          signal?.removeEventListener("abort", cancel);
        }
      },
    };
  }

  async stop(): Promise<void> {
    if (this.local) return this.local.stop();
    // A kesherd that is gone runs nothing, and stopping must not fail the app's own reload or shutdown.
    await ask(this.link, { op: "stop", id: this.o.id }).catch((err: Error) => this.o.log("warn", `kesherd did not confirm the stop: ${err.message}`));
  }
}

/**
 * The plugin, where the setting says.
 *
 * @param options - The plugin, as {@link PluginProcess} takes it.
 * @param kesherd - The setting, the link and the plugin's approval; absent or `app`: it runs in the app.
 * @param inApp - How the app runs one (tests give a fake).
 */
export function runningPlugin(
  options: PluginOptions,
  kesherd?: { where?: PluginsWhere; link?: PluginLink; approval?: PluginApproval },
  inApp: (o: PluginOptions) => RunningPlugin = (o) => new PluginProcess(o),
): RunningPlugin {
  if (kesherd?.where !== "kesherd" || !kesherd.link) return inApp(options);
  return new KesherdPlugin(kesherd.link, options, kesherd.approval, inApp);
}

/** What the app's plugin host asks, so that plugins can run in kesherd. */
export interface PluginKeeper {
  /** The plugin, where it runs. */
  run(options: PluginOptions, dev: boolean): Promise<RunningPlugin>;
  /** The owner turned it on, at the computer: what was agreed to is kept. `shown` is the permissions they saw. */
  turnedOn(id: string, dir: string, shown: string[]): Promise<void>;
  /** Turned off, installed again, updated or removed: nothing stays agreed to. */
  forget(id: string): Promise<void>;
  /** The plugins leave kesherd. True when some were there, so the app has to load them again. */
  release(): Promise<boolean>;
}

/** What {@link pluginKeeper} needs. */
export interface PluginKeeperOptions {
  /** The connectors group's switch, as the settings are now. */
  chosen: () => boolean;
  link: PluginLink;
  approvals: Pick<PluginApprovals, "get" | "set">;
  /** The user's plugin folder: only what is directly in it goes to kesherd. */
  pluginsDir: string;
  /** Gives the group's lock back. */
  giveBack: () => Promise<unknown>;
  /** How the app runs one (tests give a fake). */
  inApp?: (o: PluginOptions) => RunningPlugin;
}

/**
 * The keeper of plugins over a link to kesherd.
 *
 * @param o - The switch, the link and the approvals.
 */
export function pluginKeeper(o: PluginKeeperOptions): PluginKeeper {
  const inApp = o.inApp ?? ((options: PluginOptions) => new PluginProcess(options));
  const installed = (dir: string) => dirname(resolve(dir)) === resolve(o.pluginsDir);
  /** kesherd may be running some. */
  let there = false;
  /** Counts what was decided about each plugin, so an approval still on its way does not undo a later decision. */
  const decided = new Map<string, number>();
  const decide = (id: string) => {
    const n = (decided.get(id) ?? 0) + 1;
    decided.set(id, n);
    return n;
  };
  return {
    async run(options, dev) {
      if (dev || !o.chosen() || !installed(options.dir)) return inApp(options);
      there = true;
      const approval = await o.approvals.get(options.id);
      return runningPlugin(options, { where: "kesherd", link: o.link, ...(approval ? { approval } : {}) }, inApp);
    },
    async turnedOn(id, dir, shown) {
      const mine = decide(id);
      // Whatever was agreed to before does not carry over.
      await o.approvals.set(id, undefined);
      if (!o.chosen() || !installed(dir)) return;
      // Without an answer nothing is kept, and kesherd then refuses the plugin until it is turned on again.
      const approval = await approvePlugin(o.link, dir).catch(() => undefined);
      // A permission the owner was not shown is not agreed to.
      if (approval && decided.get(id) === mine && approval.permissions.every((p) => shown.includes(p))) await o.approvals.set(id, approval);
    },
    async forget(id) {
      decide(id);
      await o.approvals.set(id, undefined);
      // It may run there although this app holds no handle of it (an app that restarted).
      if (o.chosen()) await o.link({ op: "stop", id }).catch(() => undefined);
    },
    async release() {
      if (!there) return false;
      await stopKesherdPlugins(o.link).catch(() => undefined);
      await o.giveBack();
      there = false;
      return true;
    },
  };
}

/** kesherd's route for {@link PluginLink}; it takes the app alone. */
const ROUTE = "/api/connectors/plugins";
/** A start allows 30 s (and the first one asks Node what it can do); a call 10 minutes. */
const START_WAIT_MS = 45_000;
const CALL_WAIT_MS = 10 * 60_000 + 10_000;

/** What the app has, to build {@link pluginKeeper} from. */
export interface AppPluginsOptions {
  /** The settings, read at every use. */
  config: { kesherd: Pick<KesherConfig["kesherd"], "enabled" | "owners" | "url"> };
  dataDir: string;
  pluginsDir: string;
  link?: () => KesherdLink | undefined;
  fetch?: typeof fetch;
}

/**
 * {@link pluginKeeper} with the app's settings, kesherd's route, the connectors lock and the approvals file.
 *
 * @param o - The settings, folders and link.
 */
export function appPlugins(o: AppPluginsOptions): PluginKeeper {
  const lock = connectorsOwner({ config: o.config, dataDir: o.dataDir, ...(o.link ? { link: o.link } : {}), ...(o.fetch ? { fetch: o.fetch } : {}) });
  return pluginKeeper({
    chosen: () => o.config.kesherd.enabled === true && o.config.kesherd.owners?.connectors === "kesherd",
    link: async (command) => {
      // Approving and starting need the group; ending needs nothing, and kesherd itself refuses a call without it.
      if ((command.op === "approve" || command.op === "start") && !(await lock.take())) throw new Error("kesherd does not have the plugins.");
      const app = o.link?.();
      const where = { enabled: true, target: kesherdTarget(o.config.kesherd, process.env), ...(app ? { link: app } : {}), ...(o.fetch ? { fetch: o.fetch } : {}), timeoutMs: command.op === "call" ? CALL_WAIT_MS : START_WAIT_MS };
      const text = await askKesherdRoute(ROUTE, o.dataDir, where, {}, { method: "POST", body: command });
      if (text === undefined) throw new Error("kesherd did not answer about the plugin.");
      return JSON.parse(text) as unknown;
    },
    approvals: new PluginApprovals(join(o.dataDir, "plugin-approvals.json")),
    pluginsDir: o.pluginsDir,
    giveBack: () => lock.giveBack(),
  });
}

/**
 * What kesherd's environment needs to run plugins: the app's own Node and runner. Set by whoever starts kesherd, so no
 * request names a program. The built runner is copied beside kesherd's state, a real file that stays (in the installed
 * app it is inside an archive, and a temp copy is swept away).
 *
 * @param dataDir - The app's data folder.
 * @param node - The Node to run plugins with (the app's).
 * @returns The variables; none when the copy could not be made.
 */
export function kesherdPluginEnv(dataDir: string, node: string = process.execPath): Record<string, string> {
  try {
    const source = runnerFile();
    let runner = source.file;
    if (!source.ts) {
      runner = resolve(dataDir, "kesherd", "plugin-runner.mjs");
      mkdirSync(dirname(runner), { recursive: true });
      writeFileSync(runner, readFileSync(source.file), { mode: 0o600 });
    }
    return { KESHER_PLUGIN_NODE: node, KESHER_PLUGIN_RUNNER: runner };
  } catch {
    return {};
  }
}
