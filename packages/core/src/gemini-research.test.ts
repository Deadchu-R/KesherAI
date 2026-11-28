import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { geminiResearchOrder, tryGeminiModels } from "./gemini-research.js";
import { clearModelGone, isMarkedGone } from "./model-gone.js";

const m = (name: string, category = "chat") => ({ id: `gemini:${name}`, providerModelId: name, category });
const list = [m("gemini-2.5-flash"), m("gemini-flash-latest"), m("gemini-3-flash"), m("gemini-flash-lite-latest"), m("gemma-3-27b-it"), m("gemini-3-flash-image"), m("text-embedding-004", "embedding")];

beforeEach(() => clearModelGone());

test("research order: flash-latest, newest Flash, lite, Gemma; no image or embedding models", () => {
  assert.deepEqual(geminiResearchOrder(list).map((x) => x.providerModelId), ["gemini-flash-latest", "gemini-3-flash", "gemini-flash-lite-latest", "gemma-3-27b-it", "gemini-2.5-flash"]);
});

test("a 404 'no longer available' marks the model gone and the next one answers; later orders skip it", async () => {
  const seen: string[] = [];
  const out = await tryGeminiModels(geminiResearchOrder(list), async (x) => {
    seen.push(x.providerModelId);
    if (x.providerModelId === "gemini-flash-latest") throw new Error("POST .../chat/completions -> 404 Not Found: This model models/gemini-2.5-flash is no longer available to new users");
    return "report";
  });
  assert.equal(out, "report");
  assert.deepEqual(seen, ["gemini-flash-latest", "gemini-3-flash"]);
  assert.ok(isMarkedGone("gemini:gemini-flash-latest"));
  assert.ok(!geminiResearchOrder(list).some((x) => x.providerModelId === "gemini-flash-latest"));
});

test("a busy answer moves on; a quota error or an abort stops at once", async () => {
  let n = 0;
  assert.equal(await tryGeminiModels(list.slice(0, 3), async () => { if (n++ === 0) throw new Error("503 UNAVAILABLE"); return "ok"; }), "ok");
  n = 0;
  await assert.rejects(tryGeminiModels(list.slice(0, 3), async () => { n++; throw new Error("429 quota exceeded"); }), /quota/);
  assert.equal(n, 1);
  await assert.rejects(tryGeminiModels([], async () => "x"), /lists no chat model/);
});
