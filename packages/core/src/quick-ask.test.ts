import { test } from "node:test";
import assert from "node:assert/strict";
import type { ModelTurn } from "@kesher/agent";
import { privacyModeOf } from "@kesher/shared";
import { codeFolderKey, codeMayTrain } from "./code-consent.js";
import { setPrivacyGuard } from "./privacy-guard.js";
import { QUICK_SMALL_MAX_BYTES, QuickAsk, jsonOnly, parseAsk, quickLargeEnd, quickLocalAllowed, type QuickAskDeps } from "./quick-ask.js";

/** A turn that answers `text` after `ms`, or fails with `fail`. */
function turnOf(o: { text?: string; ms?: number; fail?: string; seen?: string[] }): ModelTurn {
  return async (req) => {
    o.seen?.push(String(req.messages.at(-1)?.content ?? ""));
    await new Promise((r) => setTimeout(r, o.ms ?? 0));
    if (o.fail) throw new Error(o.fail);
    return { text: o.text ?? "", toolCalls: [] };
  };
}

function deps(over: Partial<QuickAskDeps> & { turns: Record<string, ModelTurn> }): QuickAskDeps {
  return { localAllowed: () => false, localModel: () => "llamacpp/qwen", cloudModels: () => ["freecloud/auto", "ghostcli/m"], turn: (id) => over.turns[id] ?? turnOf({ fail: "no such model" }), ...over };
}

test("quick ask: the arguments are checked and the defaults filled in", () => {
  assert.deepEqual(parseAsk({ prompt: " Reply with READY " }), { prompt: "Reply with READY", maxTokens: 1500, prefer: "auto" });
  assert.match((parseAsk({}) as { error: string }).error, /prompt is required/);
  assert.match((parseAsk({ prompt: "x".repeat(120_001) }) as { error: string }).error, /longer than 120000/);
  assert.match((parseAsk({ prompt: "x", system: "y".repeat(40_001) }) as { error: string }).error, /longer than 40000/);
  assert.match((parseAsk({ prompt: "x", prefer: "GPU!" }) as { error: string }).error, /prefer must be/);
  assert.equal((parseAsk({ prompt: "x", maxTokens: 99999 }) as { maxTokens: number }).maxTokens, 8000);
  assert.deepEqual(parseAsk({ prompt: "x", temperature: 0.9, timeoutSec: 300, thinkTokens: 4000 }), { prompt: "x", maxTokens: 1500, prefer: "auto", think: "high", thinkTokens: 4000, temperature: 0.9, timeoutMs: 300_000 });
  assert.match((parseAsk({ prompt: "x", temperature: 3 }) as { error: string }).error, /temperature/);
  assert.match((parseAsk({ prompt: "x", timeoutSec: 5 }) as { error: string }).error, /timeoutSec/);
  assert.match((parseAsk({ prompt: "x", thinkTokens: 99_999 }) as { error: string }).error, /thinkTokens/);
});

