/**
 * CP1.5 (docs/RUST_TASKS.md): a recording of making, changing and deleting chats and projects, and of the library's
 * unsaved marks, as the TypeScript does them today. A new data folder and made-up chats only (chat-scripted.ts).
 *
 * Writes `chat-summaries.jsonl`; `packages/core/src/chat-summaries.scenarios.test.ts` holds it to the TypeScript. One
 * line per part: `projects`, `chats` (create and list), `patch`, `delete` and `marks` (`unsaved/<id>.json` and
 * `.deleted`, and what the next start does with them).
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/chat-summaries.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - The data folder: `library/projects/`, `library/conversations/` and `library/unsaved/`, one JSON file each.
 * - The chats' owner (`ChatOwnerClient`: `save`, `patch`, `remove`, `summaries`, `holds`; kesherd when it is on).
 *   `marks` plays it with a fake that does not confirm; `ownerCalls` is what it was asked.
 * - A folder check for a project's or a code chat's workspace, the sync folder (none here), the sessions of open
 *   chats, random ids and the clock.
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ChatSaveError, type ChatOwnerClient } from "../../../packages/core/src/kesherd-chats.js";
import { Library } from "../../../packages/core/src/library.js";
import { record, settle, steps, type Obj, type World } from "./chat-scripted.js";

const url = (id: string, more = "") => `/api/conversations/${id}${more}`;

/** Lists are ordered by the time of the last change: two changes in the same millisecond would order by random id. */
const tick = () => settle(15);

async function projects(w: World): Promise<Obj> {
  const { list, ask } = steps(w);
  const folder = await w.folder("example-project");
  const missing = join(w.dir, "no-such-folder");
  await ask("none yet", "GET", "/api/projects");
  await ask("no name", "POST", "/api/projects", { name: "  " });
  await ask("a folder that is not there", "POST", "/api/projects", { name: "Example", workspace: missing });
  const second = await ask("with a folder and instructions", "POST", "/api/projects", { name: " Zeta example ", workspace: folder, instructions: "Answer briefly." });
  await tick();
  const first = await ask("with a name only", "POST", "/api/projects", { name: "Alpha example" });
  await ask("listed by name", "GET", "/api/projects");
  await ask("a new name", "PATCH", `/api/projects/${first.id}`, { name: "Beta example" });
  await ask("a folder that is not there", "PATCH", `/api/projects/${first.id}`, { workspace: missing });
  await ask("an environment", "PATCH", `/api/projects/${second.id}`, { environment: { setup: "example setup", actions: [{ name: "Test", command: "example test" }] } });
  await ask("an empty environment", "PATCH", `/api/projects/${second.id}`, { environment: {} });
  await ask("no such project", "PATCH", "/api/projects/no-such-project", { name: "x" });
  const id = await w.chat({ projectId: second.id });
  await tick();
  await ask("its chats", "GET", `/api/conversations?projectId=${second.id}`);
  await ask("delete it", "DELETE", `/api/projects/${second.id}`);
  await ask("delete it again", "DELETE", `/api/projects/${second.id}`);
  await ask("the chat stays, in no project", "GET", url(id));
  await ask("the projects left", "GET", "/api/projects");
  return { steps: list };
}

async function chats(w: World): Promise<Obj> {
  const { list, ask } = steps(w);
  const folder = await w.folder("example-project");
  const make = async (why: string, body: Obj) => {
    const made = await ask(why, "POST", "/api/conversations", { modelId: "scripted/m", ...body });
    await tick();
    return made;
  };
  await make("no body to speak of", {});
  await make("a title, cut at 200 letters", { title: `  ${"example ".repeat(40)}` });
  await make("a chat takes no code environment or worktree", { environment: "example", worktree: true });
  await make("a code chat in a folder", { kind: "code", workspace: folder, mode: "plan" });
  await make("a temporary chat", { incognito: true });
  await make("a test chat", { test: true, auto: false, gate: false });
  await make("another model", { modelId: "scripted/n", auto: true });
  await make("an unknown kind is a chat", { kind: "example" });
  await ask("an unknown mode", "POST", "/api/conversations", { mode: "example" });
  await ask("a code chat in a folder that is not there", "POST", "/api/conversations", { kind: "code", workspace: join(w.dir, "no-such-folder") });
  await ask("all", "GET", "/api/conversations");
  await ask("test chats only", "GET", "/api/conversations?test=1");
  await ask("in no project", "GET", "/api/conversations?projectId=none");
  await ask("in an unknown project", "GET", "/api/conversations?projectId=no-such-project");
  await ask("runs only", "GET", "/api/conversations?runs=only&limit=5");
  for (const limit of ["0", "501", "x"]) await ask(`a limit of ${limit}`, "GET", `/api/conversations?runs=only&limit=${limit}`);
  await w.restart();
  await ask("after a restart", "GET", "/api/conversations");
  return { steps: list };
}

