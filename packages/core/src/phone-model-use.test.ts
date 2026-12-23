import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exposureAreaOf } from "@kesher/shared";
import { askPhoneUse, phoneModelUseTools, phoneUseReport, phoneUseText, readPhoneUse, PHONE_USE_WAIT_MS } from "./phone-model-use.js";

const folder = async (t: { after: (fn: () => Promise<void>) => void }) => {
  const root = await mkdtemp(join(tmpdir(), "phone-use-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
};

test("a change asked on the computer reaches the phone once", async (t) => {
  const root = await folder(t);
  await askPhoneUse(root, "always", 1000);
  const first = await phoneUseReport(root, { use: "offline", ready: true }, 2000);
  assert.equal(first?.wanted?.use, "always");
  assert.match(phoneUseText(await readPhoneUse(root), 2000), /waits/);
  assert.deepEqual(await phoneUseReport(root, { use: "always", ready: true, seen: first!.wanted!.id }, 3000), {});
  assert.doesNotMatch(phoneUseText(await readPhoneUse(root), 3000), /waits/);
});

test("a later change on the phone wins, an old request expires, and a bad report is refused", async (t) => {
  const root = await folder(t);
  await askPhoneUse(root, "off", 1000);
  assert.deepEqual(await phoneUseReport(root, { use: "always", changedAgoMs: 500 }, 5000), {});
  assert.match(phoneUseText(await readPhoneUse(root), 5000), /was not taken/);
  assert.equal((await phoneUseReport(root, { use: "offline", changedAgoMs: 4500 }, 5000))?.wanted?.use, "off");
  assert.deepEqual(await phoneUseReport(root, { use: "offline" }, 1001 + PHONE_USE_WAIT_MS), {});
  assert.equal(await phoneUseReport(root, { use: "sometimes" }, 2000), undefined);
});

test("connected apps reach the tools, and setting is a write (it waits for the owner's yes there)", () => {
  const tools = phoneModelUseTools("/nowhere");
  assert.deepEqual(tools.map((x) => [x.spec.name, x.risk, exposureAreaOf(x.spec.name)]), [["phone_model_status", "read", "remote"], ["phone_model_set", "write", "remote"]]);
});

test("a phone report at the same moment as a new request does not lose the request", async (t) => {
  const root = await folder(t);
  for (let i = 0; i < 20; i++) {
    const use = i % 2 ? "off" : "always";
    await Promise.all([askPhoneUse(root, use, 1000 + i), phoneUseReport(root, { use: "offline" }, 1000 + i), phoneUseReport(root, { use: "offline" }, 1000 + i)]);
    assert.equal((await readPhoneUse(root)).wanted?.at, 1000 + i, `round ${i}`);
  }
});
