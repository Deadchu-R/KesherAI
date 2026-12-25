import { test } from "node:test";
import assert from "node:assert/strict";
import { applySetting, currentSetting, settingsTool } from "./chat-tools-settings.js";
import { KesherConfigSchema } from "./config.js";
import type { KesherConfig } from "./config.js";

const config = () => ({ meetings: { keepRecording: false, keepRecordingDays: 30, speakers: true }, notifications: { desktop: true, minSeconds: 60 }, speech: { language: "auto" }, activeModels: {}, taskInbox: {}, remote: { enabled: false } }) as unknown as KesherConfig;

test("change_setting: only listed keys, checked values, always a card with old → new", async () => {
  const c = config();
  let saved = 0;
  const save = () => void saved++;
  assert.match(await applySetting(c, "meetings.keepRecordingDays", 7, save), /30 → 7/);
  assert.equal(currentSetting(c, "meetings.keepRecordingDays"), 7);
  assert.match(await applySetting(c, "meetings.keepRecordingDays", 99999, save), /^Not changed/);
  assert.match(await applySetting(c, "remote.enabled", true, save), /only be changed in Settings/);
  assert.equal((c as unknown as { remote: { enabled: boolean } }).remote.enabled, false, "remote access never changes from a chat");
  assert.match(await applySetting(c, "speech.language", "he; rm -rf", save), /^Not changed/);
  assert.match(await applySetting(c, "activeModels.image", "sdcpp/x/y.gguf", save), /→ sdcpp\/x\/y.gguf/);
  assert.equal(saved, 2);
  assert.match(await applySetting(c, "taskInbox.leadAutoResume", true, save), /\(not set\) → true/);
  assert.match(await applySetting(c, "taskInbox.nightSelfCheck", false, save), /→ false/);
  assert.match(await applySetting(c, "taskInbox.failover.askFirst", false, save), /→ false/, "the failover group is made when it was never saved");
  const tool = settingsTool(c, save);
  assert.equal(tool.spec.name, "change_setting");
  assert.match(tool.askFirst!({ key: "meetings.keepRecording", value: true }) ?? "", /false → true/, "the card always shows old → new");
});

for (const [key, before, value, invalid] of [
  ["taskInbox.codex.model", "gpt-6.2-sol", "gpt-6-luna", "model@high"],
  ["taskInbox.codex.effort", "medium", "high", "ultra"],
  ["taskInbox.codex.askModel", "", "gpt-6.1-terra", "model with spaces"],
  ["taskInbox.codex.askEffort", "low", "medium", ""],
  ["taskInbox.codex.askCap", 300, 0, 2001],
  ["taskInbox.claude.maxTurns", 80, 120, 4],
  ["taskInbox.claude.maxTokens", 0, 25_000_000, 2_000_000_001],
  ["taskInbox.claude.sameFailureStop", 2, 3, 11],
  ["taskInbox.claude.model", "sonnet", "opus", "bad name"],
  ["taskInbox.claude.effort", "medium", "high", "max"],
  ["taskInbox.geminiCode.thinking", "low", "high", "medium"],
  ["quickAsk.providerCap", 300, 5000, false],
  ["taskInbox.notWhileGame", true, false, "maybe"],
] as const) {
  test(`change_setting: ${key} checks values and saves after approval`, async () => {
    const c = KesherConfigSchema.parse({});
    let saved = 0;
    const tool = settingsTool(c, () => void saved++);
    assert.equal(currentSetting(c, key), before);
    assert.ok(tool.askFirst!({ key, value })?.includes(`${before} → ${value}`));
    assert.equal(currentSetting(c, key), before);
    assert.equal(saved, 0);
    assert.match(await applySetting(c, key, invalid, () => void saved++), /^Not changed/);
    assert.equal(currentSetting(c, key), before);
    assert.equal(saved, 0);
    await applySetting(c, key, value, () => void saved++);
    assert.equal(currentSetting(c, key), value);
    assert.equal(saved, 1);
    assert.equal(c.taskInbox.codex.enabled, false);
  });
}

