import test from "node:test";
import assert from "node:assert/strict";
import { BUNDLED_BUILD, autoEngineDue, autoModelDue, bundledUpgradeDue, findBundledEngine } from "./engine-auto.js";

const base = { installed: false, autoInstall: undefined, busy: false, failedBefore: false };

test("a missing engine installs by itself", () => {
  assert.equal(autoEngineDue(base), true);
  assert.equal(autoEngineDue({ ...base, autoInstall: true }), true);
});

test("nothing starts when the engine is there, switched off, busy or failed before", () => {
  assert.equal(autoEngineDue({ ...base, installed: true }), false);
  assert.equal(autoEngineDue({ ...base, autoInstall: false }), false);
  assert.equal(autoEngineDue({ ...base, busy: true }), false);
  assert.equal(autoEngineDue({ ...base, failedBefore: true }), false);
});

test("the bundled CPU engine is found by its program and a valid VERSION tag", () => {
  const files: Record<string, string> = { "/res/llama-cpu/llama-server": "", "/res/llama-cpu/VERSION": "b12110\n" };
  const exists = (p: string) => p.replace(/\\/g, "/") in files;
  const read = (p: string) => files[p.replace(/\\/g, "/")];
  assert.deepEqual(findBundledEngine("/res", "linux", exists, read)?.version, "b12110");
  assert.equal(findBundledEngine(undefined, "linux", exists, read), undefined, "a dev run has no resources folder");
  assert.equal(findBundledEngine("/res", "win32", exists, read), undefined, "no .exe on this fake disk");
  assert.equal(findBundledEngine("/res", "linux", exists, () => "latest; rm -rf"), undefined, "an odd tag is not trusted");
  assert.equal(findBundledEngine("/res", "linux", exists, () => undefined), undefined, "no VERSION file");
});

test("the bundled build is replaced only when a card can use a download", () => {
  assert.equal(bundledUpgradeDue(BUNDLED_BUILD, true), true);
  assert.equal(bundledUpgradeDue(BUNDLED_BUILD, false), false);
  assert.equal(bundledUpgradeDue("CUDA 12.4", true), false);
  assert.equal(bundledUpgradeDue(undefined, true), false);
});

const model = { consentGb: 10, hasChatModel: false, engineInstalled: true, busy: false, failedBefore: false, modelGb: 5, freeGb: 100 };

test("the starter model downloads by itself only with consent that covers its size", () => {
  assert.equal(autoModelDue(model), true);
  assert.equal(autoModelDue({ ...model, consentGb: undefined }), false);
  assert.equal(autoModelDue({ ...model, consentGb: 0 }), false);
  assert.equal(autoModelDue({ ...model, consentGb: 4 }), false);
});

test("no quiet model download when a model exists, the engine is missing or busy, it failed, or the disk is tight", () => {
  assert.equal(autoModelDue({ ...model, hasChatModel: true }), false);
  assert.equal(autoModelDue({ ...model, engineInstalled: false }), false);
  assert.equal(autoModelDue({ ...model, busy: true }), false);
  assert.equal(autoModelDue({ ...model, failedBefore: true }), false);
  assert.equal(autoModelDue({ ...model, freeGb: 9 }), false);
  assert.equal(autoModelDue({ ...model, freeGb: undefined }), false);
  assert.equal(autoModelDue({ ...model, gameRunning: true }), false, "a download also loads the model: not during a game");
  assert.equal(autoModelDue({ ...model, gameRunning: false }), true);
});
