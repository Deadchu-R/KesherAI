import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { codeRules, designRules } from "@kesher/shared";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { GeminiBatches, type GeminiBatchSaved } from "./gemini-batch.js";
import { geminiBatchRoutes } from "./routes/gemini-batch.js";

test("Gemini batch route answers match the Rust fixture", async () => {
  const now = Date.UTC(2026, 11, 5, 18);
  const initial: GeminiBatchSaved = { marks: {}, gem: "old", limits: { perCopy: 4 } };
  const items = [
    { id: 12, title: "KesherAI#12 מחקר 😀", category: "notes", deep: false, prompt: "כתוב סיכום 😀" },
    { id: 13, title: "מחקר מעמיק", category: "notes", deep: true, prompt: "השווה דוגמאות", sentAt: now - 60000 },
  ];
  const codes = [{ id: "c1", title: "KesherAI-C#c1 תצוגה", prompt: "דוגמה חסומה 😀" }];
  const entries = [
    ...items.map(({ id, deep, sentAt, ...item }) => ({
      ...item, id: String(id), kind: deep ? "deep" : "research",
      ...(sentAt ? { sentAt: new Date(sentAt).toISOString() } : {}),
    })),
    ...codes.map((item) => ({ ...item, kind: "code", category: "" })),
  ];
  const rules = { design: designRules(), code: codeRules(), context: "הקשר 😀", rule: "כתוב בעברית." };
  const remote = true;
  const heldWord = "חסומה";
  const researchEvents: Array<{ sent: boolean; ids: number[] }> = [];
  const folder = await mkdtemp(join(tmpdir(), "gemini-batch-answers-"));
  const app = Fastify();
  try {
    const file = join(folder, "state.json");
    await writeFile(file, JSON.stringify(initial));
    let blocked = false;
    const batches = new GeminiBatches({
      source: async () => ({ tasks: [], proposals: [] }),
      // A blocked call's rules hold the held word. The service remembers `leaks` by text, so the text itself changes.
      research: async () => ({ items, context: blocked ? `${rules.context} ${heldWord}` : rules.context, rule: rules.rule }),
      code: async () => ({ codes }),
      now: () => now,
      hubUrl: () => remote ? "https://hub.invalid" : undefined,
      leaks: (text) => text.includes(heldWord),
      load: async () => JSON.parse(await readFile(file, "utf8")) as GeminiBatchSaved,
      save: async (value) => writeFile(file, JSON.stringify(value)),
      markResearch: async (ids) => (researchEvents.push({ sent: true, ids }), ids.length),
      unmarkResearch: async (ids) => (researchEvents.push({ sent: false, ids }), ids.length),
    });
    await app.register((instance, _options, done) => {
      void geminiBatchRoutes(instance, batches).then(() => done(), done);
    });

    const calls = [
      ["GET", ""],
      ["GET", "/limits"],
      ["PUT", "/limits", { perCopy: 8.9, maxInFlight: 999, copyChars: 1 }],
      ["PUT", "/limits", null],
      ["PUT", "/limits", { perCopy: "7", copyChars: 8000 }],
      ["GET", "/limits"],
      ["PUT", "/mode", { mode: "link" }],
      ["PUT", "/mode", { mode: "text" }],
      ["PUT", "/mode", { mode: "connector" }],
      ["PUT", "/mode", { mode: "copy" }],
      ["PUT", "/mode", null],
      ["PUT", "/order", { order: ["code:c1", "research:12", "code:c1", "design:missing"] }],
      ["GET", ""],
      ["PUT", "/order", { order: ["code:c1:extra"] }],
      ["PUT", "/order", { order: Array<string>(2001).fill("code:c1") }],
      ["PUT", "/order", {}],
      ["POST", "/state", { ids: ["research:12", "research:12", "code:missing"], action: "sent" }],
      ["POST", "/state", { ids: ["research:12"], action: "waiting" }],
      ["POST", "/state", { ids: ["research:12", "deep:13"], action: "done" }],
      ["POST", "/state", { ids: [], action: "sent" }],
      ["POST", "/state", null],
      ["POST", "/state", { ids: [42], action: "sent" }],
      ["POST", "/state", { ids: ["code:c1:extra"], action: "wrong" }],
      ["POST", "/state", { ids: ["code:c1\n"], action: "sent" }],
      ["POST", "/state", { ids: Array<string>(201).fill("code:c1"), action: "sent" }],
      ["POST", "/state", { ids: ["code:c1"], action: "wrong" }],
      ["PUT", "/order", { order: [] }],
      ["GET", ""],
      ["GET", "/gem"],
      ["PUT", "/gem", { setUp: true }],
      ["GET", "/gem"],
      ["PUT", "/gem", { setUp: false }],
      ["GET", "/gem"],
      ["PUT", "/gem", { setUp: "true" }],
      ["PUT", "/gem"],
      ["GET", "/gem", undefined, true],
      ["PUT", "/gem", { setUp: true }, true],
      ["PUT", "/gem", { setUp: false }, true],
    ] as const;
    const answers = [];
    for (const [method, path, body, blockGem = false] of calls) {
      blocked = blockGem;
      const res = await app.inject({
        method,
        url: `/api/gemini-batch${path}`,
        ...(body === undefined ? {} : {
          headers: { "content-type": "application/json" },
          payload: JSON.stringify(body),
        }),
      });
      answers.push({ method, path, body, blockGem, status: res.statusCode, json: res.json<unknown>() });
    }
    const cases = [{ now, initial, entries, remote, heldWord, rules, answers, researchEvents }];
    if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_batch_answers", cases);
    assert.equal(JSON.stringify(readGolden("gemini_batch_answers")), JSON.stringify(cases));
  } finally {
    await app.close();
    await rm(folder, { recursive: true, force: true });
  }
});