test("change_setting: taskInbox.hangMinutes takes 0 or 10-240, and the config schema agrees", async () => {
  const c = config();
  const save = () => undefined;
  assert.match(await applySetting(c, "taskInbox.hangMinutes", 60, save), /→ 60/);
  assert.match(await applySetting(c, "taskInbox.hangMinutes", 0, save), /→ 0/);
  for (const bad of [5, 241, 12.5]) assert.match(await applySetting(c, "taskInbox.hangMinutes", bad, save), /^Not changed/);
  const parse = (n: number) => KesherConfigSchema.shape.taskInbox.safeParse({ hangMinutes: n }).success;
  assert.deepEqual([0, 10, 240, 9, 241].map(parse), [true, true, true, false, false]);
});

test("change_setting: remoteDesktop.defaultMonitor takes an id, primary or all; access stays out", async () => {
  const c = { remoteDesktop: { enabled: false, defaultMonitor: "primary" } } as unknown as KesherConfig;
  assert.match(await applySetting(c, "remoteDesktop.defaultMonitor", "2", () => undefined), /primary → 2/);
  assert.match(await applySetting(c, "remoteDesktop.defaultMonitor", "a b", () => undefined), /^Not changed/);
  assert.match(await applySetting(c, "remoteDesktop.enabled", true, () => undefined), /only be changed in Settings/);
  assert.equal(c.remoteDesktop.enabled, false);
});

test("change_setting: the dispatcher's switch and exploration, also when its group was never saved", async () => {
  const c = KesherConfigSchema.parse({});
  const save = () => undefined;
  assert.match(await applySetting(c, "taskInbox.dispatch.on", false, save), /→ false/);
  assert.match(await applySetting(c, "taskInbox.dispatch.exploration", "0.5", save), /→ 0\.5/);
  for (const bad of [-0.1, 1.5, "", "a lot"]) assert.match(await applySetting(c, "taskInbox.dispatch.exploration", bad, save), /^Not changed/);
  assert.deepEqual(KesherConfigSchema.shape.taskInbox.parse(c.taskInbox).dispatch, { on: false, exploration: 0.5, threads: 4 });
});

test("change_setting: the trip watches' settings and the home airport; travel keys stay out", async () => {
  const c = KesherConfigSchema.parse({});
  const save = () => undefined;
  assert.match(await applySetting(c, "travel.origin", " hfa ", save), /TLV → HFA/);
  assert.match(await applySetting(c, "travel.origin", "Haifa", save), /^Not changed/);
  assert.match(await applySetting(c, "travel.everyHours", 12, save), /6 → 12/);
  assert.match(await applySetting(c, "travel.dropPercent", "15", save), /8 → 15/);
  assert.match(await applySetting(c, "travel.dropShekel", 5, save), /^Not changed/);
  assert.match(await applySetting(c, "travel.travelpayoutsToken", "x", save), /only be changed in Settings/);
  assert.equal(KesherConfigSchema.shape.travel.parse(c.travel).origin, "HFA");
});

test("change_setting: the model team settings change from a chat, the model files do not", async () => {
  const c = KesherConfigSchema.parse({});
  const save = () => {};
  assert.match(await applySetting(c, "chat.outputFilter", "strict", save), /\(not set\) → strict/, "the chat group is made when it was never saved");
  assert.equal(c.chat?.outputFilter, "strict");
  assert.match(await applySetting(c, "chat.outputFilter", "loud", save), /^Not changed/);
  assert.match(await applySetting(c, "shortAnswers", false, save), /→ false/);
  assert.match(await applySetting(c, "toolCap", 200, save), /^Not changed/);
  assert.match(await applySetting(c, "distill.model", "x.gguf", save), /only be changed in Settings/);
});
