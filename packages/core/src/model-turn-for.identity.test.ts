import assert from "node:assert/strict";
import test from "node:test";
import type { ProviderRegistry } from "@kesher/providers";
import { modelTurnFor } from "./model-turn.js";
// @ts-expect-error plain JavaScript without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

/** One call of the model: the pieces it writes, then its error (or a reply). */
interface Call {
  text?: string[];
  error?: string;
  code?: string;
}

interface Case {
  model: string;
  local?: boolean;
  noCloud?: boolean;
  unattended?: boolean;
  redirect?: boolean;
  gone?: boolean;
  fallback?: boolean;
  offer?: boolean;
  aborted?: boolean;
  calls: Call[];
}

const local = "llamacpp/a.gguf";
const off = { error: "connect failed", code: "ECONNREFUSED" };
const cases: Case[] = [
  { model: local, local: true, calls: [{ text: ["שלום ", "😀"] }] },
  { model: "freecloud/pool", noCloud: true, calls: [] },
  { model: local, local: true, redirect: true, calls: [] },
  { model: local, local: true, redirect: true, noCloud: true, calls: [{}] },
  { model: local, local: true, unattended: true, calls: [{ error: "boom" }] },
  { model: local, local: true, offer: true, calls: [{ error: "CUDA out of memory" }] },
  { model: local, local: true, offer: true, calls: [{ text: ["a"], error: "CUDA out of memory" }] },
  { model: local, local: true, offer: true, aborted: true, calls: [{ error: "CUDA out of memory" }] },
  { model: "cloud/old-1", gone: true, calls: [{ error: "model old-1 not found" }] },
  { model: "cloud/old-2", calls: [{ error: "model old-2 not found" }] },
  { model: "cloud/old-3", gone: true, calls: [{ text: ["x"], error: "model old-3 not found" }] },
  { model: local, local: true, fallback: true, offer: true, calls: [off] },
  { model: local, local: true, fallback: true, noCloud: true, offer: true, calls: [off] },
  { model: local, local: true, offer: true, calls: [{ error: "connect ECONNREFUSED 127.0.0.1" }] },
  { model: local, local: true, fallback: true, calls: [{ text: ["a"], ...off }] },
  { model: local, local: true, calls: [{ error: "fetch failed" }, { text: ["ok"] }] },
  { model: local, local: true, calls: [{ text: ["a"], error: "Terminated" }, { error: "socket hang up" }] },
  { model: "cloud/m", calls: [{ error: "ECONNRESET" }, { error: "other side closed" }] },
  { model: local, local: true, calls: [{ text: ["y".repeat(200)], error: "terminated" }] },
  { model: "cloud/m", calls: [{ text: ["y".repeat(200)], error: "terminated" }] },
  { model: local, local: true, aborted: true, calls: [{ error: "terminated" }] },
];

async function run(c: Case) {
  const log: string[] = [];
  let next = 0;
  const registry = {
    resolve: () => ({
      providerModelId: "m",
      provider: {
        id: "other",
        location: c.local ? "local" : "cloud",
        chatWithTools: async (_req: unknown, _signal: unknown, onText: (t: string) => void) => {
          const call = c.calls[next++]!;
          log.push("call");
          for (const t of call.text ?? []) onText(t);
          if (call.error) throw Object.assign(new Error(call.error), call.code ? { cause: { code: call.code } } : {});
          return { text: (call.text ?? []).join(""), toolCalls: [] };
        },
      },
    }),
  } as unknown as ProviderRegistry;
  const other = (name: string) => async () => {
    log.push(name);
    return { text: name, toolCalls: [] };
  };
  const turn = modelTurnFor(registry, c.model, undefined, undefined, {
    noCloud: () => !!c.noCloud,
    unattended: () => !!c.unattended,
    redirect: () => (c.redirect ? other("redirect") : undefined),
    gone: () => (c.gone ? other("gone") : undefined),
    fallback: () => (c.fallback ? other("fallback") : undefined),
    ...(c.offer ? { offer: (reason: string) => void log.push(`offer:${reason}`) } : {}),
  });
  const abort = new AbortController();
  if (c.aborted) abort.abort();
  const req = { messages: [{ role: "user" as const, content: "hi" }], tools: [] };
  try {
    const reply = await turn(req, abort.signal, (t) => log.push(`text:${t}`));
    return { ...c, log, text: reply.text };
  } catch (error) {
    return { ...c, log, error: (error as Error).message };
  }
}

test("a model turn's decisions match their golden cases", async () => {
  const real = globalThis.setTimeout;
  const warn = console.warn;
  // The one retry waits three seconds.
  globalThis.setTimeout = ((fn: () => void, ms?: number) => real(fn, ms === 3000 ? 0 : ms)) as typeof setTimeout;
  console.warn = () => undefined;
  const made: unknown[] = [];
  try {
    for (const c of cases) made.push(await run(c));
  } finally {
    globalThis.setTimeout = real;
    console.warn = warn;
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("model_turn_for", made);
  assert.deepEqual((readGolden("model_turn_for") as unknown[]).map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
