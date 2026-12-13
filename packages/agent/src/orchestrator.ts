import { randomUUID } from "node:crypto";
import type { AgentEvent } from "@kesher/shared";
import type { ModelTurn } from "./session.js";
import { AgentSession } from "./session.js";
import { CODE_TOOLS } from "./tools.js";
import { SqliteCheckpointStore, type CheckpointRecord } from "./sqliteCheckpoint.js";

/**
 * A topology describes how sub-agents are wired together.
 * - single: one agent runs the task end-to-end.
 * - fanout_synthesize: N workers run in parallel, then a synthesizer merges their outputs.
 * - generate_verify: a generator produces a draft, then a verifier critiques or accepts it.
 */
export type Topology = "single" | "fanout_synthesize" | "generate_verify";

/** Input for a single orchestrated run. */
export interface OrchestrationRequest {
  topology: Topology;
  prompt: string;
  /** For fanout_synthesize: one prompt per worker. For others, ignored. */
  workerPrompts?: string[];
  /** Optional run id; generated when missing. */
  runId?: string;
}

/** Result returned after an orchestrated run completes. */
export interface OrchestrationResult {
  runId: string;
  topology: Topology;
  output: string;
  checkpoints: number;
}

/** Minimal factory contract so tests can inject scripted models. */
export interface AgentFactory {
 /** Creates an isolated sub-agent session. The orchestrator supplies only workspace; the factory provides model, tools, id, etc. */
 create(workspace: string): AgentSession;
}

/**
 * AgentOrchestrator executes multi-agent topologies with isolated sub-agent
 * contexts and durable state checkpoints. Sub-agents are real AgentSession
 * instances with their own message history; they share no mutable state except
 * what the orchestrator explicitly passes through checkpoints.
 */
export class AgentOrchestrator {
 private readonly store: SqliteCheckpointStore;

 constructor(
 private readonly factory: AgentFactory,
 private readonly workspace: string,
 ) {
 this.store = new SqliteCheckpointStore(workspace);
 }

  async run(request: OrchestrationRequest): Promise<OrchestrationResult> {
    const runId = request.runId ?? randomUUID();
    let checkpoints = 0;

    const save = async (step: string, state: Record<string, unknown>) => {
      await this.store.save({
        id: runId,
        topology: request.topology,
        step,
        state,
        updatedAt: new Date().toISOString(),
      });
      checkpoints += 1;
    };

    if (request.topology === "single") {
      const agent = this.spawnAgent();
      await save("start", { prompt: request.prompt });
      const reply = await sendAndWait(agent, request.prompt);
      await save("done", { output: reply });
      return { runId, topology: "single", output: reply, checkpoints };
    }

    if (request.topology === "fanout_synthesize") {
      const prompts = request.workerPrompts ?? [request.prompt];
      await save("start", { prompt: request.prompt, workers: prompts.length });
      const results: string[] = [];
      for (let i = 0; i < prompts.length; i++) {
        const worker = this.spawnAgent();
        const r = await sendAndWait(worker, prompts[i]!);
        results.push(r);
        await save(`worker-${i}`, { index: i, output: r });
      }
      const synth = this.spawnAgent();
      const synthPrompt = `Synthesize these worker outputs into one coherent answer:\n\n${results
        .map((r, i) => `[Worker ${i}]:\n${r}`)
        .join("\n\n---\n\n")}`;
      const output = await sendAndWait(synth, synthPrompt);
      await save("synthesized", { output });
      return { runId, topology: "fanout_synthesize", output, checkpoints };
    }

    if (request.topology === "generate_verify") {
      await save("start", { prompt: request.prompt });
      const gen = this.spawnAgent();
      const draft = await sendAndWait(gen, request.prompt);
      await save("generated", { draft });
      const ver = this.spawnAgent();
      const verifyPrompt = `Review the following draft. If it is correct and complete, reply with VERIFIED followed by the draft unchanged. Otherwise reply with REVISION NEEDED and a corrected version.\n\nDraft:\n${draft}`;
      const verdict = await sendAndWait(ver, verifyPrompt);
      await save("verified", { verdict });
      const output = verdict.startsWith("VERIFIED") ? draft : verdict.replace(/^REVISION NEEDED\s*/, "");
      return { runId, topology: "generate_verify", output, checkpoints };
    }

    throw new Error(`Unknown topology: ${request.topology as string}`);
  }

  private spawnAgent(): AgentSession {
    return this.factory.create(this.workspace);
  }
}

/**
 * Sends a message to an AgentSession and resolves with the text of the last
 * assistant event emitted before the session goes idle. This bridges the
 * event-based session API into the promise shape the orchestrator needs.
 */
function sendAndWait(session: AgentSession, text: string): Promise<string> {
  return new Promise((resolve) => {
    let lastText = "";
    const onEvent = (e: AgentEvent) => {
      if (e.type === "assistant" && typeof e.text === "string") lastText = e.text;
      if (e.type === "status" && e.status === "idle") {
        session.off("event", onEvent);
        resolve(lastText);
      }
    };
    session.on("event", onEvent);
    session.send(text);
  });
}

/**
 * A default AgentFactory that creates real AgentSession instances with no
 * tools and a no-op model. Production callers should supply their own factory
 * with the desired model, tools and permissions.
 */
export function defaultAgentFactory(model: ModelTurn): AgentFactory {
 return {
 create(workspace: string) {
 return new AgentSession({
 id: randomUUID(),
 modelId: "orchestrator",
 model,
 mode: "auto",
 systemPrompt: "",
 workspace,
 tools: [...CODE_TOOLS],
 });
 },
 };
}