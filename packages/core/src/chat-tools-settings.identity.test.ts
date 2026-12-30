import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { applySetting, currentSetting, SETTABLE, settingsTool } from "./chat-tools-settings.js";
import type { KesherConfig } from "./config.js";

test("chat_tools_settings matches the Rust fixture", async () => {
  const cases: object[] = [];
  const table = Object.entries(SETTABLE).map(([key, { about }]) => [key, about]);
  const tool = settingsTool({} as KesherConfig, () => {});
  cases.push({ kind: "table", expected: { table, risk: tool.risk, spec: tool.spec } });

  const base = {
    meetings: { keepRecording: false, keepRecordingDays: 30, speakers: true },
    notifications: { desktop: true, minSeconds: 60 },
    speech: { language: "auto" },
    activeModels: {},
    taskInbox: {
      codex: { model: "gpt-6.2-sol", effort: "medium", askModel: "", askEffort: "low", askCap: 300, enabled: false },
      claude: { maxTurns: 80, maxTokens: 0, sameFailureStop: 2, model: "sonnet", effort: "medium" },
      geminiCode: { thinking: "low" },
      notWhileGame: true,
    },
    quickAsk: { providerCap: 300 },
    remote: { enabled: false },
    remoteDesktop: { enabled: false, defaultMonitor: "primary" },
    travel: { origin: "TLV", everyHours: 6, dropPercent: 8, dropShekel: 150 },
  };
  const inputs: Array<{ key?: unknown; value?: unknown }> = [
    { key: "meetings.keepRecording", value: "true" },
    { key: "meetings.keepRecording", value: 1 },
    { key: "meetings.keepRecordingDays", value: 7 },
    { key: "meetings.keepRecordingDays", value: 99999 },
    { key: "meetings.keepRecordingDays", value: "0x10" },
    { key: "remote.enabled", value: true },
    { key: "speech.language", value: "he; rm -rf" },
    { key: "speech.language", value: "he-IL" },
    { key: "speech.language", value: " he " },
    { key: "activeModels.image", value: "sdcpp/x/y.gguf" },
    { key: "activeModels.chat", value: "מודל מקומי" },
    { key: "activeModels.video", value: "" },
    { key: "activeModels.music", value: "first\nsecond" },
    { key: "activeModels.3d", value: "א" + "😀".repeat(150) },
    { key: "taskInbox.leadAutoResume", value: true },
    { key: "taskInbox.nightSelfCheck", value: false },
    { key: "taskInbox.failover.askFirst", value: false },
    { key: "taskInbox.dispatch.on", value: false },
    ...["0.5", -0.1, 1.5, "", "a lot", null, [0.25]].map((value) => ({ key: "taskInbox.dispatch.exploration", value })),
    ...[60, 0, 10, 240, 5, 9, 241, 12.5, null, []].map((value) => ({ key: "taskInbox.hangMinutes", value })),
    ...["2", " primary ", "all", "a b", "מסך", null].map((value) => ({ key: "remoteDesktop.defaultMonitor", value })),
    { key: "remoteDesktop.enabled", value: true },
    ...[" hfa ", "Haifa", "חיפה"].map((value) => ({ key: "travel.origin", value })),
    { key: "travel.everyHours", value: 12 },
    { key: "travel.dropPercent", value: "15" },
    { key: "travel.dropShekel", value: 5 },
    { key: "travel.travelpayoutsToken", value: "x" },
    { key: "chat.outputFilter", value: "strict" },
    { key: "chat.outputFilter", value: "loud" },
    { key: "chat.runGuardAdvise", value: false },
    { key: "shortAnswers", value: false },
    { key: "toolCap", value: 200 },
    { key: "distill.model", value: "x.gguf" },
    { key: "notifications.minSeconds", value: null },
    { key: "notifications.minSeconds" },
    { key: "taskInbox.codex.askCap", value: " 0025 " },
    { key: "taskInbox.codex.askCap", value: "0x10" },
    { key: "taskInbox.codex.askCap", value: 1000000000 },
    { key: "taskInbox.codex.dailyCap", value: "1000000000" },
    { key: "quickAsk.providerCap", value: 1000000000 },
    { key: "taskInbox.codex.askModel", value: "org/model:tag" },
    { key: "taskInbox.codex.askModel", value: " GPT-6.1-TERRA " },
    { key: "taskInbox.codex.askModel", value: "Kodex" },
    { key: "taskInbox.codex.model", value: "  " },
    { key: "taskInbox.claude.model", value: " alias:[id]-1 " },
    { key: "taskInbox.claude.effort", value: "" },
    { key: "taskInbox.ghostcli.thinking", value: "" },
    { key: "taskInbox.opencode.thinking", value: "high" },
    { key: "taskInbox.localThinking", value: { text: "עברית" } },
    { key: "", value: "" },
    { key: "__proto__", value: {} },
    { key: ["speech.language"], value: "he" },
    { key: { name: "speech.language" }, value: 1 },
    {},
  ];
  for (const [key, valid, invalid] of [
    ["taskInbox.codex.model", "gpt-6-luna", "model@high"],
    ["taskInbox.codex.effort", "high", "ultra"],
    ["taskInbox.codex.askModel", "gpt-6.1-terra", "model with spaces"],
    ["taskInbox.codex.askEffort", "medium", ""],
    ["taskInbox.codex.askCap", 0, 2001],
    ["taskInbox.claude.maxTurns", 120, 4],
    ["taskInbox.claude.maxTokens", 25_000_000, 2_000_000_001],
    ["taskInbox.claude.sameFailureStop", 3, 11],
    ["taskInbox.claude.model", "opus", "bad name"],
    ["taskInbox.claude.effort", "high", "max"],
    ["taskInbox.geminiCode.thinking", "high", "medium"],
    ["quickAsk.providerCap", 5000, false],
    ["taskInbox.notWhileGame", false, "maybe"],
  ] as const) {
    inputs.push({ key, value: valid }, { key, value: invalid });
  }

  for (const [config, input] of [
    ...inputs.map((input) => [base, input] as const),
    [{}, { key: "meetings.keepRecording", value: true }],
    [{}, { key: "taskInbox.dispatch.on", value: true }],
    [{ taskInbox: { dispatch: null } }, { key: "taskInbox.dispatch.on", value: true }],
    [{ chat: null }, { key: "chat.outputFilter", value: "normal" }],
    [{ speech: { language: null } }, { key: "speech.language", value: "he" }],
  ] as const) {
    const next = structuredClone(config) as unknown as KesherConfig;
    let saves = 0;
    const save = () => void saves++;
    const tool = settingsTool(next, save);
    const key = String(input.key);
    const before = currentSetting(next, key);
    const checked = Object.hasOwn(SETTABLE, key) ? SETTABLE[key]!.check(input.value) : undefined;
    const askFirst = tool.askFirst!(input);
    const preview = await tool.preview!(input);
    assert.equal(saves, 0);
    assert.deepEqual(next, config);
    const output = await applySetting(next, key, input.value, save);
    const after = currentSetting(next, key);
    const runConfig = structuredClone(config) as unknown as KesherConfig;
    let runSaves = 0;
    const run = await settingsTool(runConfig, () => void runSaves++).run(input);
    assert.deepEqual(runConfig, next);
    assert.equal(runSaves, saves);
    cases.push({ kind: "change", config, input, expected: { before, checked, askFirst, preview, output, after, config: next, saves, run } });
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("chat_tools_settings", cases);
  assert.equal(JSON.stringify(readGolden("chat_tools_settings")), JSON.stringify(cases));
});
