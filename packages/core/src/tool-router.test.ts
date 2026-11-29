import { test } from "node:test";
import assert from "node:assert/strict";
import { asksRecurring, scheduleNote, engineAsk, flowIntent, intentNote, isSimpleTurn, missingNote, musicNote, parseGroups, ToolRouter, type AskJson } from "./tool-router.js";
import { groupsByWords } from "./chat-tool-groups.js";

const available = ["browser_open", "document", "generate_image", "read_file", "unity_scene", "web_search"];

test("without the engine, the words route the message (Hebrew and English)", async () => {
  const r = new ToolRouter();
  assert.deepEqual((await r.route("תצייר לי חתול", available, [], true)).tools, ["generate_image"]);
  assert.deepEqual((await r.route("תפתח את האתר", available, [], true)).tools, ["browser_open"]);
  assert.deepEqual((await r.route("תכתוב מסמך", available, [], true)).tools, ["document"]);
  assert.deepEqual((await r.route("שנה את הסצנה ביוניטי", available, [], true)).tools, ["unity_scene"]);
});

test("the engine's pick adds to the words, is cached per message, and is skipped when tool search is off", async () => {
  let calls = 0;
  const ask: AskJson = async () => {
    calls++;
    return '{"groups": ["web", "nonsense"]}';
  };
  const r = new ToolRouter({ ask: () => ask });
  assert.deepEqual((await r.route("חפש מה קרה היום בעולם ותצייר משהו", available, [], true)).tools, ["generate_image", "web_search"]);
  await r.route("חפש מה קרה היום בעולם ותצייר משהו", available, [], true);
  assert.equal(calls, 1);
  await r.route("something else", available, [], false);
  assert.equal(calls, 1);
});

test("a slow or failing engine falls back to the words", async () => {
  const slow: AskJson = (_s, _u, _schema, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
  const r = new ToolRouter({ ask: () => slow, timeoutMs: 20 });
  assert.deepEqual((await r.route("draw a cat", available, [], true)).groups, ["images"]);
  const broken = new ToolRouter({ ask: () => async () => { throw new Error("down"); } });
  assert.deepEqual((await broken.route("draw a cat", available, [], true)).groups, ["images"]);
});

test("groups turned off are never routed to; a needed group without tools is reported missing", async () => {
  const r = new ToolRouter();
  assert.deepEqual((await r.route("draw a cat", available, ["images"], false)).tools, []);
  const missing = (await r.route("תצייר לי חתול", ["read_file"], [], false)).missing;
  assert.deepEqual(missing, [{ group: "images", needs: "image-model" }]);
  assert.match(missingNote(missing)!, /offer_install.*image-model|image-model.*offer_install/s);
  assert.equal(missingNote([]), undefined);
});

test("the model's answer is read strictly", () => {
  assert.deepEqual(parseGroups('{"groups":["images","video","web","docs"]}'), ["images", "video", "web"]);
  assert.deepEqual(parseGroups("not json"), []);
  assert.deepEqual(parseGroups('Sure: {"groups":["unity","unity"]}'), ["unity"]);
});

test("simple turns: short, no tool group, no code, files, links or careful work", () => {
  for (const t of ["hi", "תודה רבה!", "what's the capital of France?", "מה השעה בטוקיו?"]) assert.equal(isSimpleTurn(t, []), true, t);
  assert.equal(isSimpleTurn("hi", ["image"]), false, "a tool group means tools");
  for (const t of ["fix the bug in app.ts", "explain closures", "תכתוב לי שיר", "read https://x.com", "`ls`", "x".repeat(200), "a\nb", ""]) assert.equal(isSimpleTurn(t, []), false, t);
});

test("the router's engine call is pinned to the other slot when the engine has one per kind", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: { body: string }) => {
    bodies.push(JSON.parse(init.body) as Record<string, unknown>);
    return new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }] }), { status: 200 });
  }) as unknown as typeof fetch;
  try {
    const ask = (slots: number) => engineAsk({ baseUrl: () => "http://127.0.0.1:1/v1", apiKey: "k", ready: () => true, slots: () => slots })!;
    await ask(3)("s", "u", {}, new AbortController().signal);
    await ask(1)("s", "u", {}, new AbortController().signal);
  } finally {
    globalThis.fetch = real;
  }
  assert.equal(bodies[0]!.id_slot, 2);
  assert.equal(bodies[1]!.id_slot, undefined, "one slot: llama.cpp picks");
  assert.equal(bodies[1]!.cache_prompt, true);
});

