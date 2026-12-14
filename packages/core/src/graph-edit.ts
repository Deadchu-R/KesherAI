import type { ProviderRegistry } from "@kesher/providers";
import type { AgentTool } from "@kesher/agent";
import { modelTurnFor } from "./model-turn.js";
import { blueprintPrompt, parseOps, unityPrompt, type BlueprintJson, type UnrealBridge } from "./unreal-bridge.js";
import { blueprintToCode, changeLine, codeText, proposalItems, summarizeChange, type BpDoc, type CodeNode, type GraphChange, type Proposal } from "@kesher/shared";
import type { UnityCli } from "./unity-cli.js";
import { describeRun, runBlueprintTest } from "./blueprint-test.js";

type Bridge = UnrealBridge | UnityCli;

/** What changing a graph in words came back with. */
export interface GraphEdit {
  ops: unknown[];
  note: string;
  applied: boolean;
  queued?: string;
  result?: { results: Array<{ ok: boolean; error?: string }>; failed: number };
  compile?: { ok: boolean; messages: Array<{ severity: string; text: string }> };
  /** What the change did to the graph (nodes added, removed, changed; links), when the graph could be read after it. */
  change?: GraphChange;
  /** Set when only a proposal was asked for: the changes, not applied. */
  proposal?: Proposal;
}

/**
 * Changes an Unreal Blueprint or a Unity Script/State Graph as asked in
 * words: a model writes the operations (checked by parseOps), the bridge
 * applies them in the editor as one undo step and compiles. Unreal with the
 * editor closed: the change waits in the queue and applies when it opens.
 * Shared by the Unreal/Unity pages and the chat's graph tools.
 */
export async function editGraph(
  kind: "unreal" | "unity",
  b: Bridge,
  registry: ProviderRegistry,
  modelId: string,
  opts: { path: string; graph?: string; request: string; signal: AbortSignal; /** The exact operations (the user accepted them in the chat's graph panel): no model writes them. */ ops?: unknown[]; /** Only write the changes down for review; apply nothing. */ propose?: boolean },
): Promise<GraphEdit> {
  const { graph: g } = await b.graph(opts.path);
  const graphName = opts.graph || g.graphs[0]?.name || "EventGraph";
  // Operations given by the caller go through the same check as a model's (parseOps drops what is not an operation).
  const text = opts.ops
    ? JSON.stringify({ ops: opts.ops.slice(0, 500), note: "Applied the accepted changes." })
    : (await modelTurnFor(registry, modelId)({ messages: kind === "unreal" ? blueprintPrompt(g, graphName, opts.request) : unityPrompt(g, opts.request), tools: [] }, AbortSignal.any([opts.signal, AbortSignal.timeout(300_000)]), () => undefined)).text;
  const { ops, note } = parseOps(text);
  if (!ops.length) return { ops, note: note || "Nothing to change.", applied: false };
  if (opts.propose) return { ops, note, applied: false, proposal: { path: opts.path, graph: graphName, kind, note, items: proposalItems(g as unknown as BpDoc, graphName, ops) } };
  if (kind === "unreal" && !b.connected && (b as UnrealBridge).available) {
    // Unreal is closed: one headless editor start applies, compiles (and saves) the change and reads the graph back.
    const u = b as UnrealBridge;
    // When the headless editor cannot start (no engine here, an older plugin), the change waits for Unreal as before.
    const answers = await u.offline([{ cmd: "apply", path: opts.path, graph: graphName, ops }, { cmd: "compile", path: opts.path }, { cmd: "graph", path: opts.path }]).catch(() => undefined);
    if (answers) {
      const [applied, compiled, read] = answers;
      if (!applied?.ok) throw new Error(applied?.error ?? "Unreal could not apply the change.");
      if (read?.ok) await u.remember(opts.path, read.result as BlueprintJson);
      const change = read?.ok ? changeOf(kind, g, read.result as BlueprintJson, graphName) : undefined;
      return { ops, note, applied: true, ...(change ? { change } : {}), result: applied.result as { results: Array<{ ok: boolean; error?: string }>; failed: number }, ...(compiled?.ok ? { compile: compiled.result as { ok: boolean; messages: Array<{ severity: string; text: string }> } } : {}) };
    }
  }
  if (kind === "unreal" && !b.connected) {
    const project = (await b.project()) ?? "Project";
    const queued = await (b as UnrealBridge).enqueue({ project, path: opts.path, graph: graphName, ops, request: opts.request });
    return { ops, note, applied: false, queued: queued.id };
  }
  const result = await b.request<{ results: Array<{ ok: boolean; error?: string }>; failed: number }>("apply", { path: opts.path, graph: graphName, ops: kind === "unity" ? JSON.stringify(ops) : ops }, kind === "unity" ? 120_000 : 30_000);
  const compile = await b.request<{ ok: boolean; messages: Array<{ severity: string; text: string }> }>("compile", { path: opts.path }).catch(() => undefined);
  const after = await b.graph(opts.path).then((r) => r.graph, () => undefined);
  const change = after ? changeOf(kind, g, after, graphName) : undefined;
  return { ops, note, applied: true, ...(change ? { change } : {}), result, ...(compile ? { compile } : {}) };
}