test("quick ask: outside the allowed hours auto goes to the cloud and never touches the local model", async () => {
  const used: string[] = [];
  const turns: Record<string, ModelTurn> = { "freecloud/auto": turnOf({ text: "<think>hm</think>READY" }), "llamacpp/qwen": turnOf({ text: "local" }) };
  const q = new QuickAsk(deps({ turns, turn: (id) => {
    used.push(id);
    return turns[id]!;
  } }));
  const r = await q.ask({ prompt: "Reply with the word READY", maxTokens: 400, prefer: "auto" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.ok && { text: r.text, model: r.model }, { text: "READY", model: "freecloud/auto" });
  assert.deepEqual(used, ["freecloud/auto"]);
  const local = await q.ask({ prompt: "x", maxTokens: 10, prefer: "local" });
  assert.equal(local.ok, false);
  assert.match(!local.ok ? local.error : "", /may not run now/);
});

test("quick ask: in the allowed hours auto uses the local model; cloud stays cloud", async () => {
  const q = new QuickAsk(deps({ localAllowed: () => true, turns: { "llamacpp/qwen": turnOf({ text: "local" }), "freecloud/auto": turnOf({ text: "cloud" }) } }));
  const a = await q.ask({ prompt: "x", maxTokens: 10, prefer: "auto" });
  assert.equal(a.ok && a.model, "llamacpp/qwen");
  const c = await q.ask({ prompt: "x", maxTokens: 10, prefer: "cloud" });
  assert.equal(c.ok && c.model, "freecloud/auto");
});

test("quick ask: a model that fails goes to the next one; a timeout ends the ask with error timeout", async () => {
  const q = new QuickAsk(deps({ turns: { "freecloud/auto": turnOf({ fail: "429 too many" }), "ghostcli/m": turnOf({ text: "yes" }) } }));
  const r = await q.ask({ prompt: "x", maxTokens: 10, prefer: "auto" });
  assert.equal(r.ok && r.model, "ghostcli/m");
  const slow = new QuickAsk(deps({ turns: { "freecloud/auto": turnOf({ text: "late", ms: 500 }), "ghostcli/m": turnOf({ text: "never" }) } }), 50);
  const t = await slow.ask({ prompt: "x", maxTokens: 10, prefer: "auto" });
  assert.deepEqual(t.ok ? "" : t.error, "timeout");
  assert.ok(t.ms < 400);
});

test("quick ask: four cloud asks run at once, the local model takes one at a time, and the asks are counted", async () => {
  let running = 0;
  let most = 0;
  const counting = (ms: number): ModelTurn => async () => {
    running++;
    most = Math.max(most, running);
    await new Promise((r) => setTimeout(r, ms));
    running--;
    return { text: "ok", toolCalls: [] };
  };
  const q = new QuickAsk(deps({ turns: { "freecloud/auto": counting(40) } }));
  await Promise.all(Array.from({ length: 6 }, () => q.ask({ prompt: "x", maxTokens: 10, prefer: "cloud" })));
  assert.equal(most, 4);
  most = 0;
  const l = new QuickAsk(deps({ localAllowed: () => true, turns: { "llamacpp/qwen": counting(20) } }));
  await Promise.all(Array.from({ length: 3 }, () => l.ask({ prompt: "x", maxTokens: 10, prefer: "local" })));
  assert.equal(most, 1);
  const row = q.quota();
  assert.equal(row?.id, "quick-ask");
  assert.deepEqual(row?.today, { runs: 6, done: 6, failed: 0 });
});

test("quick ask: a small local model may answer in the daytime, a large one only in the hours, none while a game runs (14.12)", () => {
  const small = 4.5 * 1024 ** 3;
  assert.equal(quickLocalAllowed({ game: false, inWindow: false, bytes: small, daytime: true }), true);
  assert.equal(quickLocalAllowed({ game: false, inWindow: false, bytes: small, daytime: false }), false);
  assert.equal(quickLocalAllowed({ game: false, inWindow: false, bytes: QUICK_SMALL_MAX_BYTES + 1, daytime: true }), false);
  assert.equal(quickLocalAllowed({ game: false, inWindow: false, daytime: true }), false, "an unknown size is not small");
  assert.equal(quickLocalAllowed({ game: false, inWindow: true, bytes: 18 * 1024 ** 3, daytime: true }), true);
  assert.equal(quickLocalAllowed({ game: true, inWindow: true, bytes: small, daytime: true }), false);
});

test("quick ask: a schema holds a local model by its grammar and is told to a cloud model", async () => {
  const schema = { type: "object", properties: { move: { type: "string" } }, required: ["move"] };
  assert.deepEqual((parseAsk({ prompt: "x", schema }) as { schema: unknown }).schema, schema);
  assert.match((parseAsk({ prompt: "x", schema: [1] }) as { error: string }).error, /schema must be/);
  assert.match((parseAsk({ prompt: "x", schema: { d: "y".repeat(8001) } }) as { error: string }).error, /schema is longer/);
  const seen: Array<{ system?: string; held: boolean }> = [];
  const turn = (local: boolean): ModelTurn => async (req) => {
    seen.push({ system: req.messages.find((m) => m.role === "system")?.content, held: !!req.jsonSchema });
    return local ? { text: "", toolCalls: [{ id: "1", name: "answer", arguments: { move: "שמאלה" } }] } : { text: '```json\n{"move":"right"}\n```', toolCalls: [] };
  };
  const local = new QuickAsk(deps({ localAllowed: () => true, turns: { "llamacpp/qwen": turn(true) } }));
  const a = await local.ask({ prompt: "x", maxTokens: 50, prefer: "local", schema });
  assert.deepEqual(a.ok && JSON.parse(a.text), { move: "שמאלה" });
  const cloud = new QuickAsk(deps({ turns: { "freecloud/auto": turn(false) } }));
  const c = await cloud.ask({ prompt: "x", system: "You play.", maxTokens: 50, prefer: "cloud", schema });
  assert.deepEqual(c.ok && JSON.parse(c.text), { move: "right" });
  assert.deepEqual(seen.map((s) => s.held), [true, false]);
  assert.equal(seen[0]!.system, undefined);
  assert.match(seen[1]!.system ?? "", /^You play\.\n\nAnswer with JSON only/);
  assert.equal(jsonOnly("plain"), "plain");
});

test("quick ask: think turns thinking on for that ask, with more tokens and time (Blood on the Clocktower players)", async () => {
  assert.deepEqual(parseAsk({ prompt: "x", think: "high" }), { prompt: "x", maxTokens: 1500, prefer: "auto", think: "high" });
  assert.match((parseAsk({ prompt: "x", think: "max" }) as { error: string }).error, /think must be/);
  const thinks: Array<string | undefined> = [];
  const q = new QuickAsk(deps({ localAllowed: () => true, turns: {}, turn: (_id, think) => (thinks.push(think), turnOf({ text: "<think>who lies?</think>Vote Alice", ms: 80 })) }), 20, 1000);
  const r = await q.ask({ prompt: "x", maxTokens: 3000, prefer: "local", think: "high" });
  assert.deepEqual(r.ok && r.text, "Vote Alice", "the longer think timeout applies");
  await q.ask({ prompt: "x", maxTokens: 10, prefer: "local" }).catch(() => undefined);
  assert.deepEqual(thinks, ["high", undefined]);
});

test("quick ask: a local model's thinking is capped by think (low 1000, high 2500 tokens); a cloud model gets no cap", async () => {
  const budgets: Array<number | undefined> = [];
  const turn: ModelTurn = async (req) => (budgets.push(req.thinkingBudget), { text: "ok", toolCalls: [] });
  const q = new QuickAsk(deps({ localAllowed: () => true, turns: { "llamacpp/qwen": turn, "freecloud/auto": turn } }));
  await q.ask({ prompt: "x", maxTokens: 3000, prefer: "local", think: "low" });
  await q.ask({ prompt: "x", maxTokens: 3000, prefer: "local", think: "high" });
  await q.ask({ prompt: "x", maxTokens: 3000, prefer: "cloud", think: "high" });
  await q.ask({ prompt: "x", maxTokens: 30, prefer: "local" });
  assert.deepEqual(budgets, [1000, 2500, undefined, undefined]);
});

test("quick ask: thinking has its own room on top of the answer's; the caller's temperature passes; waiting in line is not the timeout (Roee 14.12)", async () => {
  const seen: Array<{ maxTokens?: number; thinkingBudget?: number; temperature?: number }> = [];
  const turn: ModelTurn = async (req) => {
    seen.push({ maxTokens: req.maxTokens, thinkingBudget: req.thinkingBudget, temperature: req.temperature });
    await new Promise((r) => setTimeout(r, 60));
    return { text: "ok", toolCalls: [] };
  };
  // Each ask may run 100 ms; three asks on the one local place take ~180 ms in all, and none times out.
  const q = new QuickAsk(deps({ localAllowed: () => true, turns: { "llamacpp/qwen": turn } }), 100, 100, 5000);
  const rs = await Promise.all([1, 2, 3].map(() => q.ask({ prompt: "x", maxTokens: 1500, prefer: "local", think: "high", temperature: 0.9 })));
  assert.deepEqual(rs.map((r) => r.ok), [true, true, true]);
  assert.deepEqual(seen[0], { maxTokens: 4000, thinkingBudget: 2500, temperature: 0.9 });
  const own = await q.ask({ prompt: "x", maxTokens: 100, prefer: "local", think: "low", thinkTokens: 6000 });
  assert.equal(own.ok, true);
  assert.deepEqual(seen.at(-1), { maxTokens: 6100, thinkingBudget: 6000, temperature: undefined });
  // A line too long for its own wait gives up with its own error.
  const slow: ModelTurn = async () => (await new Promise((r) => setTimeout(r, 120)), { text: "ok", toolCalls: [] });
  const tight = new QuickAsk(deps({ localAllowed: () => true, turns: { "llamacpp/qwen": slow } }), 1000, 1000, 50);
  const [a, b] = await Promise.all([tight.ask({ prompt: "x", maxTokens: 10, prefer: "local" }), tight.ask({ prompt: "x", maxTokens: 10, prefer: "local" })]);
  assert.equal(a.ok, true);
  assert.match(!b.ok ? b.error : "", /waited in line/);
});

test("quick ask: the local model answers as many at once as it has slots (2 for a game's round), more wait in line", async () => {
  let running = 0;
  let most = 0;
  const turn: ModelTurn = async () => {
    most = Math.max(most, ++running);
    await new Promise((r) => setTimeout(r, 40));
    running--;
    return { text: "ok", toolCalls: [] };
  };
  const q = new QuickAsk(deps({ localAllowed: () => true, localSlots: () => 2, turns: { "llamacpp/qwen": turn } }));
  const rs = await Promise.all(Array.from({ length: 5 }, () => q.ask({ prompt: "x", maxTokens: 10, prefer: "local" })));
  assert.deepEqual(rs.map((r) => r.ok), [true, true, true, true, true]);
  assert.equal(most, 2);
});

test("quick ask: the caller chooses device and model per call; an unknown model is an error, not a quiet cloud answer", async () => {
  assert.deepEqual(parseAsk({ prompt: "x", device: "cpu", model: " qwen3.5-9b " }), { prompt: "x", maxTokens: 1500, prefer: "auto", device: "cpu", model: "qwen3.5-9b" });
  assert.match((parseAsk({ prompt: "x", device: "npu" }) as { error: string }).error, /device must be/);
  assert.match((parseAsk({ prompt: "x", model: "q", prefer: "cloud" }) as { error: string }).error, /not with prefer cloud/);
  const asked: unknown[] = [];
  const used: string[] = [];
  const q = new QuickAsk(deps({
    localAllowed: (id) => id !== "quickask|gpu|big.gguf",
    localModel: (c) => (asked.push(c), c?.model === "nope" ? { error: "No local model matches" } : `quickask|${c?.device ?? "gpu"}|${c?.model ?? "small"}.gguf`),
    turns: {},
    turn: (id) => (used.push(id), turnOf({ text: "ok" })),
  }));
  const cpu = await q.ask({ prompt: "x", maxTokens: 10, prefer: "auto", device: "cpu", model: "small" });
  assert.equal(cpu.ok && cpu.model, "quickask|cpu|small.gguf");
  const bad = await q.ask({ prompt: "x", maxTokens: 10, prefer: "auto", model: "nope" });
  assert.match(!bad.ok ? bad.error : "", /No local model matches/);
  const night = await q.ask({ prompt: "x", maxTokens: 10, prefer: "auto", model: "big" });
  assert.match(!night.ok ? night.error : "", /may not run now/);
  const plain = await q.ask({ prompt: "x", maxTokens: 10, prefer: "auto" });
  assert.equal(plain.ok && plain.model, "quickask|gpu|small.gguf");
  assert.deepEqual(used, ["quickask|cpu|small.gguf", "quickask|gpu|small.gguf"]);
});

test("quick ask: the one-off lets a large model answer in the daytime, never during a game", () => {
  const big = 18 * 1024 ** 3;
  assert.equal(quickLocalAllowed({ game: false, inWindow: false, bytes: big, daytime: true }), false);
  assert.equal(quickLocalAllowed({ game: false, inWindow: false, bytes: big, daytime: true, largeNow: true }), true);
  assert.equal(quickLocalAllowed({ game: true, inWindow: false, bytes: big, daytime: true, largeNow: true }), false);
});

test("quick ask: the one-off's end is a clock time (today, or tomorrow once passed) or hours, never over 12 hours", () => {
  const now = new Date(2026, 11, 14, 15, 0, 0);
  assert.equal(quickLargeEnd(now, { until: "18:00" }), new Date(2026, 11, 14, 18, 0, 0).getTime());
  assert.equal(quickLargeEnd(now, { hours: 3 }), now.getTime() + 3 * 3_600_000);
  assert.equal(quickLargeEnd(now, { until: "2:30" }), new Date(2026, 11, 15, 2, 30, 0).getTime());
  assert.match((quickLargeEnd(now, { until: "14:00" }) as { error: string }).error, /more than 12 hours/);
  assert.match((quickLargeEnd(now, { hours: 13 }) as { error: string }).error, /at most 12/);
  assert.match((quickLargeEnd(now, {}) as { error: string }).error, /HH:MM/);
});

test("quick ask: prefer <provider> goes only to that provider at low reasoning (medium with think), with its count", async () => {
  const seen: Array<{ provider: string; used: number; effort?: string; schemaLine?: string; model?: string }> = [];
  const q = new QuickAsk(deps({
    turns: { "freecloud/auto": turnOf({ text: "cloud" }) },
    named: async (provider, o) => {
      if (o.used >= 2) return { error: `Today's limit of 2 quick answers from ${provider} is reached.` };
      return { model: `${provider}/m`, run: async (a) => (seen.push({ provider, used: o.used, effort: a.effort, schemaLine: a.schemaLine, ...(o.model ? { model: o.model } : {}) }), { ok: true, text: "```json\n{\"a\":1}\n```" }) };
    },
  }));
  const ok = (x: ReturnType<typeof parseAsk>) => x as Exclude<ReturnType<typeof parseAsk>, { error: string }>;
  const a = await q.ask(ok(parseAsk({ prompt: "Hi?", prefer: "codex", schema: { type: "object" } })));
  assert.deepEqual(a.ok && [a.text, a.model], ['{"a":1}', "codex/m"]);
  assert.deepEqual([seen[0]?.effort, /JSON schema/.test(seen[0]?.schemaLine ?? "")], ["low", true]);
  await q.ask(ok(parseAsk({ prompt: "Why?", prefer: "codex", think: "low" })));
  assert.equal(seen[1]?.effort, "medium");
  // Each provider has its own count; over its cap the reason comes back and no other model answers.
  const c = await q.ask(ok(parseAsk({ prompt: "Again?", prefer: "codex" })));
  assert.deepEqual([c.ok, !c.ok && c.error], [false, "Today's limit of 2 quick answers from codex is reached."]);
  const g = await q.ask(ok(parseAsk({ prompt: "x", prefer: "ghostcli", model: "claude-sonnet-5" })));
  assert.deepEqual([g.ok, seen.at(-1)?.provider, seen.at(-1)?.used, seen.at(-1)?.model], [true, "ghostcli", 0, "claude-sonnet-5"]);
  // Not wired: refused.
  assert.equal((await new QuickAsk(deps({ turns: {} })).ask(ok(parseAsk({ prompt: "x", prefer: "codex" })))).ok, false);
  assert.ok("error" in parseAsk({ prompt: "x", prefer: "codex", device: "gpu" }), "device is for the local model only");
  assert.ok("error" in parseAsk({ prompt: "x", prefer: "Bad Name!" }));
  assert.ok("error" in parseAsk({ prompt: "x", prefer: "cloud", model: "m" }));
});

test("quick ask: prefer phone uses a loaded GPU model, never loads it by day, and says why", async () => {
  const turns: Record<string, ModelTurn> = { "quickask|gpu|m.gguf": turnOf({ text: "gpu" }), "quickask|cpu|s.gguf": turnOf({ text: "cpu" }), "freecloud/auto": turnOf({ text: "cloud" }) };
  const base = { game: false } as const;
  const q = (state: { cpu?: { loaded: boolean; allowedToLoad: boolean }; gpu?: { loaded: boolean }; game?: boolean }) =>
    new QuickAsk(deps({ turns, cloudModels: () => ["freecloud/auto"], phone: async () => ({ state: { ...base, ...state }, cpuId: "quickask|cpu|s.gguf", gpuId: "quickask|gpu|m.gguf" }) }));
  const ask = { prompt: "x", maxTokens: 10, prefer: "phone" } as const;
  const gpu = await q({ cpu: { loaded: false, allowedToLoad: false }, gpu: { loaded: true } }).ask(ask);
  assert.ok(gpu.ok && gpu.text === "gpu" && /GPU model was already loaded/.test(gpu.model));
  const day = await q({ cpu: { loaded: false, allowedToLoad: false } }).ask(ask);
  assert.ok(day.ok && day.text === "cloud" && /by day/.test(day.model));
  const game = await q({ cpu: { loaded: true, allowedToLoad: true }, game: true }).ask(ask);
  assert.ok(game.ok && game.text === "cloud" && /game/.test(game.model));
});

test("quick ask prefer phone: a provider whose quota is out is skipped and the answer says so", async () => {
  const turns: Record<string, ModelTurn> = { "freecloud/auto": turnOf({ text: "READY" }), "claude/sonnet": turnOf({ text: "claude" }) };
  const q = new QuickAsk(deps({ turns, cloudModels: () => ["claude/sonnet", "freecloud/auto"], cloudQuotaOut: (id) => (id.startsWith("claude/") ? "claude" : undefined) }));
  const r = await q.ask({ prompt: "x", maxTokens: 10, prefer: "phone" });
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.match(r.model, /^freecloud\/auto \(provider; quota out: claude\)$/);
  }
  const all = new QuickAsk(deps({ turns, cloudModels: () => ["claude/sonnet"], cloudQuotaOut: () => "claude" }));
  const none = await all.ask({ prompt: "x", maxTokens: 10, prefer: "phone" });
  assert.equal(none.ok, false);
  if (!none.ok) assert.match(none.error, /quota/);
});

