import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import type { Conversation, Project } from "@kesher/shared";
import { FIXTURES, readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { ChatSaveError, type ChatOwnerClient } from "./kesherd-chats.js";
import { Library, SYNC_SUBFOLDER } from "./library.js";

const chat = (id: string, updatedAt = "2026-01-01", title = "שלום") => ({ id, title, updatedAt, messages: [], events: [] });
const localChat = "local/conversations/";
const syncChat = "sync/KesherAI/conversations/";
const side = "local/unsaved/";

type Step = ["save", string, string] | ["delete", string] | ["import"] | ["saveProject", string] | ["deleteProject", string];
type Scenario = {
  name: string;
  folder?: "empty" | "off";
  owner?: "local" | "confirmed" | "reject";
  elsewhere?: string;
  files?: Record<string, unknown>;
  steps: Step[];
};

const scenarios: Scenario[] = [
  { name: "save and delete copies", steps: [["save", "chat", "שלום"], ["saveProject", "project"], ["import"], ["delete", "chat"], ["deleteProject", "project"], ["import"]] },
  { name: "older large save finishes before newer save", steps: [["save", "chat", "x".repeat(70_000)], ["save", "chat", "חדש"], ["import"]] },
  { name: "delete follows pending large save", steps: [["save", "chat", "x".repeat(70_000)], ["delete", "chat"], ["import"]] },
  { name: "no folder", folder: "off", steps: [["save", "chat", "local"], ["import"]] },
  { name: "empty folder setting", folder: "empty", steps: [["import"]] },
  { name: "empty sync directory", steps: [["import"]] },
  {
    name: "import freshness, types, and conflict names",
    files: {
      [`${localChat}equal.json`]: chat("equal", "2026-01-01", "local"),
      [`${syncChat}equal.json`]: chat("equal"),
      [`${localChat}newer.json`]: chat("newer", "2026-01-02"),
      [`${syncChat}newer.json`]: chat("newer"),
      [`${localChat}older.json`]: chat("older", "2025-12-31"),
      [`${syncChat}older.json`]: chat("older"),
      [`${syncChat}conflict copy.json`]: chat("older"),
      [`${syncChat}numeric.json`]: { id: 7, updatedAt: true },
      [`${syncChat}wrong.json`]: { id: {}, updatedAt: [] },
      [`${syncChat}empty.json`]: { id: "" },
      [`${syncChat}null.json`]: null,
      [`${syncChat}ignored.txt`]: chat("ignored"),
      "sync/KesherAI/projects/project.json": { id: "project", name: "פרויקט", updatedAt: "2026-01-01" },
    },
    steps: [["import"], ["import"]],
  },
  {
    name: "replay unsaved and delete markers before import",
    files: {
      [`${side}gone.deleted`]: "",
      [`${localChat}gone.json`]: chat("gone"),
      [`${syncChat}gone.json`]: chat("gone"),
      [`${side}kept.json`]: chat("kept"),
      [`${side}wrong.json`]: chat("other"),
      [`${side}remote.json`]: chat("remote"),
      [`${syncChat}remote.json`]: chat("remote", "2026-01-02"),
    },
    steps: [["import"], ["import"]],
  },
  ...(["local", "confirmed", "reject"] as const).map((owner): Scenario => ({
    name: `import with ${owner} owner`, owner, elsewhere: "held",
    files: {
      [`${syncChat}held copy.json`]: chat("held"),
      [`${syncChat}chat copy.json`]: chat("chat"),
      [`${syncChat}chat.json`]: chat("chat"),
    },
    steps: [["import"]],
  })),
];

async function snapshot(root: string, dirs: string[], savedTimes: Set<string>) {
  const files: Record<string, unknown> = {};
  for (const dir of dirs.sort()) {
    for (const name of (await readdir(join(root, dir)).catch(() => [])).sort()) {
      const bytes = await readFile(join(root, dir, name));
      const text = (bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes).toString("utf8");
      const body = text === "" ? "" : JSON.parse(text);
      if (typeof body?.updatedAt === "string" && savedTimes.has(body.updatedAt)) body.updatedAt = "saved";
      files[`${dir}/${name}`] = body;
    }
  }
  return files;
}

async function run(root: string, scenario: Scenario) {
  const calls: string[] = [];
  const owner: ChatOwnerClient | undefined = scenario.owner && {
    holds: () => true,
    summaries: async () => undefined,
    patch: async () => "local",
    remove: async () => "local",
    save: async (id, body, stamp) => {
      calls.push(`${id}:${String(stamp)}:${await body()}`);
      if (scenario.owner === "reject") throw new ChatSaveError();
      return scenario.owner === "confirmed" ? {} : "local";
    },
  };
  const lib = new Library(join(root, "local"), () => scenario.folder === "off" ? undefined : scenario.folder === "empty" ? "" : join(root, "sync"), owner);
  if (scenario.elsewhere) {
    const held = chat(scenario.elsewhere) as Conversation;
    lib.holdElsewhere(held.id, { read: () => held, write: async () => {} });
  }
  const dirs = ["local/conversations", "local/projects", "local/unsaved", `sync/${SYNC_SUBFOLDER}/conversations`, `sync/${SYNC_SUBFOLDER}/projects`];
  for (const [path, body] of Object.entries(scenario.files ?? {})) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), body === "" ? "" : JSON.stringify(body));
  }
  const savedTimes = new Set<string>();
  const pending: Promise<unknown>[] = [];
  const counts: number[] = [];
  const states = [];
  for (const [op, id, title] of scenario.steps) {
    if (op === "save") pending.push(lib.saveConversation(chat(id, "", title) as Conversation).then((saved) => savedTimes.add(saved.updatedAt)));
    else if (op === "delete") pending.push(lib.deleteConversation(id));
    else if (op === "saveProject") pending.push(lib.saveProject({ id, name: "פרויקט" } as Project).then((saved) => savedTimes.add(saved.updatedAt)));
    else if (op === "deleteProject") pending.push(lib.deleteProject(id));
    else {
      await Promise.all(pending.splice(0));
      counts.push(await lib.importFromSync());
      states.push(await snapshot(root, dirs, savedTimes));
    }
  }
  return { counts, calls, states };
}

test("library sync matches the folder identity fixture", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-library-sync-"));
  try {
    const cases = [];
    for (const [index, scenario] of scenarios.entries()) {
      const output = await run(join(dir, String(index)), scenario);
      // Keep the fixture small while still exercising the sliced/gzipped saves above.
      const input = { ...scenario, steps: scenario.steps.map((step) => step[0] === "save" && step[2].length > 65536 ? [step[0], step[1], { repeat: step[2].length }] : step) };
      cases.push({ input, output });
    }
    if (process.env.KESHER_GOLDEN_WRITE === "1" && !existsSync(join(FIXTURES, "library_sync.jsonl"))) writeGolden("library_sync", cases);
    assert.deepEqual(readGolden("library_sync").map((item) => JSON.stringify(item)), cases.map((item) => JSON.stringify(item)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
