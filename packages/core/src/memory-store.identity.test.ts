import assert from "node:assert/strict";
import { test } from "node:test";
import { filingPrompt, MemoryStore, parseFiling, refusal, worthFiling } from "./memory-store.js";
import { aboutUserNote } from "./user-profile.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

interface Case {
  fn: string;
  in: unknown;
  out: unknown;
}

function addPureCases(cases: Case[]): void {
  for (const text of ["", "I prefer quiet games", "A PASSCODE example", "יש כאן סיסמה", "0 0000 0000 0000", "00-00", "٠٠٠٠٠٠٠٠٠٠٠٠", "paſſword example"]) {
    cases.push({ fn: "refusal", in: { text }, out: refusal(text) ?? null });
  }
  for (const text of ["", "remember", "  I prefer quiet games  ", "FORGET my old project", "preremember this game", "Please implement this task", "אני מפתחת משחקים", "יש לי חתול דמיוני", "מה מזג האוויר?", "אrememberב עכשיו", "I ſpeak fictional words"]) {
    cases.push({ fn: "worthFiling", in: { text }, out: worthFiling(text) });
  }
  for (const text of [
    "", "{bad}", "{} then {}", '{"add":false,"forget":{}}',
    '```json\n{"add":[{"topic":" תחביבים ","fact":" משחקי מילים ","project":true}],"forget":[" קודם "]}\n```',
    '{"add":[{"topic":42,"fact":[null,"משחק",false],"project":"true"},{"topic":false,"fact":{},"project":true},{"topic":" ","fact":"x"}],"forget":[null,42,false,{},[]," ","א","ב"]}',
    '{"add":[null,{"topic":"a","fact":"b"}],"forget":["discarded"]}',
    '{"add":[{"topic":"a","fact":"a"},{"topic":"a","fact":"b"},{"topic":"a","fact":"c"},{"topic":"a","fact":"d"},{"topic":"a","fact":"e"},{"topic":"a","fact":"f"}]}',
    '{"forget":["old"],"forget":[1e3,-0,1e400,1e-8]}',
    '{"add":[{"topic":{"toString":null},"fact":"a"}],"forget":["discarded"]}',
    '{"add":[{"topic":"a","fact":"b"}],"forget":["a","b","c","d","e",[{"toString":false}]]}',
  ]) {
    cases.push({ fn: "parseFiling", in: { text }, out: parseFiling(text) });
  }
  for (const [outline, user, answer, inProject] of [
    ["", "", "", false], ["תחביבים", "אני אוהבת משחקים", "רשמתי.", true],
  ] as const) {
    cases.push({ fn: "filingPrompt", in: { outline, user, answer, inProject }, out: filingPrompt(outline, user, answer, inProject) });
  }
  type Profile = Parameters<typeof aboutUserNote>[0];
  for (const profile of [undefined, {}, { name: " \t " }, { name: " דמות-דמה ", address: "f" }, { address: "p" }, { address: "m" }, { name: "Test-Label", address: false } as unknown as Profile, false as unknown as Profile]) {
    cases.push({ fn: "aboutUserNote", in: { profile }, out: aboutUserNote(profile) });
  }
}

const FILE = "unused-memory.json";
const NOW = Date.UTC(2001, 0, 31, 12);
const NEXT_MONTH = NOW + 86_400_000;

interface Backing {
  text: string | undefined;
  hold?: Promise<void>;
}

function open(backing: Backing): MemoryStore {
  const store = new MemoryStore(FILE);
  // Supply a file double so fixture generation has no other writes.
  (store as unknown as { owned: unknown }).owned = {
    async read() {
      const before = backing.text;
      await backing.hold;
      return before;
    },
    async update<T>(change: (before: string | undefined) => { text: string; result: T }) {
      const written = change(backing.text);
      backing.text = written.text;
      return written.result;
    },
  };
  return store;
}