test("the router's engine call never shares the chat's slot: with ownSlotOnly, no call unless the engine has a slot for it", () => {
  const ask = (slots: number) => engineAsk({ baseUrl: () => "http://127.0.0.1:1/v1", apiKey: "k", ready: () => true, slots: () => slots, parallelChats: () => 1, ownSlotOnly: true });
  // One slot (llama.cpp's default): the router's prompt would replace the chat's cached prompt before every turn.
  assert.equal(ask(1), undefined);
  assert.equal(ask(2), undefined);
  // A slot per kind with one chat at a time: the router gets its own (pinned to slot 2 above).
  assert.equal(typeof ask(3), "function");
});

test("a tileable texture or a sprite picks its flow by itself (Hebrew and English), with Unity when it names the selection", async () => {
  assert.equal(flowIntent("make a tileable wall texture"), "pbr");
  assert.equal(flowIntent("תעשה לי טקסטורת קיר שחוזרת"), "pbr");
  assert.equal(flowIntent("a seamless wood floor material"), "pbr");
  assert.equal(flowIntent("a sprite of a stone with a moss texture"), "sprite");
  assert.equal(flowIntent("תעשה אייקון של מטבע למשחק"), "sprite");
  assert.equal(flowIntent("תצייר לי חתול"), undefined);
  const tools = ["generate_image", "make_pbr_texture", "make_ui_sprite", "unity_create_pbr_material", "unity_import_sprite", "unity_scene"];
  const r = new ToolRouter();
  const pbr = await r.route("תעשה טקסטורת לבנים ותשים על האובייקט שבחרתי", tools, [], true);
  assert.equal(pbr.intent, "pbr");
  assert.ok(pbr.tools.includes("make_pbr_texture") && pbr.tools.includes("unity_create_pbr_material"));
  assert.match(intentNote(pbr.intent, pbr.tools)!, /call make_pbr_texture[\s\S]*not generate_image[\s\S]*apply_to \["selection"\]/);
  const plain = await r.route("make a tileable wall texture", tools, [], true);
  assert.ok(!plain.tools.includes("unity_scene"));
  assert.doesNotMatch(intentNote(plain.intent, plain.tools)!, /unity/);
  assert.equal(intentNote("pbr", ["generate_image"]), undefined, "no note without the tool");
  assert.match(intentNote("sprite", ["make_ui_sprite", "unity_import_sprite"])!, /make_ui_sprite[\s\S]*unity_import_sprite/);
  assert.deepEqual((await r.route("make a tileable wall texture", tools, ["images"], true)).tools, [], "a group turned off stays off");
});

test("a song request goes to make_music: no web search or pictures, Hebrew and English; without make_music it offers ComfyUI", async () => {
  const { asksForMusic } = await import("./chat-tool-groups.js");
  for (const t of ["תיצור לי שיר על אביר", "ממש שיר אמפי3", "תכתוב מנגינה", "make me a song", "a 30 second mp3", "a lo-fi beat", "write a track about rain", "תעשה לי מוזיקה לרקע"]) assert.ok(asksForMusic(t), t);
  for (const t of ["תצייר לי שיר ככריכה", "an album cover for my song", "מה שירות הלקוחות שלכם", "draw a cat"]) assert.ok(!asksForMusic(t), t);
  const tools = ["web_search", "generate_image", "make_music", "speak_text"];
  const r = new ToolRouter({ ask: () => async () => '{"groups":["web","images"]}' });
  const ok = await r.route("תיצור לי שיר על האביר החלול וקח השראה מהשיר SELFLESS", tools, [], true);
  assert.equal(ok.music, true);
  assert.deepEqual(ok.tools, ["make_music", "speak_text"], "the model's web and images picks are dropped for a song");
  assert.match(musicNote(ok.music, ok.tools)!, /call make_music[\s\S]*not search the web[\s\S]*not call generate_image/);
  const none = await r.route("ממש שיר אמפי3", ["web_search", "generate_image", "speak_text"], [], true);
  assert.deepEqual(none.missing, [{ group: "audio", needs: "comfyui" }]);
  assert.match(musicNote(none.music, none.tools)!, /not available[\s\S]*offer_install[\s\S]*do not draw/);
  assert.equal(musicNote(undefined, tools), undefined);
});

