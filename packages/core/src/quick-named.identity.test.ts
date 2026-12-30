import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error The golden helper is plain JavaScript.
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { QUICK_ALIASES, QUICK_CANNOT, limitKeysOf, namedQuick } from "./quick-named.js";

type Codex = null | { error: string } | { model: string };
interface Named {
  asked: string;
  model?: string;
  used: number;
  models: string[];
  caps: Record<string, number>;
  until: Record<string, number>;
  now: number;
  codex: Codex;
}

const MODELS = ["gemini/gemini-2.5-pro", "gemini/gemini-2.5-flash", "gemini/gemini-2.5-flash-lite", "opencode-go/big-model", "opencode-go/mini-model", "opencode-go/mini-tts", "nvidia-nim/alpha", "nvidia-nim/beta-small", "freecloud/zeta", "ghostcli/haiku-x", "מקומי/דגם"];

/** Runs the TypeScript's `namedQuick` with made-up server parts and keeps what it decided. */
async function decide(c: Named): Promise<{ error: string } | { model: string }> {
  const codex = c.codex;
  const run = namedQuick({
    chatModels: async () => c.models,
    turn: () => {
      throw new Error("not run");
    },
    ...(codex === null ? {} : { codex: async () => ("error" in codex ? { error: codex.error } : { ask: async () => ({ ok: false }) as never, model: codex.model }) }),
    scratch: ".kesher-tmp/none",
    limitUntil: (e) => c.until[e],
    cap: (p) => c.caps[p] ?? 0,
    now: () => c.now,
  });
  const r = await run(c.asked, { ...(c.model !== undefined ? { model: c.model } : {}), used: c.used });
  return "error" in r ? { error: r.error } : { model: r.model };
}

function named(asked: string, over: Partial<Named> = {}): Named {
  const caps = { gemini: 5, "opencode-go": 3, "nvidia-nim": 2, freecloud: 4, ghostcli: 1, claude: 6, mystery: 0 };
  return { asked, used: 0, models: MODELS, caps, until: {}, now: 1_800_000_000_000, codex: null, ...over };
}

async function cases(): Promise<unknown[]> {
  const out: unknown[] = [{ kind: "aliases", out: QUICK_ALIASES }, { kind: "cannot", out: QUICK_CANNOT }];
  for (const p of ["opencode-go", "gemini", "ghostcli", "claude", "codex", "nvidia-nim", "", "מקומי"]) out.push({ kind: "limitKeys", in: p, out: limitKeysOf(p) });
  const list: Named[] = [
    ...["opencode", "nvidia", "free", "claude-code", "gemini_code", "antigravity", "llamacpp", "ollama-x", "lmstudio", "sdcpp", "quickask2", "codex"].map((a) => named(a)),
    named("codex", { codex: { error: "Codex needs a new sign-in." } }),
    named("codex", { codex: { model: "gpt-x" } }),
    named("codex", { codex: { model: "" } }),
    named("codex", { codex: { model: "gpt-x" }, model: "other" }),
    named("codex", { codex: { model: "gpt-x" }, model: "" }),
    named("gemini"),
    named("gemini", { used: 5 }),
    named("gemini", { used: 4 }),
    named("mystery"),
    named("gemini", { until: { gemini: 1_800_000_060_123 } }),
    named("gemini", { until: { "gemini-code": 1_800_000_000_001, gemini: 5 } }),
    named("gemini", { until: { gemini: 1_800_000_000_000 } }),
    named("opencode", { until: { opencode: 1_900_000_000_000 } }),
    named("gemini", { model: "gemini-2.5-pro" }),
    named("gemini", { model: "gemini/gemini-2.5-flash" }),
    named("gemini", { model: "nope" }),
    named("gemini", { model: "ג".repeat(100) }),
    named("gemini", { model: "pro" }),
    named("opencode-go"),
    named("opencode-go", { models: ["opencode-go/mini-tts", "opencode-go/zzz"] }),
    named("nvidia-nim"),
    named("freecloud"),
    named("ghostcli"),
    named("ghostcli", { models: [] }),
    named("ghostcli", { models: ["gemini/a"] }),
    named("claude"),
    named("claude", { model: "sonnet" }),
    named("claude", { model: "claude-3.5:x[1m]_y" }),
    named("claude", { model: "bad model" }),
    named("claude", { model: "" }),
    named("claude", { model: "x".repeat(81) }),
    named("claude", { model: "מודל" }),
    named("claude", { used: 6 }),
    named("claude", { until: { claude: 1_800_000_000_500 } }),
    named("claude-code", { until: { claude: 4_000_000_000_000 } }),
    named("unknown-provider", { caps: { "unknown-provider": 2 } }),
    named("מקומי", { caps: { מקומי: 2 } }),
  ];
  for (const c of list) out.push({ kind: "named", in: c, out: await decide(c) });
  return out;
}

test("quick-named: the Rust fixture is what the TypeScript decides", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("quick_named", made);
  const read = readGolden("quick_named") as unknown[];
  assert.equal(read.length, made.length);
  made.forEach((c, i) => assert.equal(JSON.stringify(read[i]), JSON.stringify(c)));
});
