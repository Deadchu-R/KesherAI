import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { AgentLabels, MAX_LABELS } from "./agent-labels.js";
import { agentFileText, builtinHelpers, HELPER_STEPS, parseAgentFile, projectAgents } from "./agents.js";

const agentText = (fields: string, body = "  בדיקה  "): string => `---\n${fields}\n---\n${body}\n`;

test("agent labels and agent files match the Rust fixture", async (t) => {
  const cases: unknown[] = [];
  const add = (op: string, input: unknown, output: unknown) => cases.push({ op, input, output: output ?? null });
  add("MAX_LABELS", null, MAX_LABELS);
  add("HELPER_STEPS", null, HELPER_STEPS);
  for (const args of [[], [{}], [{ build: 12, operate: 0, lookup: null }], [{ research: "עברית" }], [false], [null]]) {
    add("builtinHelpers", args, typeError(() => builtinHelpers(args[0] as Parameters<typeof builtinHelpers>[0])));
  }
  for (const [text, fallback] of [
    ["", ""],
    ["no frontmatter", "x"],
    [agentText("name: חסר"), "x"],
    [agentText("description: תיאור", "  "), "x"],
    [agentText("description: תיאור"), "  שם  "],
    [agentText("description: תיאור\r\r"), "שם"],
    [agentText("NAME: 'בודק'\nDescription: \"תיאור\"\ntools: [Read, Grep, Glob, Bash, Read, MultiEdit, Write, LS, WebSearch, WebFetch]\nmodel: sonnet\nbackground: TRUE\nsteps: 0x10\nmaxMinutes: 99.5").replaceAll("\n", "\r\n"), "x"],
    [agentText("description: d\nmodel: provider/model\ntools: edit_file, write_file\nmaxTurns: 0.1\nsteps: 12\nmaxMinutes: Infinity"), "fallback"],
    [agentText("description: d\nmodel: HAIKU\ntools: []\nmaxTurns: invalid\nsteps: 12"), "x"],
    [agentText("description: d\nmodel: opus\nmaxTurns: 12.5\nmaxMinutes: 1.5"), "x"],
    [agentText("description: inherited mappings\nmodel: __proto__\ntools: constructor, Constructor, __proto__"), "x"],
    [agentText(`name: ${"א".repeat(61)}\ndescription: ${"ב".repeat(501)}`), "x"],
    [42, "x"],
  ] as const) {
    add("parseAgentFile", [text, fallback], typeError(() => parseAgentFile(text as string, fallback)));
  }
  const noName = agentText("description: תיאור");
  add("parseAgentFile", [noName, 42], typeError(() => parseAgentFile(noName, 42 as unknown as string)));
  for (const agent of [
    { name: "", description: "", instructions: "" },
    { name: " שם\r\nחדש ", description: " תיאור\n\nשני ", instructions: "  הוראות\n נוספות  ", tier: "strong", maxTurns: 12, maxMinutes: 5, background: true, tools: ["read_file", "Read", "search", "list_files", "web_search", "web_fetch", "edit_file", "write_file", "אחר"] },
    { name: "a", description: "b", instructions: "c", model: "", tier: "small", maxTurns: 0, maxMinutes: -1, tools: [] },
    { name: "a", description: "b", instructions: "c", background: "כן", maxTurns: "הרבה", tools: [42, null, "Read"] },
    { name: "a", description: "b", instructions: "c", tools: ["constructor", "function Object() { [native code] }", "constructor", "__proto__"] },
    { name: "a", description: "b", instructions: "c", tools: "Read" },
    { name: 42, description: "d", instructions: "i" },
  ]) {
    add("agentFileText", agent, typeError(() => agentFileText(agent as Parameters<typeof agentFileText>[0])));
  }

  const scratch = ".kesher-tmp";
  await mkdir(scratch, { recursive: true });
  const dir = await mkdtemp(join(scratch, "agent-labels-"));
  try {
    const labelFile = join(dir, "labels.json");
    for (const scenario of [
      { stored: "", edits: [] },
      { stored: '{"stale":{"name":"ישן","at":1,"name":"חדש","at":2},"wrong":{"note":"למחוק","note":false}}', edits: [["another", { note: "עדכון" }]] },
      { stored: "[1,2]", edits: [["bad/id", { name: "א" }], ["", {}], ["é", {}], ["a".repeat(65), {}]] },
      { stored: "{broken", edits: [["h-1", { name: "  שם\r\n  חדש\u202e ", note: " בדיקה\r\n\r\n\r\nשנייה\u0007 " }], ["2", { name: "שתיים" }], ["1", { note: "אחת" }], ["drop", { name: "זמני" }], ["drop", false]] },
      { stored: JSON.stringify({ stale: { name: " ישן ", at: 5.9 }, wrong: { note: "הערה", at: "9" }, "bad/id": { name: "skip" }, scalar: false, empty: {}, array: [] }), edits: [["stale", {}], ["a".repeat(64), { name: "א".repeat(81), note: "ב".repeat(501) }], ["false", null], ["line\n", { name: "skip" }]] },
    ]) {
      await writeFile(labelFile, scenario.stored);
      const labels = new AgentLabels(labelFile, () => 42.9);
      const changes: string[] = [];
      labels.on("change", (id: string) => changes.push(id));
      await labels.load();
      const loaded = ["stale", "wrong", "bad/id", "empty"].map((id) => labels.get(id) ?? null);
      const edits = scenario.edits.map(([id, value]) => {
        const set = labels.set(id as string, value);
        return [set ?? null, labels.get(id as string) ?? null];
      });
      await labels.flush();
      add("AgentLabels", scenario, { loaded, edits, changes, saved: await readFile(labelFile, "utf8") });
    }
    const labels = new AgentLabels(undefined, () => 1);
    for (let i = 0; i < MAX_LABELS; i++) labels.set(`h-${i}`, { name: "שם" });
    labels.set("h-0", { note: "חדש" });
    labels.set(`h-${MAX_LABELS}`, { name: "אחרון" });
    await labels.flush();
    add("AgentLabels capacity", null, ["h-0", "h-1", "h-2", `h-${MAX_LABELS}`].map((id) => labels.get(id) ?? null));

    for (const workspace of [undefined, "", 42]) {
      add("projectAgents", workspace ?? null, typeError(() => projectAgents(workspace as string | undefined)));
    }
    let now = 100;
    t.mock.method(Date, "now", () => now);
    const files = {
      ".kesher/agents/z.md": agentText("name: Docs\ndescription: תיעוד\nmodel: local/test"),
      ".kesher/agents/a.md": agentText("description: ראשון"),
      ".kesher/agents/broken.md": "invalid",
      ".kesher/agents/ignore.MD": agentText("description: ignored"),
      ".claude/agents/a.md": agentText("name: docs\ndescription: duplicate"),
      ".claude/agents/b.md": { padding: 65_536 },
      ".claude/agents/ג.md": agentText("description: בדיקות\ntools: Read, Write"),
    };
    add("projectAgents", { files: {}, update: null }, [projectAgents(dir, true), projectAgents(dir), projectAgents(dir, true), projectAgents(dir)]);
    for (const parent of [".kesher", ".claude"]) await mkdir(join(dir, parent, "agents"), { recursive: true });
    for (const [file, body] of Object.entries(files)) {
      await writeFile(join(dir, file), typeof body === "string" ? body : " ".repeat(body.padding + 1));
    }
    const first = projectAgents(dir, true);
    const update = agentText("description: עדכון");
    await writeFile(join(dir, ".kesher/agents/a.md"), update);
    now += 29_999;
    const cached = projectAgents(dir);
    now += 1;
    const expired = projectAgents(dir);
    await writeFile(join(dir, ".kesher/agents/a.md"), files[".kesher/agents/a.md"]);
    add("projectAgents", { files, update }, [first, cached, expired, projectAgents(dir, true)]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("agent_labels", cases);
  const golden = readGolden("agent_labels");
  assert.equal(golden.length, cases.length);
  for (const [i, value] of cases.entries()) assert.equal(JSON.stringify(value), JSON.stringify(golden[i]), `case ${i + 1}`);
});

function typeError<T>(operation: () => T): T | "TypeError" {
  try {
    return operation();
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return "TypeError";
  }
}