/** What a change did, from the graph before and after (undefined when the graphs cannot be compared). */
function changeOf(kind: "unreal" | "unity", before: BlueprintJson, after: BlueprintJson, graph: string): GraphChange | undefined {
  try {
    return summarizeChange(before as unknown as BpDoc, after as unknown as BpDoc, graph, kind);
  } catch {
    return undefined;
  }
}

/**
 * Chat tools for the graphs: list them, read one, and change one in words
 * (Unreal Blueprints through the KesherAI Bridge plugin; Unity Script and
 * State Graphs through Unity's CLI and the KesherAI Bridge package).
 */
export function graphTools(kind: "unreal" | "unity", b: Bridge, registry: ProviderRegistry, modelId: () => string | undefined, saveImage?: (png: Buffer) => Promise<string>): AgentTool[] {
  const what = kind === "unreal" ? "Unreal Blueprint" : "Unity Script Graph or State Graph";
  const pre = kind === "unreal" ? "unreal" : "unity";
  const tools: AgentTool[] = [
    {
      risk: "read",
      spec: {
        name: `${pre}_list_graphs`,
        description: `List the ${what}s in the user's ${kind === "unreal" ? "Unreal" : "Unity"} project (path, name, parent).`,
        inputSchema: { type: "object", properties: { filter: { type: "string", description: "Part of a name, to narrow the list." } } },
      },
      run: async (input) => {
        const r = await b.list();
        const f = String(input.filter ?? "").toLowerCase();
        const rows = r.blueprints.filter((x) => !f || x.name.toLowerCase().includes(f)).slice(0, 200);
        return { output: `${r.project ? `Project ${r.project}` : "No project"}${r.offline ? " (editor closed: saved copies)" : ""}\n${rows.map((x) => `${x.path}${x.parent ? ` (${x.parent})` : ""}`).join("\n") || "None."}` };
      },
    },
    {
      risk: "read",
      spec: {
        name: `${pre}_read_graph`,
        description: `Read one ${what} as code: each event a block, its nodes in the order they run, wired values as arguments (much shorter than a node list).`,
        inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      },
      run: async (input) => {
        const { graph: g, offline } = await b.graph(String(input.path ?? ""));
        // The graph as code (the page's Code view): fewer tokens than every node, pin and link, and easier to follow.
        const lines = g.graphs.map((gr) => `## ${gr.name}${gr.kind ? ` (${gr.kind})` : ""}\n${codeText(blueprintToCode(gr.nodes as CodeNode[]))}`);
        const vars = g.variables?.length ? `Variables: ${g.variables.map((v) => `${v.name}: ${v.type}`).join(", ")}\n` : "";
        const out = `${vars}${lines.join("\n")}${offline ? "\n(saved copy: the editor is closed)" : ""}`;
        return { output: out.length > 9000 ? `${out.slice(0, 9000)}\n… (cut)` : out };
      },
    },
    {
      risk: "write",
      spec: {
        name: `${pre}_change_graph`,
        description: `Change one ${what} as the user asked, in words (e.g. "on BeginPlay print Hello, and if Open is true call OpenDoor"). It is applied in the open editor as one undo step and compiled${kind === "unreal" ? "; with Unreal closed it waits and applies when the project opens" : ""}. Report the note and any compile errors.`,
        inputSchema: { type: "object", properties: { path: { type: "string" }, graph: { type: "string", description: "Which graph inside it (default: the first)." }, request: { type: "string" }, propose: { type: "boolean", description: "Only list the changes for the user to accept or reject one by one in the chat; nothing is applied." }, ops: { type: "array", items: { type: "object" }, description: "The exact operations to apply (the ones the user accepted); then no model writes them." } }, required: ["path"] },
      },
      preview: async (input) => Array.isArray(input.ops) ? `Apply ${input.ops.length} accepted change(s) to ${String(input.path ?? "")}${input.graph ? ` · ${String(input.graph)}` : ""}` : `${input.propose === true ? "Propose changes to" : "Change"} ${String(input.path ?? "")}${input.graph ? ` · ${String(input.graph)}` : ""}:\n${String(input.request ?? "")}`,
      run: async (input, ctx) => {
                const model = modelId();
                if (!model) return { output: "No chat model is chosen to write the change." };
                const r = await editGraph(kind, b, registry, model, { path: String(input.path ?? ""), ...(input.graph ? { graph: String(input.graph) } : {}), request: String(input.request ?? "").slice(0, 2000), signal: ctx.signal, ...(Array.isArray(input.ops) ? { ops: input.ops } : {}), ...(input.propose === true ? { propose: true } : {}) });
                if (r.proposal) return { output: `${r.note}\nProposed ${r.ops.length} change(s); nothing is applied. The user reviews them in the chat and the accepted ones come back as an unreal_change_graph / unity_change_graph call with "ops".\n[graph-proposal] ${JSON.stringify(r.proposal)}`.slice(0, 40_000) };
                if (!r.applied) return { output: r.queued ? `Saved the change to apply when the project opens in Unreal (${r.ops.length} operations). ${r.note}` : r.note };
                const failed = r.result?.failed ?? 0;
                const errors = (r.compile?.messages ?? []).filter((m) => /error/i.test(m.severity)).map((m) => m.text);
                // After a successful scene/graph modification, capture the editor viewport and pass it to the vision check
                // before reporting completion. Falls back silently when the editor or plugin cannot provide a screenshot.
                let viewportId: string | undefined;
                let viewportImage: { mimeType: string; data: string } | undefined;
                if (kind === "unreal" && saveImage && (b as UnrealBridge).connected && failed === 0) {
                  try {
                    const shot = await (b as UnrealBridge).request<{ picture?: string }>("viewport_screenshot", {}, 15_000);
                    if (shot?.picture) {
                      const { readFile } = await import("node:fs/promises");
                      const png = await readFile(shot.picture).catch(() => undefined);
                      if (png && png.length > 0) {
                        viewportId = await saveImage(png);
                        viewportImage = { mimeType: "image/png", data: png.toString("base64") };
                      }
                    }
                  } catch {
                    // Viewport capture is best-effort: the change still succeeded without it.
                  }
                }
                const base = `${r.note}\nApplied ${r.ops.length - failed}/${r.ops.length} operations.${failed ? ` Failed: ${(r.result?.results ?? []).filter((x) => !x.ok).map((x) => x.error).join("; ")}` : ""}${r.compile ? (r.compile.ok ? " Compiled with no errors." : ` Compile errors: ${errors.join("; ") || "see the editor"}`) : ""}${r.change ? `\n${changeLine(r.change)}` : ""}`;
                const output = viewportId ? `${base}\nViewport captured and passed to vision check.` : base;
                return { output, ...(viewportId ? { assetIds: [viewportId] } : {}), ...(viewportImage ? { images: [viewportImage] } : {}) };
              },
    },
  ];
  if (kind === "unreal") {
    tools.push({
      risk: "write",
      spec: {
        name: "unreal_test_blueprint",
        description:
          "Test a Blueprint by running the game in the open Unreal Editor (Play In Editor) for a few seconds: it is compiled, an Actor Blueprint is placed in front of the player (in the play world only; the level is not changed), then you get what the game wrote (Print String, warnings, Blueprint errors such as Accessed None) and a picture of the game view. Use it after changing a Blueprint to check it works, and fix what it shows. Overlap/input events run only when triggered, so their silence is not a failure.",
        inputSchema: { type: "object", properties: { path: { type: "string", description: "The Blueprint's path (empty: just play the level)." }, seconds: { type: "number", description: "How long to play, 1–30 (default 6)." }, place: { type: "boolean", description: "Place an Actor Blueprint in front of the player (default true)." } } },
      },
      preview: async (input) => `Play the game in Unreal for ${Number(input.seconds ?? 6)} s to test ${String(input.path ?? "the level")}`,
      run: async (input, ctx) => {
        const path = String(input.path ?? "");
        const run = await runBlueprintTest(b as UnrealBridge, path, { seconds: Math.min(30, Number(input.seconds ?? 6)), place: input.place !== false, signal: ctx.signal });
        const id = run.picture && saveImage ? await saveImage(run.picture) : undefined;
        return { output: describeRun(run, path).slice(0, 8000), ...(id ? { assetIds: [id] } : {}), ...(run.picture ? { images: [{ mimeType: "image/png", data: run.picture.toString("base64") }] } : {}) };
      },
    });
  }
  return tools;
}