async function addStoreCases(cases: Case[]): Promise<void> {
  const backing: Backing = { text: undefined };
  let store = open(backing);
  const aliases = new Map<string, string>();
  const ids = new Map<string, string>();
  const stable = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (key, item: unknown) => {
    if ((key !== "id" && key !== "topicId") || typeof item !== "string" || item.length !== 36) return item;
    if (!ids.has(item)) ids.set(item, `new-${ids.size + 1}`);
    return ids.get(item);
  }));
  const step = async (fn: string, input: unknown, run: () => Promise<unknown>) => {
    let out: unknown;
    try {
      out = stable(await run());
    } catch (error) {
      out = { error: (error as Error).message };
    }
    cases.push({ fn, in: input, out });
  };
  const id = (label: string) => aliases.get(label) ?? label;
  const start = (text?: string) => {
    backing.text = text;
    store = open(backing);
    ids.clear();
    aliases.clear();
    cases.push({ fn: "open", in: { text }, out: null });
  };
  const add = async (label: string, topic: string, text: string, source: "you" | "auto", project?: string) => {
    await step("add", { topic, text, source, project }, async () => {
      const result = await store.add({ topic, text, source, project });
      aliases.set(label, result.id);
      return result;
    });
  };
  const settings = (patch: Parameters<MemoryStore["settings"]>[0]) => step("settings", patch, () => store.settings(patch));
  const recap = (now = NOW) => step("recap", { now }, () => store.recap(new Date(now)));
  const editFact = (topicId: string, index: number, text: string) => step("editFact", { topicId, index, text }, () => store.editFact(id(topicId), index, text));
  const editTopic = (topicId: string, title?: string) => step("editTopic", { topicId, title }, () => store.editTopic(id(topicId), title));
  const merge = (from: string, into: string) => step("mergeTopic", { from, into }, () => store.mergeTopic(id(from), id(into)));
  const moveTo = (topicId: string, index: number, toId: string) => step("moveFact", { topicId, index, toId }, () => store.moveFact(id(topicId), index, { toId: id(toId) }));
  const forget = (about: string, project?: string) => step("forget", { about, project }, () => store.forget(about, project));
  const prompt = (project?: string | null) => step("promptFor", { project }, () => store.promptFor(project));
  const outline = (project?: string | null) => step("outline", { project }, () => store.outline(project));

  start('{"topics":true,"paused":"yes","auto":false,"isolated":5,"recap":1,"recapSeen":false}');
  await step("data", {}, () => store.data());
  start("invalid JSON");
  await step("data", {}, () => store.data());

  start();
  await step("cacheAfterRead", {}, async () => {
    let release!: () => void;
    backing.hold = new Promise<void>((resolve) => { release = resolve; });
    const first = store.data();
    try {
      await store.add({ topic: "Work", text: "Makes games", source: "you" });
    } finally {
      release();
      backing.hold = undefined;
    }
    await first;
    return store.data();
  });

  start();
  await step("data", {}, () => store.data());
  await add("new-1", "Work", "Makes puzzle games", "you");
  await add("new-2", "Job", "Looking for a workshop role", "auto");
  await recap();
  await settings({ recap: true });
  await recap();
  await settings({ paused: true });
  await recap();
  await prompt();
  await settings({ paused: false });
  await step("dismissRecap", { now: NOW }, () => store.dismissRecap(new Date(NOW)));
  await recap();
  await recap(NEXT_MONTH);
  await step("moveFact", { topicId: "new-2", index: 0, title: "Career" }, async () => {
    const data = await store.moveFact(id("new-2"), 0, { title: "Career" });
    aliases.set("new-3", data.topics.find((topic) => topic.title === "Career")!.id);
    return data;
  });
  await merge("new-3", "new-1");
  await step("reopen", {}, () => { store = open(backing); return store.data(); });
  await moveTo("new-1", 0, "new-1");
  await merge("new-1", "new-1");
  await merge("missing", "new-1");
  await editFact("new-1", 99, "missing");
  await editFact("new-1", 0, "example passcode");
  await editFact("new-1", 0, "  משחקי\u00a0  מילים  ");
  await editFact("new-1", 1, "");
  await editTopic("new-1", "  יצירה  ");
  await editTopic("new-1", "   ");
  await editTopic("new-1");

  start();
  await add("unused", "", " ", "you");
  await add("unused", "", "סיסמה דמיונית", "you");
  await add("new-1", "", "  SHE enjoys   puzzles  ", "you");
  await add("new-1", " about YOU ", "She enjoys puzzles", "auto");
  await add("new-2", "תחביבים", "משחקי מילים", "auto", "sample-project");
  await merge("new-1", "new-2");
  await moveTo("new-2", 0, "new-1");
  await moveTo("new-2", 0, "missing");
  await step("moveFact", { topicId: "new-2", index: 0, title: " " }, () => store.moveFact(id("new-2"), 0, { title: " " }));
  await outline(null);
  await outline("sample-project");
  await prompt("sample-project");
  await settings({ isolate: { project: "sample-project", on: true }, auto: false });
  await settings({ isolate: { project: "sample-project", on: true } });
  await prompt("sample-project");
  await outline("sample-project");
  await settings({ isolate: { project: "sample-project", on: false } });
  await forget("  ");
  await forget("משחקי", "");
  await forget("תחביבים", "sample-project");
  await forget("ABOUT YOU");
  await add("new-3", "Samples", "A fact to clear", "you");
  await step("reset", {}, () => store.reset());
}

test("memory store identity fixture matches TypeScript", async (t) => {
  const previousZone = process.env.TZ;
  process.env.TZ = "UTC";
  t.after(() => {
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  });
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const cases: Case[] = [];
  addPureCases(cases);
  await addStoreCases(cases);
  assert.ok(cases.every((item) => JSON.stringify(item).length <= 2000));
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("memory_store", cases);
  assert.equal(JSON.stringify(readGolden("memory_store")), JSON.stringify(cases));
});
