import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelTurn } from "@kesher/agent";
import { pickQuickModel } from "./quick-ask.js";
import { namedQuick, type NamedQuickDeps } from "./quick-named.js";

/** Every provider answers quick asks by name (Roee 14.12): the model it picks, its cap and limit, and those that cannot. */

const ask = { prompt: "Hi?", schemaLine: "", effort: "low" as const, maxTokens: 50 };

function depsOf(over: Partial<NamedQuickDeps> = {}): NamedQuickDeps & { turns: string[] } {
  const turns: string[] = [];
  return {
    turns,
    chatModels: async () => ["ghostcli/claude-opus-5-5", "ghostcli/claude-haiku-5", "gemini/models/gemini-2.5-pro-preview-tts", "gemini/models/gemini-3-flash", "opencode-go/glm-5.3", "llamacpp/q"],
    turn: (id) => (async () => (turns.push(id), { text: `from ${id}`, toolCalls: [] })) as unknown as ModelTurn,
    scratch: mkdtempSync(join(tmpdir(), "kesher-qn-")),
    limitUntil: () => undefined,
    cap: () => 3,
    ...over,
  };
}

test("pickQuickModel: the caller's model when the provider has it, else a quick one, never a speech or image model", () => {
  const ids = ["gemini/models/gemini-2.5-flash-preview-tts", "gemini/models/gemini-3-pro", "gemini/models/gemini-3-flash"];
  assert.deepEqual(pickQuickModel("gemini", ids), { id: "gemini/models/gemini-3-flash" });
  assert.deepEqual(pickQuickModel("gemini", ids, "models/gemini-3-pro"), { id: "gemini/models/gemini-3-pro" });
  assert.ok("error" in pickQuickModel("gemini", ids, "nope"));
  assert.ok("error" in pickQuickModel("nvidia-nim", ids));
  assert.deepEqual(pickQuickModel("opencode-go", ["opencode-go/glm-5.3"]), { id: "opencode-go/glm-5.3" });
});

test("namedQuick: registry providers run one turn on a quick model; caps, limits, local engines and Antigravity are refused", async () => {
  const d = depsOf();
  try {
    const q = namedQuick(d);
    const g = await q("ghostcli", { used: 0 });
    assert.ok("run" in g);
    assert.equal(g.model, "ghostcli/claude-haiku-5");
    assert.deepEqual(await g.run({ ...ask, signal: new AbortController().signal }), { ok: true, text: "from ghostcli/claude-haiku-5" });
    assert.equal((await q("opencode", { used: 0 }) as { model: string }).model, "opencode-go/glm-5.3", "an alias");
    assert.match((await q("ghostcli", { used: 3 }) as { error: string }).error, /limit of 3 quick answers from ghostcli/);
    assert.match((await q("antigravity", { used: 0 }) as { error: string }).error, /only inside its own editor/);
    assert.match((await q("llamacpp", { used: 0 }) as { error: string }).error, /prefer "local"/);
    assert.match((await q("nvidia-nim", { used: 0 }) as { error: string }).error, /no chat model/);
    const limited = namedQuick({ ...d, limitUntil: (k) => (k === "opencode" ? Date.now() + 60_000 : undefined) });
    assert.match((await limited("opencode-go", { used: 0 }) as { error: string }).error, /usage limit/);
  } finally {
    rmSync(d.scratch, { recursive: true, force: true });
  }
});

test("namedQuick: Codex follows the inbox's rules; Claude Code runs in an empty folder with Haiku unless named", async () => {
  const seen: Array<{ model: string; prompt: string }> = [];
  const d = depsOf({
    codex: async (used) => (used >= 1 ? { error: "Today's limit of 1 Codex quick answers is reached." } : { model: "", ask: async () => ({ code: 0, ok: true, text: " Blue ", stderr: "" }) }),
    claude: (o) => (seen.push({ model: o.model, prompt: o.prompt }), Promise.resolve({ ok: true as const, text: "Red" })),
  });
  try {
    const q = namedQuick(d);
    const c = await q("codex", { used: 0 });
    assert.ok("run" in c);
    assert.deepEqual(await c.run({ ...ask, signal: new AbortController().signal }), { ok: true, text: "Blue" });
    assert.match((await q("codex", { used: 1 }) as { error: string }).error, /limit of 1 Codex/);
    const cl = await q("claude", { used: 0 });
    assert.ok("run" in cl);
    assert.equal(cl.model, "claude/haiku");
    assert.deepEqual(await cl.run({ ...ask, system: "Be short.", signal: new AbortController().signal }), { ok: true, text: "Red" });
    assert.match(seen[0]?.prompt ?? "", /Be short\.[\s\S]*Hi\?/);
    assert.equal((await q("claude", { used: 0, model: "sonnet" }) as { model: string }).model, "claude/sonnet");
    assert.equal(d.turns.length, 0, "no registry turn for Codex or Claude Code");
  } finally {
    rmSync(d.scratch, { recursive: true, force: true });
  }
});
