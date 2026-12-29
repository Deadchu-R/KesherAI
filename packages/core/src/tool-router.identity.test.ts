import { test } from "node:test";
import assert from "node:assert/strict";
import { CHAT_TOOL_GROUPS } from "./chat-tool-groups.js";
import { asksRecurring, engineAsk, flowIntent, intentNote, isSimpleTurn, missingNote, musicNote, parseGroups, scheduleNote, SEARCH_TOOLS, ToolRouter, type AskJson, type FlowIntent, type Route } from "./tool-router.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

/** The cases of crates/kesher-tools/tests/tool_router.rs: what the TypeScript router makes of made-up messages. */

const texts = [
  "", " ", "hi", "תודה רבה!", "what's the capital of France?", "מה השעה בטוקיו?", "תצייר לי חתול", "תפתח את האתר", "תכתוב מסמך", "שנה את הסצנה ביוניטי", "draw a cat",
  "חפש מה קרה היום בעולם ותצייר משהו", "something else", "make a tileable wall texture", "תעשה לי טקסטורת קיר שחוזרת", "a seamless wood floor material", "a sprite of a stone with a moss texture",
  "תעשה אייקון של מטבע למשחק", "תעשה טקסטורת לבנים ותשים על האובייקט שבחרתי", "a normal map for the selected object in Unity", "חומר pbr", "חומר\u00a0PBR", "בלי תפר", "SPRITE sheet", "ICON FOR THE APP",
  "icon for my game", "buttons art", "sprites2", "ſprite", "textureſ", "ספרייט", "כפתורים למשחק", "סמל למשחק", "xpbr", "pbr_x", "selection", "unselected", "מסומן", "נבחר",
  "תיצור לי שיר על אביר", "ממש שיר אמפי3", "תכתוב מנגינה", "make me a song", "a 30 second mp3", "a lo-fi beat", "write a track about rain", "תעשה לי מוזיקה לרקע", "תצייר לי שיר ככריכה", "an album cover for my song",
  "תיצור לי תמונה של חתול", "תכתוב לי שיר על האביב", "חפש באינטרנט תמונות של חתולים ותצייר אחת", "פתח בדפדפן את https://example.com/docs", "open example.com/pricing and tell me the cheapest plan",
  "Open http://127.0.0.1:1/article and tell me who wrote it", "summarise https://example.com/a for me",
  "Every morning at 9 remind me to drink a glass of water.", "each night check the build", "remind me daily", "DAILY", "every 2 weeks", "everyday", "every dayx", "xdaily", "on a schedule", "weeKly", "weeſly",
  "every\u00a0hour", "every\nmonday", "כל בוקר ב-9 תזכיר לי לשתות מים", "בכל יום תבדוק את המייל", "מדי שבוע תסכם לי", "כל 6 שעות", "כל יום ראשון", "כל ימות השבוע", "בימי חול", "אוכל בוקר", "הכל יום", "אבכל יום",
  "weekdays at 8:30 send me the news", "every 6 hours check the server", "Remind me in 20 minutes to call mom", "תזכיר לי עוד שעה להתקשר", "what is the daily bread in Hebrew",
  "מצא לי את הטיסה הכי זולה מתל אביב לרומא במרץ 2027, תראה לוח מחירים", "fix the bug in app.ts", "explain closures", "תכתוב לי שיר", "read https://x.com", "`ls`", "x".repeat(200), "y".repeat(160), "y".repeat(161), "a\nb", "  padded  ",
  "HTTP://X", "a-b.c", "file.abcdef", "file.abcde", "..\\x", "a / b", "summary please", "ANALYSE this", "analyze this", "FIX", "prefix", "שירות", "😀", "😀😀", "ab", "abc",
  `${"m ".repeat(999)}draw a cat`, `${"😀".repeat(1000)} song`,
  ...CHAT_TOOL_GROUPS.flatMap((g) => g.words.slice(0, 3).map((w) => `please ${w} now`)),
];

const available = ["browser_back", "browser_click", "browser_navigate", "browser_open", "browser_read", "browser_screenshot", "browser_snapshot", "browser_type", "document", "generate_image", "make_music", "make_pbr_texture", "make_ui_sprite", "read_file", "schedule_task", "set_timer", "speak_text", "travel_search", "flight_prices", "unity_create_pbr_material", "unity_import_sprite", "unity_scene", "web_search", "deep_research"];
const chats: Array<[string[], string[]]> = [[available, []], [["read_file"], []], [available, ["images", "timers", "web"]], [["web_search", "generate_image", "speak_text"], []], [[], []]];
const answers = ['{"groups":["web","nonsense"]}', '{"groups":["images","video","web","docs"]}', 'Sure: {"groups":["unity","unity",3,null]} bye', "not json", '{"groups":"web"}', "{}", '{"groups":[],"groups":["audio"]}', "} {", '{"groups":["web"]}'];
const raws = [...answers, "", "{", "}", "[1]", '["groups"]', '{"groups":[1,2]}', 'a{"groups":["docs"]}b}', '{"groups":["images"]'];

