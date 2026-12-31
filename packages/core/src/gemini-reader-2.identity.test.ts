import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  chatKind, GEMINI_HOME, hasPrefix, LOAD_WAIT_MS, MAX_PLAIN_PROBES_PER_RUN, MAX_WAITING_PROMPTS, MENU_BUTTON, MORE_CHATS,
  parseChats, PROBE_DELAY_MS, SEEN_STOP,
} from "./gemini-reader.js";

test("gemini reader part 2: Rust identity fixture", () => {
  const prefixes: [string, string][] = [
    ["KesherAI research: whales", "KesherAI research:"], ["  kesherai   RESEARCH: x", "KesherAI research:"], ["\u200fמחקר: לוויתנים", "מחקר:"],
    ["anything", ""], ["", "a"], ["abc", "abcd"],
  ];
  const titles = [
    "KesherAI#12 whales", "KesherAI#12 plan", "kesherai#7 Plan: x", "KesherAI#7 planning", "KesherAI#1234567 x", "KesherAI#3", "\u200eKesherAI#4\u00a0 plan",
    "KesherAI research: a", "KesherAI plan: b", "KesherAI#4x", "plan", "", "KesherAI#5 לוויתנים",
  ];
  const settings = [
    { prefix: "KesherAI research:", planOn: true, planPrefix: "KesherAI plan:" },
    { prefix: "KesherAI research:", planOn: false, planPrefix: "KesherAI plan:" },
    { prefix: "KesherAI plan: long", planOn: true, planPrefix: "KesherAI plan:" },
  ];
  const link = (label: string, href: string, n = 1): string => `${n}: link "${label}" → ${href}`;
  const pages = [
    [link("Whales", "/app/abc123"), link("Again", "/app/abc123"), link("Settings", "/app/settings"), link("Gems", "/app/gems-x"), link("Short", "/app/abc")],
    [link("שיחה \u200f על  לוויתנים", "https://gemini.google.com/app/heb_ch-at?x=1#y"), link("Other", "https://example.com/app/abcdef1"), link("  ", "/app/blank01")],
    [link("Up", "../app/zzzzzz1"), link("Relative", "app/relative1"), link('A "quoted" name', "/app/quoted01"), link("Upper", "HTTPS://GEMINI.GOOGLE.COM/app/upper001"), link("Plain", "http://gemini.google.com/app/plain001")],
    [`2: button "x" → /app/abcdef2`, "plain text", link("x".repeat(250), "/app/long0001"), link("Deep", "/app/abcdef/more"), link("Js", "javascript:alert(1)"), link("Bad", "http://[bad")],
    [],
  ];
  const buttons = ["Main menu", "תפריט", "הרחבת התפריט", "פתח את התפריט", "Show more", "הצג עוד", "עוד צ'אטים", "More chats", "menus", "other", ""];
  const cases = [
    { kind: "limits", result: { MAX_PLAIN_PROBES_PER_RUN, SEEN_STOP, PROBE_DELAY_MS, LOAD_WAIT_MS, MAX_WAITING_PROMPTS, GEMINI_HOME } },
    ...prefixes.map(([title, prefix]) => ({ kind: "hasPrefix", title, prefix, result: hasPrefix(title, prefix) })),
    ...settings.flatMap((s) => titles.map((title) => ({ kind: "chatKind", title, ...s, result: chatKind(title, s) ?? null }))),
    ...pages.map((elements) => ({ kind: "parseChats", elements, result: parseChats({ url: GEMINI_HOME, title: "", text: "", elements }) })),
    ...buttons.map((label) => ({ kind: "buttons", label, result: [MENU_BUTTON.test(label), MORE_CHATS.test(label)] })),
  ];
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_2", cases);
  assert.deepEqual(readGolden("gemini_reader_2").map((value: unknown) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
});