async function patch(w: World): Promise<Obj> {
  const { list, ask } = steps(w);
  const project = (await w.call("POST", "/api/projects", { name: "Example" })).reply as { id: string };
  const id = await w.chat();
  const change = async (why: string, body: Obj, of = id) => {
    await ask(why, "PATCH", url(of), body);
    await tick();
  };
  await change("a title", { title: "An example title" });
  await change("a title that is not text", { title: 5 });
  await change("an unknown mode", { mode: "example" });
  await change("a mode, a model, a project", { mode: "plan", modelId: "scripted/n", projectId: project.id });
  await change("out of the project", { projectId: null });
  await change("a teammate with no role", { team: [{ modelId: "scripted/n" }] });
  await change("a team", { team: [{ modelId: "scripted/n", role: "reviewer" }] });
  await change("a group that is not ids", { group: [1] });
  await change("tool switches that are not keys", { toolsOff: ["a b"] });
  await change("tool switches, once each", { toolsOff: ["web", "web", "mcp:example"] });
  await change("an unknown thinking level", { thinking: "max" });
  await change("thinking", { thinking: "low" });
  await change("thinking back to the model's own", { thinking: null });
  await change("an unknown debate", { debate: "yes" });
  await change("debate", { debate: "on" });
  await change("a bad computer", { runOn: "example" });
  await change("this computer", { runOn: "here" });
  for (const key of ["archived", "test", "pinned", "auto", "gate"]) await change(`${key} that is not true or false`, { [key]: "yes" });
  await change("archived, pinned, test", { archived: true, pinned: true, test: true, auto: true, gate: true });
  await change("web settings and the bar", { web: { sites: ["example.com"], depth: "deep" }, bar: { example: true } });
  await change("other members are not taken", { workspace: "/example", createdAt: "2000-01-01T00:00:00.000Z", events: [] });
  await change("no such chat", { title: "x" }, "no-such-chat");
  await w.restart();
  await change("a chat not open since the start", { title: "Changed while closed", pinned: false });
  await ask("as it is now", "GET", url(id));
  return { steps: list };
}

async function remove(w: World): Promise<Obj> {
  const { list, ask } = steps(w);
  const plain = await w.chat();
  const test = await w.chat({ test: true });
  const pinned = await w.chat({ test: true });
  await w.call("PATCH", url(pinned), { pinned: true });
  await tick();
  const see = () => ask("the chats", "GET", "/api/conversations", undefined, undefined, (all) => (all as Obj[]).map(({ id, test, pinned }) => ({ id, test, pinned })).sort((a, b) => Number(!!a.test) + Number(!!a.pinned) - Number(!!b.test) - Number(!!b.pinned)));
  await see();
  for (const olderThanHours of [-1, "x"]) await ask(`cleanup older than ${olderThanHours}`, "POST", "/api/conversations/cleanup-tests", { olderThanHours });
  await ask("cleanup of old test chats", "POST", "/api/conversations/cleanup-tests", {});
  await ask("cleanup of all test chats", "POST", "/api/conversations/cleanup-tests", { olderThanHours: 0 });
  await see();
  await ask("delete", "DELETE", url(plain));
  await ask("delete it again", "DELETE", url(plain));
  await ask("it is gone", "GET", url(plain));
  await ask("a removed test chat is gone", "GET", url(test));
  await see();
  return { steps: list, hostCalls: w.hostCalls };
}

