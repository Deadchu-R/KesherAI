import assert from "node:assert/strict";
import { test } from "node:test";
import { updateWaitsOf } from "@kesher/shared";
import { updateConfirmBox } from "./update-confirm.js";

const none = { chats: [], downloads: [], updating: false, study: 0, gameMode: false, engineBusy: 0, builds: [] };

test("tray update: no box when free, the named list with Wait / Update anyway when busy", () => {
  assert.equal(updateConfirmBox(updateWaitsOf({ ...none, builds: [{ key: "night:x" }] }, 0), false), undefined);
  const box = updateConfirmBox(updateWaitsOf({ ...none, chats: [{ name: "Fix the hub", status: "running" }], downloads: [{ label: "qwen.gguf" }] }, 0), false)!;
  assert.deepEqual(box.buttons, ["Wait (installs when the computer is free)", "Update now anyway"]);
  assert.match(box.detail, /Chat working: Fix the hub/);
  assert.match(box.detail, /Download: qwen\.gguf/);
  assert.equal(box.cancelId, 0);
  // An install already running: only "Wait".
  assert.equal(updateConfirmBox(updateWaitsOf({ ...none, updating: true }, 0), true)!.buttons.length, 1);
});
