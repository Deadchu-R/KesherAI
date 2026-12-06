import test from "node:test";
import assert from "node:assert/strict";
import { PICK_MODELS, parseCuratedUpdate, rankForTask } from "./model-recommend.js";
import { isRepoId, pickFilePattern, pickLoadSettings, pickRepo, planPick } from "./pick-source.js";

const BIG = { vramGb: 24, ramGb: 64 };

test("isRepoId accepts owner/name and refuses anything that could change a URL", () => {
  assert.equal(isRepoId("unsloth/Qwen3.6-27B-GGUF"), true);
  for (const bad of ["", "a", "a/b/c", "../x/y", "a/b?x=1", "a b/c", "http://x/y", 5, undefined]) assert.equal(isRepoId(bad), false, String(bad));
});

test("pickFilePattern finds the quant file only, not a longer tag or a projector", () => {
  const re = new RegExp(pickFilePattern("Q4_K_M")!, "i");
  assert.ok(re.test("Qwen3.6-27B-Q4_K_M.gguf"));
  assert.ok(re.test("Q4_K_M.gguf"));
  assert.ok(!re.test("Qwen3.6-27B-IQ4_K_M.gguf"));
  assert.ok(!re.test("mmproj-F16.gguf"));
  assert.ok(!re.test("Qwen3.6-27B-Q4_K_M-00001-of-00002.gguf"));
  assert.equal(pickFilePattern("Q4.*"), undefined, "an unsafe tag gives no pattern");
});

test("pickRepo: a row's own repo wins, the built-in map covers known picks, others have none", () => {
  const known = PICK_MODELS.find((m) => m.id === "qwen36-27b")!;
  assert.equal(pickRepo(known), "unsloth/Qwen3.6-27B-GGUF");
  assert.equal(pickRepo({ ...known, repo: "me/Other-GGUF" }), "me/Other-GGUF");
  assert.equal(pickRepo({ ...known, repo: "../evil" }), "unsloth/Qwen3.6-27B-GGUF", "a bad repo falls back to the map");
  assert.equal(pickRepo({ id: "gemma4-e4b" }), undefined);
});

test("planPick builds the setup plan with the sized context, 8-bit context memory and Flash Attention", () => {
  const row = rankForTask("code", BIG).find((r) => r.model.id === "qwen3-coder-30b-a3b")!;
  const plan = planPick(row, "code")!;
  assert.equal(plan.model.repo, "unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF");
  assert.ok(new RegExp(plan.model.filePattern, "i").test("Qwen3-Coder-30B-A3B-Instruct-IQ4_XS.gguf"));
  assert.equal(plan.model.goodForCode, true);
  assert.deepEqual(plan.settings, { ctx: row.contextTokens, kv: "q8_0", flash: "on" });
  assert.deepEqual(pickLoadSettings(row), plan.settings);
});

test("planPick refuses a pick with no known repo and one that cannot run here", () => {
  const noRepo = rankForTask("router", BIG).find((r) => r.model.id === "gemma4-e4b")!;
  assert.equal(planPick(noRepo, "router"), undefined);
  const tiny = rankForTask("code", { vramGb: 2, ramGb: 4 });
  for (const r of tiny) if (!r.possible) assert.equal(planPick(r, "code"), undefined);
});

test("a curated update can name a repo; a bad one is dropped but the row stays", () => {
  const row = { id: "x-1", name: "X", quant: "Q4_K_M", weightsGb: 5, kvGbPer32k: 0.5, refTps: 60, quality: { chat: 70 } };
  const [ok, bad] = parseCuratedUpdate([{ ...row, repo: "me/X-GGUF" }, { ...row, id: "x-2", repo: "../x" }]);
  assert.equal(ok!.repo, "me/X-GGUF");
  assert.equal(bad!.repo, undefined);
});