/** The library alone, with a chats' owner that confirms, or does not, as each step says. */
async function marks(w: World): Promise<Obj> {
  const dir = await w.folder("example-library");
  const ownerCalls: Obj[] = [];
  let answers: "confirms" | "does not confirm" | "the app writes" = "the app writes";
  const owner: ChatOwnerClient = {
    holds: () => answers !== "the app writes",
    async save(id, text, stamp, unconfirmed) {
      ownerCalls.push({ call: "save", id, stamp, answers });
      if (answers === "the app writes") return "local";
      if (answers === "confirms") return { updatedAt: "2026-01-02T00:00:00.000Z" };
      await unconfirmed?.();
      void text;
      throw new ChatSaveError();
    },
    async patch(id, changes) {
      ownerCalls.push({ call: "patch", id, changes, answers });
      return "local";
    },
    async remove(id, unconfirmed) {
      ownerCalls.push({ call: "remove", id, answers });
      if (answers !== "does not confirm") return "local";
      await unconfirmed?.();
      throw new ChatSaveError();
    },
    summaries: async () => undefined,
  };
  const open = async () => {
    const library = new Library(dir, () => undefined, owner);
    await library.load();
    return library;
  };
  let library = await open();
  const made: Obj[] = [];
  const names = async (folder: string) => (await readdir(join(dir, folder)).catch(() => [] as string[])).sort();
  const look = async (why: string, error?: string) => {
    const unsaved = await names("unsaved");
    made.push({
      why,
      ...(error ? { error } : {}),
      files: await names("conversations"),
      unsaved,
      marked: ["chat-a", "chat-b", "chat-c"].filter((id) => library.hasUnsaved(id)),
      kept: await Promise.all(unsaved.filter((f) => f.endsWith(".json")).map(async (f) => [f, (JSON.parse(await readFile(join(dir, "unsaved", f), "utf8")) as { title: string }).title])),
      listed: library.listConversations().map((c) => [c.id, c.title]).sort(),
    });
  };
  const chat = (id: string, title: string) => ({ id, projectId: null, title, kind: "chat" as const, modelId: "scripted/m", mode: "ask" as const, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", messages: [], events: [] });
  const step = async (why: string, run: () => Promise<unknown>) => {
    await run().then(
      () => look(why),
      (e: Error) => look(why, e.message),
    );
  };

  await step("the app writes three chats", async () => {
    for (const id of ["chat-a", "chat-b", "chat-c"]) await library.saveConversation(chat(id, `${id}, first`));
  });
  answers = "does not confirm";
  await step("a save that is not confirmed is kept aside", () => library.saveConversation(chat("chat-a", "chat-a, changed")));
  await step("a delete that is not confirmed is marked", () => library.deleteConversation("chat-b"));
  await step("put aside while closing", () => library.keep(chat("chat-c", "chat-c, on closing")));
  answers = "confirms";
  await step("a confirmed save drops the side file", () => library.saveConversation(chat("chat-c", "chat-c, confirmed")));
  answers = "does not confirm";
  await step("kept aside without asking the owner", () => library.keepAside(chat("chat-c", "chat-c, aside")));
  await step("the next start puts them in place", async () => {
    answers = "the app writes";
    library = await open();
  });
  await step("a file newer than the side file, and an unreadable side file", async () => {
    await writeFile(join(dir, "conversations", "chat-a.json"), JSON.stringify({ ...chat("chat-a", "chat-a, written later elsewhere"), updatedAt: "2100-01-01T00:00:00.000Z" }));
    await mkdir(join(dir, "unsaved"), { recursive: true });
    await writeFile(join(dir, "unsaved", "chat-a.json"), JSON.stringify(chat("chat-a", "chat-a, from the side file")));
    await writeFile(join(dir, "unsaved", "chat-c.json"), "{}");
    library = await open();
  });
  return { steps: made, ownerCalls };
}

await record("chat-summaries", [["projects", projects], ["chats", chats], ["patch", patch], ["delete", remove], ["marks", marks]]);
