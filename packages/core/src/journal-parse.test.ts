import { test } from "node:test";
import assert from "node:assert/strict";
import { dayKey, dayStats, meetingTranscript, parseInsights, parseMeeting, skipReason } from "./journal-parse.js";

const morning = new Date(2026, 0, 1, 9).getTime();
const minute = 60_000;

test("dayKey changes at local midnight and pads the month and day", () => {
  const midnight = new Date(2026, 0, 1).getTime();
  assert.equal(dayKey(midnight - 1), "2025-12-31");
  assert.equal(dayKey(midnight), "2026-01-01");
});

test("skipReason uses app rules before title rules and permits ordinary windows", () => {
  assert.equal(skipReason("", "", []), undefined);
  assert.equal(skipReason("Editor.exe", "Draft", ["", "Edit"]), undefined);
  assert.equal(skipReason("Editor.exe", "Incognito", ["  editor.EXE  "]), "excluded");
  assert.equal(skipReason("Bitwarden.EXE", "Incognito", ["bitwarden"]), "password-manager");
  assert.equal(skipReason("Browser", "Incognito", []), "private-window");
  assert.equal(skipReason("Browser", "Sign in - Google Accounts", []), "sensitive");
});

test("dayStats totals time per app and hour and tracks switches and focus", () => {
  const hours = Array.from({ length: 24 }, (_, i) => i === 9 ? 4 : 0);
  assert.deepEqual(dayStats([], 60), {
    activeMinutes: 0,
    apps: [],
    switches: 0,
    longestFocus: { app: "", minutes: 0 },
    meetings: [],
    hours: Array.from({ length: 24 }, () => 0),
  });
  assert.deepEqual(dayStats([
    { t: morning, app: "Editor", title: "Draft" },
    { t: morning + minute, app: "Editor", title: "Draft" },
    { t: morning + 2 * minute, app: "Browser", title: "Reference" },
    { t: morning + 3 * minute, app: "", title: "", idle: true },
    { t: morning + 4 * minute, app: "", title: "" },
  ], 60), {
    activeMinutes: 4,
    apps: [{ app: "Editor", minutes: 2 }, { app: "Browser", minutes: 1 }, { app: "?", minutes: 1 }],
    switches: 1,
    longestFocus: { app: "Editor", minutes: 2 },
    meetings: [],
    hours,
  });
});

const call = { t: morning, app: "Teams", title: "Weekly sync | Microsoft Teams" };
const idle = { t: morning, app: "", title: "", idle: true };

test("dayStats keeps meetings of at least two minutes and caps each capture at 150% of the interval", () => {
  assert.deepEqual(dayStats([call, { ...idle, t: morning + 2 * minute - 1 }], 120).meetings, []);
  for (const [gap, duration] of [
    [2 * minute, 2 * minute],
    [2 * minute + 1, 2 * minute + 1],
    [3 * minute - 1, 3 * minute - 1],
    [3 * minute, 3 * minute],
    [3 * minute + 1, 3 * minute],
  ] as const) {
    assert.deepEqual(dayStats([call, { ...idle, t: morning + gap }], 120).meetings, [
      { t0: morning, t1: morning + duration, title: call.title },
    ]);
  }
});

test("dayStats merges meetings only when the gap is shorter than five minutes", () => {
  const first = { t0: morning, t1: morning + 2 * minute, title: call.title };
  const captures = [call, { ...idle, t: first.t1 }];
  const last = (gap: number) => ({ ...call, t: first.t1 + gap, title: "Follow-up | Microsoft Teams" });
  const close = last(5 * minute - 1);
  assert.deepEqual(dayStats([...captures, close], 120).meetings, [
    { ...first, t1: close.t + 2 * minute },
  ]);
  for (const gap of [5 * minute, 5 * minute + 1]) {
    const next = last(gap);
    assert.deepEqual(dayStats([...captures, next], 120).meetings, [
      first, { t0: next.t, t1: next.t + 2 * minute, title: next.title },
    ]);
  }
});