const noteTools = [[], ["make_pbr_texture"], ["make_pbr_texture", "unity_create_pbr_material"], ["make_ui_sprite"], ["make_ui_sprite", "unity_import_sprite"], ["unity_create_pbr_material"], ["make_music"], ["speak_text"], ["schedule_task"], ["set_timer"]];

type Case = { fn: string; in: unknown; out: unknown };

async function build(): Promise<Case[]> {
  const cases: Case[] = [];
  const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out === undefined ? null : out });
  add("searchTools", null, SEARCH_TOOLS);
  for (const t of texts) {
    add("flowIntent", { text: t }, flowIntent(t));
    add("asksRecurring", { text: t }, asksRecurring(t));
    add("isSimpleTurn", { text: t, groups: [] }, isSimpleTurn(t, []));
    add("isSimpleTurn", { text: t, groups: ["images"] }, isSimpleTurn(t, ["images"]));
  }
  for (const tools of noteTools) {
    for (const intent of ["pbr", "sprite", undefined] as Array<FlowIntent | undefined>) add("intentNote", { intent, tools }, intentNote(intent, tools));
    for (const music of [true, false, undefined]) add("musicNote", { music, tools }, musicNote(music, tools));
    for (const recurring of [true, false, undefined]) add("scheduleNote", { recurring, tools }, scheduleNote(recurring, tools));
  }
  for (const raw of raws) add("parseGroups", { raw }, parseGroups(raw));
  const m = (group: string, needs: string) => ({ group, needs });
  for (const missing of [[], [m("images", "image-model")], [m("video", "video-model"), m("audio", "comfyui")]] as Route["missing"][]) add("missingNote", { missing }, missingNote(missing));
  // Words only.
  for (const t of texts) {
    for (const [avail, off] of chats) add("route", { text: t, available: avail, off }, await new ToolRouter().route(t, avail, off, false));
  }
  // With the model: one router over many messages, its answers in turn; `seen` is what reached the model.
  const seen: unknown[] = [];
  let next = 0;
  const ask: AskJson = async (system, user, schema) => {
    const answer = next % (answers.length + 1);
    next++;
    seen.push({ system: next === 1 ? system : system.length, user, schema: next === 1 ? schema : null });
    if (answer === answers.length) throw new Error("down");
    return answers[answer]!;
  };
  const router = new ToolRouter({ ask: () => ask, cacheSize: 3 });
  const asked = ["draw a cat", "draw a cat", "  draw a cat  ", "תיצור לי שיר", ...texts.slice(0, 40), "draw a cat", texts.at(-1)!, texts.at(-2)!, texts.at(-3)!];
  for (const t of asked) {
    const before = seen.length;
    const route = await router.route(t, available, [], true);
    add("modelRoute", { text: t, available }, { route, asked: seen.slice(before) });
  }
  // The engine's call, with a fake fetch.
  const real = globalThis.fetch;
  const replies: Array<[number, string]> = [[200, '{"choices":[{"message":{"content":"{\\"groups\\":[]}"}}]}'], [200, "{}"], [200, '{"choices":[]}'], [200, '{"choices":[{"message":{"content":null}}]}'], [500, "no"], [404, ""]];
  try {
    for (const slots of [undefined, 0, 1, 2, 3, 4]) {
      for (const ownSlotOnly of [false, true]) {
        for (const ready of [true, false]) {
          for (const [status, body] of slots === 3 && ready ? replies : replies.slice(0, 1)) {
            for (const strict of [false, true]) {
              const input = { slots: slots ?? 0, ownSlotOnly, ready, status, body, strict, maxTokens: slots === 4 ? 12 : null };
              let request: unknown = null;
              globalThis.fetch = (async (url: string, init: { method: string; headers: unknown; body: string }) => {
                request = { url, headers: init.headers, body: init.body };
                return new Response(body, { status });
              }) as unknown as typeof fetch;
              const call = engineAsk({ baseUrl: () => "http://127.0.0.1:1/v1", apiKey: "made-up", ready: () => ready, ...(slots === undefined ? {} : { slots: () => slots }), ...(slots === 4 ? { maxTokens: 12 } : {}), ownSlotOnly });
              let out: unknown = { made: false };
              if (call) {
                const result = await call("s", "שאלה", { type: "object" }, new AbortController().signal, { strict }).then((ok) => ({ ok }), (e: Error) => ({ error: e.message }));
                out = { made: true, request, ...result };
              }
              add("engineAsk", input, out);
            }
          }
        }
      }
    }
  } finally {
    globalThis.fetch = real;
  }
  return cases;
}

test("the tool router's golden cases", async () => {
  const cases = await build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("tool_router", cases);
  assert.deepEqual(readGolden("tool_router").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