test("a pure create request holds web_search back; asking to look something up keeps it", async () => {
  const r = new ToolRouter();
  const create = await r.route("תיצור לי תמונה של חתול", available, [], true);
  assert.equal(create.noSearch, true);
  assert.equal(create.tools.includes("web_search"), false);
  const song = await r.route("תכתוב לי שיר על האביב", available, [], true);
  assert.equal(song.noSearch, true);
  const look = await r.route("חפש באינטרנט תמונות של חתולים ותצייר אחת", available, [], true);
  assert.equal(look.noSearch, undefined);
  assert.equal(look.tools.includes("web_search"), true);
});

test("asking to open an address in the browser routes to the browser and holds web search back", async () => {
  const { asksToBrowse } = await import("./chat-tool-groups.js");
  assert.ok(asksToBrowse("פתח בדפדפן של KesherAI את https://ably.com/docs/platform/errors/codes , מצא את שגיאה 40161"));
  assert.ok(asksToBrowse("open example.com/pricing and tell me the cheapest plan"));
  assert.equal(asksToBrowse("מה השגיאה 40161 של Ably?"), false, "no address: search stays");
  assert.equal(asksToBrowse("summarise https://example.com/a for me"), false, "an address without an open verb is left to the router");
});

test("recurring asks: English and Hebrew phrases route to timers and schedule_task, a one-time reminder does not", async () => {
  const repeats = ["Every morning at 9 remind me to drink a glass of water.", "each night check the build", "remind me daily", "כל בוקר ב-9 תזכיר לי לשתות מים", "בכל יום תבדוק את המייל", "מדי שבוע תסכם לי", "weekdays at 8:30 send me the news", "every 6 hours check the server"];
  const once = ["Remind me in 20 minutes to call mom", "תזכיר לי עוד שעה להתקשר", "what is the daily bread in Hebrew"];
  const router = new ToolRouter();
  const tools = ["schedule_task", "set_timer", "read_file"];
  for (const t of repeats) {
    assert.equal(asksRecurring(t), true, t);
    const r = await router.route(t, tools, [], false);
    assert.ok(r.tools.includes("schedule_task"), `offers schedule_task: ${t}`);
    assert.equal(r.recurring, true, t);
    assert.match(scheduleNote(r.recurring, r.tools)!, /call schedule_task/);
  }
  assert.equal(asksRecurring(once[0]!), false);
  assert.equal(asksRecurring(once[1]!), false);
  // The user switched timers off for the chat: not offered, no note.
  const off = await router.route(repeats[0]!, tools, ["timers"], false);
  assert.ok(!off.tools.includes("schedule_task"));
  assert.equal(scheduleNote(off.recurring, off.tools), undefined);
});

test("the travel group loads for a Hebrew flight request (the exact message from the PC)", async () => {
  const r = await new ToolRouter().route("מצא לי את הטיסה הכי זולה מתל אביב לרומא במרץ 2027, תראה לוח מחירים", ["flight_prices", "travel_search", "web_search"], [], false);
  assert.ok(r.groups.includes("travel"));
  assert.deepEqual(r.tools.filter((t) => t !== "web_search"), ["flight_prices", "travel_search"]);
  for (const t of ["לוח מחירים לרומא", "הוסטל בברלין", "טיול לאיטליה", "טיסות לאתונה"]) assert.ok(groupsByWords(t).includes("travel"), t);
});

test("a browser request leads with browser_open and browser_navigate, the rest alphabetical (a capped list keeps the first)", async () => {
  const names = ["browser_back", "browser_click", "browser_navigate", "browser_open", "browser_read", "browser_screenshot", "browser_zoom", "read_file"];
  const r = await new ToolRouter().route("Open http://127.0.0.1:1/article and tell me who wrote it", names, [], false);
  assert.deepEqual(r.tools.slice(0, 4), ["browser_open", "browser_navigate", "browser_read", "browser_click"]);
  assert.deepEqual(r.tools.slice(4), ["browser_back", "browser_screenshot", "browser_zoom"]);
});
