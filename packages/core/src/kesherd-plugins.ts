/**
 * The app's side of plugins run by kesherd (CX2.5, JSH-06; kesherd's side is `kc/plugins/link.rs`). The setting is
 * `app` unless it says `kesherd`, and then a plugin runs in the app's own {@link PluginProcess}, as before. The way
 * back: kesherd is told to stop them all, and the next load runs them here. A plugin also runs here when kesherd cannot
 * be reached, or when kesherd says so (one with model providers).
 *
 * Nothing imports this yet: there is no route to kesherd for it, and the security review
 * (docs/security/plugin-host.md) leaves the owner a decision first.
 */
import type { CategoryDefinition } from "@kesher/shared";
import type { KesherTool } from "@kesher/plugin-sdk";
import { randomUUID } from "node:crypto";
import { PluginProcess, type PluginParts } from "./plugin-process.js";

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
    await ask(this.link, { op: "stop", id: this.o.id });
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
