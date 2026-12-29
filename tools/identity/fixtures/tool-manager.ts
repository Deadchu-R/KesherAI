/**
 * The stand-ins of the tool recordings (`tool-lists.ts`, `tool-specs-rest.ts`): a conversation manager in a throwaway
 * home folder, as if on Linux, and the table of the distinct tool specs it offered. Importing it sets that up.
 */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "../../../packages/agent/src/index.js";

export type Obj = Record<string, unknown>;

export const home = await mkdtemp(join(tmpdir(), "tool-lists-"));
Object.assign(process.env, { HOME: home, USERPROFILE: home });
for (const k of Object.keys(process.env)) if (/^KESHER/i.test(k) && k !== "KESHER_GOLDEN_DIR") delete process.env[k];
// The same answers on every computer: set before the modules read it.
Object.defineProperty(process, "platform", { get: () => "linux", configurable: true });
const { ConversationManager } = await import("../../../packages/core/src/conversations.js");
const { KesherConfigSchema } = await import("../../../packages/core/src/config.js");

export const tool = (name: string, risk: AgentTool["risk"] = "read"): AgentTool => ({ risk, spec: { name, description: `made-up ${name}`, inputSchema: { type: "object", properties: {} } }, run: async () => ({ output: "" }) });

export interface Chat {
  kind: "chat" | "code";
  source?: string;
  projectId?: string;
  workspace?: string;
  toolsOff?: string[];
  incognito?: boolean;
  modelId?: string;
}

/** One manager over stand-ins; `parts` are the optional dependencies, `config` the settings changed from the defaults. */
export function manager(parts: Obj = {}, config: Obj = {}, chat?: Chat) {
  const devices = (parts.devices as boolean) ? [{ provider: { id: "device-example", name: "Example PC (your computer)" } }] : [];
  const deps = {
    registry: {
      list: () => devices,
      permitted: () => true,
      listAllModels: async () => ({ models: [], errors: [] }),
      resolve: () => {
        throw new Error("no model");
      },
      awayReason: () => undefined,
    },
    library: { summary: () => (chat ? { id: "chat-1", title: "Example", ...chat } : undefined), getProject: () => ({ workspace: chat?.workspace }) },
    assets: { save: async () => ({ id: "asset-1" }), get: async () => undefined },
    plugins: { tools: new Map(), hooks: {}, fileOf: () => undefined, agents: () => [] },
    config: { ...KesherConfigSchema.parse({}), ...config },
    outputsDir: join(home, "outputs"),
    ...parts,
  };
  const m = new ConversationManager(deps as never) as unknown as { toolsFor(kind: string, id?: string): { tools: AgentTool[]; notes: string[] }; guestTurns: Map<string, { name: string; tools: boolean }> };
  return m;
}

export const specs = new Map<string, Obj>();
const variants = new Map<string, string[]>();
/** The tool's entry in `specs`: its name, or `name#n` when the same name reads differently elsewhere. */
export function keyOf(t: AgentTool): string {
  const spec = { risk: t.risk, description: t.spec.description, inputSchema: t.spec.inputSchema };
  const text = JSON.stringify(spec);
  const seen = variants.get(t.spec.name) ?? [];
  let n = seen.indexOf(text);
  if (n < 0) {
    n = seen.push(text) - 1;
    variants.set(t.spec.name, seen);
    specs.set(n ? `${t.spec.name}#${n + 1}` : t.spec.name, spec);
  }
  return n ? `${t.spec.name}#${n + 1}` : t.spec.name;
}
