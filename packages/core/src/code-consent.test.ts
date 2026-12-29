import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { codeFolderKey, codeMayTrain } from "./code-consent.js";
import { dataPaths, loadConfig } from "./config.js";
import { guardMessages, isPrivacySkip, setPrivacyGuard } from "./privacy-guard.js";

const folder = join(tmpdir(), "some-project");

test("a new install sends a folder's code to a training service only after a yes", () => {
  assert.equal(codeMayTrain({}, folder, "gemini/x", false), false);
  assert.equal(codeMayTrain({ privacy: { codeFolders: { [codeFolderKey(folder)]: true } } }, `${folder}/`, "gemini/x", false), true);
  // A folder's no wins over the install-wide setting and the Task inbox's switch.
  const no = { privacy: { codeToTraining: true, codeFolders: { [codeFolderKey(folder)]: false } }, taskInbox: { geminiCode: { freeTrainingOk: true } } };
  assert.equal(codeMayTrain(no, folder, "gemini/x", true), false);
  // The Task inbox's switch counts for a run no one watches, for its own service only.
  const inbox = { taskInbox: { geminiCode: { freeTrainingOk: true } } };
  assert.equal(codeMayTrain(inbox, folder, "gemini/x", true), true);
  assert.equal(codeMayTrain(inbox, folder, "gemini/x", false), false);
  assert.equal(codeMayTrain(inbox, folder, "mistral/x", true), false);
});

test("the guard stops a code session's request to a training service until the folder is allowed", () => {
  const messages = [{ role: "user" as const, content: "fix the loop" }];
  let allowed = false;
  setPrivacyGuard(() => ({ mode: "ask", neverSend: [], codeMayTrain: () => allowed }));
  try {
    assert.throws(() => guardMessages("gemini/gemini-2.5-flash", messages, { codeFolder: folder }), /Privacy guard: blocked/);
    assert.throws(() => guardMessages("gemini/gemini-2.5-flash", messages, { codeFolder: folder, unattended: true }), (e: Error) => isPrivacySkip(e.message));
    // Not a code session, or a service that does not train: as before.
    assert.equal(guardMessages("gemini/gemini-2.5-flash", messages).messages.length, 1);
    assert.equal(guardMessages("llamacpp/local", messages, { codeFolder: folder }).messages.length, 1);
    allowed = true;
    assert.equal(guardMessages("gemini/gemini-2.5-flash", messages, { codeFolder: folder }).messages.length, 1);
  } finally {
    setPrivacyGuard(undefined);
  }
});

test("a new install gets the careful defaults and an installed one keeps its own", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-careful-"));
  try {
    const fresh = await loadConfig(dataPaths(join(root, "new")));
    assert.equal(fresh.privacy.codeToTraining, false);
    assert.equal(fresh.taskInbox.opencode.freeTrainingOk, false);
    assert.equal(fresh.taskInbox.geminiCode.freeTrainingOk, false);
    assert.equal(fresh.taskInbox.autonomy?.autoMerge, undefined);
    assert.equal(fresh.quickAsk.daytime, false);
    assert.equal(fresh.engines.noDayLoads, true);

    // An installed file as an older version left it: no privacy group and nothing saved for the changed settings.
    const old = dataPaths(join(root, "old"));
    await loadConfig(old);
    const file = JSON.parse(await readFile(old.config, "utf8")) as { defaultsKept: number; privacy?: unknown; quickAsk: { daytime?: boolean }; taskInbox: { opencode?: unknown; geminiCode?: unknown } };
    file.defaultsKept = 1;
    delete file.privacy;
    delete file.quickAsk.daytime;
    delete file.taskInbox.opencode;
    delete file.taskInbox.geminiCode;
    await writeFile(old.config, JSON.stringify(file));
    const kept = await loadConfig(old);
    assert.equal(kept.privacy.codeToTraining, true);
    assert.equal(kept.taskInbox.opencode.freeTrainingOk, true);
    assert.equal(kept.taskInbox.geminiCode.freeTrainingOk, true);
    assert.equal(kept.taskInbox.autonomy?.autoMerge, true);
    assert.equal(kept.quickAsk.daytime, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("only a saved true is a yes for a folder", () => {
  for (const saved of ["false", "true", 1, {}, null]) {
    const settings = { privacy: { codeToTraining: true, codeFolders: { [codeFolderKey("/work/app")]: saved as unknown as boolean } } };
    assert.equal(codeMayTrain(settings, "/work/app", "gemini/x", false), false, JSON.stringify(saved));
  }
});