test("dayStats breaks a focus streak when the user goes idle", { todo: "Idle resets the switch counter but leaves the focus streak open" }, () => {
  const editing = { t: morning, app: "Editor", title: "Draft" };
  const stats = dayStats([
    editing, { ...idle, t: morning + minute }, { ...editing, t: morning + 10 * minute },
  ], 60);
  assert.deepEqual(stats.longestFocus, { app: "Editor", minutes: 1 });
});

test("parseInsights reads fenced CRLF JSON and keeps entity names longer than one trimmed character", () => {
  const text = [
    "Here are the insights.", "```json", "{",
    '  "observations": [{"text":"Edited the draft","kind":"work"}, {"text":7}],',
    '  "actions": [{"text":"Review the draft","who":"Me"}, null],',
    '  "entities": [{"name":" "}, {"name":" A "}, {"name":"AB","kind":"project"}, {"name":"ABC"}]',
    "}", "```",
  ].join("\r\n");
  assert.deepEqual(parseInsights(text), {
    observations: [{ text: "Edited the draft", kind: "work" }],
    actions: [{ text: "Review the draft", who: "Me" }],
    entities: [{ name: "AB", kind: "project" }, { name: "ABC" }],
  });
});

test("parseInsights returns empty lists for empty or truncated input", () => {
  const empty = { observations: [], actions: [], entities: [] };
  assert.deepEqual(parseInsights(""), empty);
  assert.deepEqual(parseInsights("{\r\n  \"observations\": [{\"text\":\"Drafted\"}],\r\n  \"actions\": ["), empty);
});

test("meetingTranscript formats local time and speaker labels", () => {
  assert.equal(meetingTranscript({ segments: [] }), "");
  assert.equal(meetingTranscript({ segments: [
    { t: morning, who: "me", text: "Ready?\r\nLet's start." },
    { t: morning + minute, who: "others", speaker: 1, text: "Ready." },
    { t: morning + 2 * minute, who: "others", text: "Agreed." },
    { t: morning + 3 * minute, text: "Next item" },
  ] }), "[09:00] Me: Ready?\r\nLet's start.\n[09:01] Speaker 1: Ready.\n[09:02] Others: Agreed.\n[09:03] Next item");
});

test("parseMeeting reads a fenced CRLF write-up and skips malformed entries", () => {
  const text = [
    "```json", "{",
    '  "summary": "Reviewed the draft.",',
    '  "decisions": ["Use the draft", 2],',
    '  "actions": [{"text":"Send the draft","who":"Me"}, {"text":"Schedule review","who":""}, null]',
    "}", "```",
  ].join("\r\n");
  assert.deepEqual(parseMeeting(text), {
    summary: "Reviewed the draft.",
    decisions: ["Use the draft"],
    actions: [{ text: "Send the draft", who: "Me" }, { text: "Schedule review" }],
  });
});

test("parseMeeting caps summaries at 3000 characters and decisions at 30 strings", () => {
  const summary = "a".repeat(3000);
  const decisions = Array.from({ length: 30 }, (_, i) => `Decision ${i + 1}`);
  const expected = { summary, decisions, actions: [] };
  assert.deepEqual(parseMeeting(JSON.stringify({ summary, decisions })), expected);
  assert.deepEqual(parseMeeting(JSON.stringify({ summary: summary + "b", decisions: [null, ...decisions, "Extra"] })), expected);
  assert.equal(parseMeeting(summary).summary, summary);
  assert.equal(parseMeeting(summary + "b").summary, summary);
});

test("parseMeeting falls back to trimmed text for a cut-off last line", () => {
  const truncated = '{\r\n  "summary": "Reviewed the draft.",\r\n  "decisions": ["Use the';
  assert.deepEqual(parseMeeting(""), { summary: "", decisions: [], actions: [] });
  assert.deepEqual(parseMeeting("\r\n" + truncated), { summary: truncated, decisions: [], actions: [] });
});
