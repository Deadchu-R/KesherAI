import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelTurn } from "@kesher/agent";
// @ts-expect-error: a plain .mjs helper without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { limitKeysOf, namedQuick, QUICK_ALIASES, QUICK_CANNOT } from "./quick-named.js";

/** The golden cases of the Rust port (quick_named): made-up providers, models and limits. */

interface Setup {
  models: string[];
  cap: number;
  limits: Record<string, number>;
  now: number;
  codex: null | { error: string } | { model: string; effort?: "low" | "medium" | "high" };
}
const MODELS = ["ghostcli/claude-opus-5-5", "ghostcli/claude-haiku-5", "gemini/models/gemini-2.5-pro-preview-tts", "gemini/models/gemini-3-flash", "gemini/models/gemini-3-pro", "opencode-go/glm-5.3", "llamacpp/q", "freecloud/Big-Model", "freecloud/Tiny-MINI-TTS", "nvidia-nim-x/other"];
const base: Setup = { models: MODELS, cap: 3, limits: {}, now: 1_000_000, codex: null };

async function decide(provider: string, setup: Setup, o: { model?: string; used: number }): Promise<unknown> {
  const turn = (async () => ({ text: "", toolCalls: [] })) as unknown as ModelTurn;
  let prompt: string | undefined;
  const q = namedQuick({
    chatModels: async () => setup.models,
    turn: () => turn,
    ...(setup.codex ? { codex: async () => ("error" in setup.codex! ? setup.codex! : { model: setup.codex!.model, ...("effort" in setup.codex! && setup.codex!.effort ? { effort: setup.codex!.effort } : {}), ask: async () => ({ code: 0, ok: true, text: "", stderr: "" }) }) } : {}),
    claude: (c) => ((prompt = c.prompt), Promise.resolve({ ok: true as const, text: "" })),
    scratch: join(tmpdir(), "kesher-qn-identity"),
    limitUntil: (k) => setup.limits[k],
    cap: () => setup.cap,
    now: () => setup.now,
  });
  const r = await q(provider, o);
  if ("error" in r) return { error: r.error };
  if (r.model.startsWith("claude/")) await r.run({ system: "Saל", schemaLine: "", prompt: "Hi שלום?", effort: "low", maxTokens: 5, signal: new AbortController().signal });
  return prompt === undefined ? { model: r.model } : { model: r.model, prompt };
}

test("quick-named golden cases", async () => {
  const cases: unknown[] = [];
  for (const p of [...Object.keys(QUICK_ALIASES), ...Object.keys(QUICK_CANNOT), "opencode-go", "gemini", "ghostcli", "claude", "", "x", "קשר"]) cases.push({ kind: "limit_keys", provider: p, out: limitKeysOf(p) });
  const ask = async (provider: string, setup: Setup, o: { model?: string; used: number }) => cases.push({ kind: "named", provider, setup, ask: o, out: await decide(provider, setup, o) });
  for (const p of ["ghostcli", "gemini", "opencode", "opencode-go", "nvidia", "nvidia-nim", "free", "freecloud", "gemini_code", "claude-code", "claude", "antigravity", "llamacpp", "ollama2", "lmstudio", "sdcpp", "quickask-x", "nothing", "", "קשר", "codex"]) await ask(p, base, { used: 0 });
  for (const model of ["gemini-3-pro", "models/gemini-3-pro", "gemini/models/gemini-3-pro", "nope", "x".repeat(90), "", "pro"]) await ask("gemini", base, { model, used: 0 });
  await ask("ghostcli", base, { used: 3 });
  await ask("ghostcli", base, { used: 2 });
  await ask("ghostcli", { ...base, cap: 0 }, { used: 0 });
  await ask("freecloud", base, { used: 0 });
  await ask("freecloud", { ...base, models: ["freecloud/Only-TTS", "freecloud/b"] }, { used: 0 });
  await ask("gemini", { ...base, limits: { gemini: 1_060_000 } }, { used: 0 });
  await ask("gemini", { ...base, limits: { "gemini-code": 1_000_001, gemini: 5 } }, { used: 0 });
  await ask("gemini", { ...base, limits: { gemini: 1_000_000 } }, { used: 0 });
  await ask("opencode", { ...base, limits: { opencode: 86_400_000 * 400 + 12_345 } }, { used: 0 });
  await ask("claude", { ...base, limits: { claude: 2_000_000 } }, { used: 0 });
  for (const model of ["sonnet", "opus-4.1[1m]", "a:b_c.d-e", "bad name", "bad\n", "", "x".repeat(80), "x".repeat(81), "שלום"]) await ask("claude", base, { model, used: 0 });
  await ask("claude", base, { used: 3 });
  await ask("codex", { ...base, codex: { model: "" } }, { used: 0 });
  await ask("codex", { ...base, codex: { model: "gpt-x", effort: "medium" } }, { used: 9 });
  await ask("codex", { ...base, codex: { model: "gpt-x" } }, { model: "o1", used: 0 });
  await ask("codex", { ...base, codex: { model: "gpt-x" } }, { model: "", used: 0 });
  await ask("codex", { ...base, codex: { error: "Today's limit of 1 Codex quick answers is reached." } }, { used: 1 });
  await ask("codex", { ...base, cap: 0 }, { used: 0 });
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("quick_named", cases);
  assert.deepEqual(readGolden("quick_named").map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
