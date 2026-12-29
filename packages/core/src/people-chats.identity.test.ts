import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { chatSlug, chatStats, parseInstagram, parseWhatsApp } from "./people-chats.js";

/** The golden file the Rust port (kesher-core `people_chats`) is tested against. */
const FIXTURE = new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/people_chats.jsonl", import.meta.url);

const latin1 = (s: string) => Buffer.from(s, "utf8").toString("latin1");

const WHATSAPP: Array<[string, string?]> = [
  ["13/11/2026, 16:20 - Messages and calls are end-to-end encrypted.\n13/11/2026, 16:20 - דנה: היי\nמה שלומך?\n13/11/2026, 16:21 - Roee: בסדר: ואת?\n14/11/2026, 9:05 - דנה: <Media omitted>", "דנה"],
  ["\u200e[11/13/26, 4:20:11 PM] Dana: hi\n[11/13/26, 12:01:00 AM] Roee: late"],
  ["2026-11-13, 16:20 - A: x"],
  ["13.11.2026, 4:20 p.m. - A: dots\r\n14.11.2026, 12:05 a.m. - B: night\r\n"],
  ["13/11/2026, 4:20\u202fPM - A: narrow space\n01/13/2026, 1:00 - B: month first now?"],
  ["01/13/2026, 1:00 - B: month first\n02/03/2026, 1:00 - A: x"],
  ["13/11/2026, 4:20 אחה״צ - A: hebrew pm\n13/11/2026, 12:20 לפנה״צ - A: hebrew am"],
  ["31/02/2026, 10:00 - A: odd day\n40/13/2026, 10:00 - A: bad\n01/01/2026, 25:00 - A: bad hour"],
  ["hello\n\n13/11/2026, 10:00 - A:\n13/11/2026, 10:01 - : nobody\n13/11/2026, 10:02 - A: ok\n\n  more  \n"],
  ["[13/11/26, 10:00:05] A very long name that goes beyond sixty characters in total length: no\n[13/11/26, 10:00:06] Name: a: b"],
  ["", "empty"],
];

const INSTAGRAM: unknown[][] = [
  [{ title: "Dana", messages: [{ sender_name: "Dana", timestamp_ms: 1794579700000, photos: [{}] }, { sender_name: "Roee", timestamp_ms: 1794579611000, content: latin1("שלום") }] }],
  [
    { title: latin1("דנה"), messages: [{ sender_name: latin1("דנה"), timestamp_ms: 1794579611123.9, content: "plain é", videos: [] }] },
    { messages: [{ sender_name: "A", timestamp_ms: 1000, audio_files: [{}] }, { sender_name: "B", timestamp_ms: 2000, share: { link: "https://x.test/a" } }, { sender_name: "C", content: "no time" }, { sender_name: "D", timestamp_ms: 3000 }, { timestamp_ms: 5, content: "no sender" }] },
  ],
  [{ nothing: true }],
  [null, 3, "x", { messages: [] }],
  [{ title: "T", messages: [{ sender_name: "Z", timestamp_ms: 1, content: "\u00e9\u00e9 caf\u00e9 \u{1F600}" }, { sender_name: "Y", timestamp_ms: 1, content: latin1("ok ✓") }, { sender_name: "X", timestamp_ms: 0, content: "\u00c3" }] }],
];

const SLUGS: Array<[string, string]> = [
  ["whatsapp", "Dana & Roee"],
  ["instagram", "דנה כהן"],
  ["whatsapp", "  --  "],
  ["whatsapp", "x".repeat(80)],
  ["instagram", "Ünïcode 2026!"],
  ["whatsapp", "ＡＢＣ １２３"],
  ["whatsapp", "a\u00a0b"],
];

interface Case {
  fn: string;
  in: unknown;
}

function run(fn: string, input: unknown): unknown {
  const i = input as { text?: string; title?: string; parts?: unknown[]; chat?: Parameters<typeof chatStats>[0]; source?: string };
  if (fn === "whatsapp") return parseWhatsApp(i.text!, i.title);
  if (fn === "instagram") {
    try {
      return parseInstagram(i.parts!);
    } catch (e) {
      return { error: (e as Error).message };
    }
  }
  if (fn === "stats") return chatStats(i.chat!);
  return chatSlug(i.source!, i.title!);
}

function cases(): Case[] {
  const out: Case[] = [];
  for (const [text, title] of WHATSAPP) out.push({ fn: "whatsapp", in: title === undefined ? { text } : { text, title } });
  for (const parts of INSTAGRAM) out.push({ fn: "instagram", in: { parts } });
  for (const [source, title] of SLUGS) out.push({ fn: "slug", in: { source, title } });
  for (const c of [...out]) {
    if (c.fn === "whatsapp" || c.fn === "instagram") {
      const chat = run(c.fn, c.in) as { error?: string };
      if (!chat.error) out.push({ fn: "stats", in: { chat } });
    }
  }
  return out;
}

test("the golden people-chats file is what the TypeScript makes", () => {
  const text = `${cases().map((c) => JSON.stringify({ fn: c.fn, in: c.in, out: run(c.fn, c.in) })).join("\n")}\n`;
  // Delete the file to write it again.
  if (!existsSync(FIXTURE)) writeFileSync(FIXTURE, text);
  assert.equal(readFileSync(FIXTURE, "utf8"), text);
});
