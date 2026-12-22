import { existsSync } from "node:fs";
import type { DistillAsk } from "@kesher/agent";
import { LlamaEngine, freePort } from "./llamacpp.js";

/**
 * The small local model behind the agent's distill layer (agent distill.ts, task r-20261203-66): it shortens long
 * command output for the agent's goal. No thinking, one slot, a short answer.
 *
 * Which model: the GGUF file chosen in Settings → Chats → Model team, loaded on demand in an engine of its own and
 * unloaded as soon as the calls waiting for it are done (no memory or VRAM held between commands); with no file
 * chosen, the model the user already loaded beside the main one. Neither: no model, and every output passes unchanged.
 */

/** An OpenAI-compatible local endpoint. */
export interface Endpoint {
  baseUrl: string;
  apiKey: string;
}

/** The longest answer (tokens): about 30 short lines. */
const MAX_TOKENS = 700;
/** One call may take this long before the output passes unchanged. */
const CALL_MS = 60_000;

/**
 * One no-thinking chat call to a llama.cpp server.
 *
 * @param e - The server.
 * @param system - The instructions.
 * @param user - The message.
 * @param signal - Stops it.
 * @param opts - A cap on the answer tokens (default {@link MAX_TOKENS}) and a model name for a server that needs one.
 * @returns The answer text.
 */
export async function askEndpoint(e: Endpoint, system: string, user: string, signal: AbortSignal, opts: { maxTokens?: number; model?: string } = {}): Promise<string> {
  const res = await fetch(`${e.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${e.apiKey}` },
    body: JSON.stringify({ messages: [{ role: "system", content: system }, { role: "user", content: user }], temperature: 0, max_tokens: opts.maxTokens ?? MAX_TOKENS, ...(opts.model ? { model: opts.model } : {}), chat_template_kwargs: { enable_thinking: false } }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(CALL_MS)]),
  });
  if (!res.ok) throw new Error(`The engine answered ${res.status}`);
  const text = ((await res.json()) as { choices?: Array<{ message?: { content?: string } }> }).choices?.[0]?.message?.content ?? "";
  // Some small models still write a thinking block; only the answer after it counts.
  return text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
}

/** An engine that runs only while calls need it. */
export interface OnDemand {
  /** Starts it with a model file. */
  start(modelPath: string): Promise<Endpoint>;
  /** Stops it (frees its memory). */
  stop(): Promise<void>;
}

/**
 * The distill layer's model call.
 *
 * @param o.file - The chosen GGUF file (undefined: none chosen).
 * @param o.beside - The model loaded beside the main one, if any.
 * @param o.engine - Makes the on-demand engine.
 * @param o.ask - The call (tests pass a fake).
 * @returns The call the agent gets; it answers undefined when no model is there.
 */
export function distillAsk(o: { file: () => string | undefined; beside: () => Endpoint | undefined; engine: () => OnDemand; ask?: typeof askEndpoint }): DistillAsk {
  const ask = o.ask ?? askEndpoint;
  let running: { path: string; engine: OnDemand; endpoint: Promise<Endpoint>; users: number } | undefined;
  return async ({ system, user, signal, maxTokens }) => {
    const cap = maxTokens ? { maxTokens } : {};
    const file = o.file();
    if (!file) {
      const b = o.beside();
      return b ? ask(b, system, user, signal, cap) : undefined;
    }
    if (!/\.gguf$/i.test(file) || !existsSync(file)) return undefined;
    // Calls that overlap share one load; the last one out unloads it.
    if (!running || running.path !== file) {
      const engine = o.engine();
      running = { path: file, engine, endpoint: engine.start(file), users: 0 };
    }
    const r = running;
    r.users++;
    try {
      return await ask(await r.endpoint, system, user, signal, cap);
    } finally {
      r.users--;
      if (r.users === 0) {
        if (running === r) running = undefined;
        await r.engine.stop().catch(() => undefined);
      }
    }
  };
}

/**
 * The on-demand llama.cpp engine: its own free port, one slot, the main engine's files and arguments.
 *
 * @param deps.dir - The engines folder.
 * @param deps.binary - The main engine's llama-server (undefined until it is installed).
 * @param deps.version - Its version.
 * @param deps.args - The main engine's extra arguments.
 */
export function llamaOnDemand(deps: { dir: string; binary: () => string | undefined; version?: string; args: string[] }): OnDemand {
  let engine: LlamaEngine | undefined;
  return {
    async start(modelPath) {
      const binary = deps.binary();
      if (!binary) throw new Error("No engine installed");
      engine = new LlamaEngine({ label: "distill", dir: deps.dir, binaryPath: binary, ...(deps.version ? { version: deps.version } : {}), port: await freePort(), args: deps.args, parallel: 1 });
      await engine.load(modelPath, { kind: "request", by: "distillation" });
      return { baseUrl: engine.baseUrl, apiKey: engine.apiKey };
    },
    async stop() {
      const e = engine;
      engine = undefined;
      await e?.stop("distill done");
    },
  };
}