/** The guard as the server connects it, with one folder's answer (`undefined`: not asked yet). */
async function withFolderAnswer(answer: boolean | undefined, run: (folder: string) => Promise<void>): Promise<void> {
  const folder = "/projects/app";
  const settings = { privacy: { codeToTraining: false, codeFolders: answer === undefined ? {} : { [codeFolderKey(folder)]: answer } } };
  setPrivacyGuard(() => ({ mode: privacyModeOf(undefined), neverSend: [], codeMayTrain: (f, id, unattended) => codeMayTrain(settings, f, id, unattended) }));
  try {
    await run(folder);
  } finally {
    setPrivacyGuard(undefined);
  }
}

test("quick ask from a code chat: a named provider that may train gets the question only with the folder's yes", async () => {
  for (const answer of [undefined, false, true]) {
    await withFolderAnswer(answer, async (folder) => {
      const sent: string[] = [];
      const q = new QuickAsk(deps({ turns: {}, named: async (p) => ({ model: `${p}/m`, run: async () => (sent.push(p), { ok: true, text: "ok" }) }) }));
      const code = { folder, unattended: false };
      for (const provider of ["gemini", "ghostcli", "freecloud", "fc-groq"]) {
        const r = await q.ask({ prompt: "x", maxTokens: 10, prefer: provider, code });
        assert.equal(r.ok, answer === true, `${provider} with answer ${answer}`);
        if (!r.ok) assert.match(r.error, /may train/);
      }
      assert.equal(sent.length, answer === true ? 4 : 0);
      // A service that does not train, and an ask that is not from a code chat, are as before.
      assert.equal((await q.ask({ prompt: "x", maxTokens: 10, prefer: "codex", code })).ok, true);
      assert.equal((await q.ask({ prompt: "x", maxTokens: 10, prefer: "gemini" })).ok, true);
    });
  }
});

test("quick ask from a code chat: the cloud list skips the services the folder did not allow", async () => {
  await withFolderAnswer(undefined, async (folder) => {
    const pool: string[] = [];
    const paid: string[] = [];
    const turns = { "freecloud/auto": turnOf({ text: "pool", seen: pool }), "anthropic/m": turnOf({ text: "paid", seen: paid }) };
    const code = { folder, unattended: false };
    const q = new QuickAsk(deps({ turns, cloudModels: () => ["freecloud/auto", "anthropic/m"] }));
    for (const prefer of ["cloud", "phone"]) {
      const r = await q.ask({ prompt: "x", maxTokens: 10, prefer, code });
      assert.equal(r.ok && r.text, "paid", prefer);
    }
    const only = new QuickAsk(deps({ turns, cloudModels: () => ["freecloud/auto"] }));
    const none = await only.ask({ prompt: "x", maxTokens: 10, prefer: "cloud", code });
    assert.match(none.ok ? "" : none.error, /may train/);
    assert.equal(pool.length, 0);
    assert.equal(paid.length, 2);
  });
});

test("quick ask: an outside caller cannot set the code folder", () => {
  assert.equal("code" in (parseAsk({ prompt: "x", code: { folder: "/a", unattended: false } }) as object), false);
});
