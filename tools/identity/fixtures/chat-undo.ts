/**
 * CP1.4 (docs/RUST_TASKS.md): a recording of a chat's run diff, undo, restore, branch and compact as the TypeScript
 * does them today. The real server on a new data folder, a scripted model and made-up files only (chat-scripted.ts).
 *
 * Writes `chat-undo.jsonl`; `packages/core/src/chat-undo.scenarios.test.ts` holds it to the TypeScript. One line per
 * part: `runs` (a run's diff, and undoing it by change, file or whole), `undo` (the last change), `restore` (a
 * checkpoint), `branch` and `compact`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/chat-undo.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - The model turn: the messages and the tools in, text and tool calls out. `heard` in each part is what the turns
 *   that took an answer were given last.
 * - The summary for compaction: a model turn without tools, given the earlier talk (`summaries` in `compact`).
 * - Checkpoints of a code chat's folder: `snapshot`, `has`, `restore`, `forget` (`hostCalls`; a fake here, the real
 *   one runs git). Game checkpoints (`g:` ids): `get` and `restore` of their own store.
 * - Files of the chat's folder: read, written and removed (`files` after each step), and the store of a run's files as
 *   they were before it, in the data folder.
 * - Random ids and the clock.
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { record, steps, until, watcher, type Obj, type World } from "./chat-scripted.js";

const url = (id: string, more = "") => `/api/conversations/${id}${more}`;
const FILE = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\ntwelve\n";

/** A code chat that edits files without asking, with its folder's files listed after each look. */
async function coding(w: World, name: string, body: Obj = {}) {
  const folder = await w.folder(name);
  const id = await w.chat({ kind: "code", mode: "auto-edit", workspace: folder, ...body });
  const see = watcher(w, id);
  const { list, ask } = steps(w);
  const views: Obj[] = [];
  const files = async () =>
    Object.fromEntries(await Promise.all((await readdir(folder)).sort().map(async (f) => [f, await readFile(join(folder, f), "utf8")] as const)));
  const look = async (why: string) => void views.push({ why, ...(await see()), files: await files() });
  const turn = async (text: string, ...replies: Parameters<World["script"]["push"]>) => {
    w.script.push(...replies);
    await w.call("POST", url(id, "/messages"), { text });
    await w.idle(id);
  };
  const events = async () => (await w.get(id)).events as Obj[];
  return { id, folder, list, ask, views, look, turn, events };
}

const write = (path: string, content: string): [string, Obj] => ["write_file", { path, content }];
const change = () => FILE.replace("two", "TWO").replace("eleven", "ELEVEN");

async function runs(w: World): Promise<Obj> {
  const c = await coding(w, "example-runs");
  await writeFile(join(c.folder, "list.txt"), FILE);
  await c.turn("change the list and add a note", { tools: [write("list.txt", change()), write("note.txt", "a note\n")] }, { text: "Changed." });
  await c.look("after the run");
  const run = (await c.events()).map((e) => e.run).find((r): r is string => typeof r === "string")!;
  await c.ask("the run's diff", "GET", url(c.id, `/runs/${run}/diff`));
  await c.ask("an unknown run's diff", "GET", url(c.id, "/runs/00000000/diff"));
  await c.ask("no such chat", "GET", url("no-such-chat", `/runs/${run}/diff`));
  await c.ask("undo one change", "POST", url(c.id, `/runs/${run}/undo`), { path: "list.txt", hunk: 0 });
  await c.look("one change undone");
  await c.ask("a change that is not there", "POST", url(c.id, `/runs/${run}/undo`), { path: "list.txt", hunk: 7 });
  await c.ask("undo one file", "POST", url(c.id, `/runs/${run}/undo`), { path: "note.txt" });
  await c.look("one file undone");
  await writeFile(join(c.folder, "list.txt"), "changed by hand\n");
  await c.ask("undo all after a change by hand", "POST", url(c.id, `/runs/${run}/undo`), {});
  await c.look("nothing was touched");
  await c.ask("undo all anyway", "POST", url(c.id, `/runs/${run}/undo`), { force: true });
  await c.look("all undone");
  await c.ask("undo all again", "POST", url(c.id, `/runs/${run}/undo`), {});
  await c.ask("an unknown run", "POST", url(c.id, "/runs/00000000/undo"), {});
  await c.ask("no such chat", "POST", url("no-such-chat", `/runs/${run}/undo`), {});
  return { steps: c.list, views: c.views };
}

async function undo(w: World): Promise<Obj> {
  const c = await coding(w, "example-undo");
  await c.ask("nothing to undo", "POST", url(c.id, "/undo"), {});
  await writeFile(join(c.folder, "old.txt"), "before\n");
  await c.turn("write two files", { tools: [write("old.txt", "after\n"), write("new.txt", "new\n")] }, { text: "Done." });
  await c.look("written");
  await c.ask("undo", "POST", url(c.id, "/undo"), {});
  await c.look("the new file is gone");
  await c.ask("undo again", "POST", url(c.id, "/undo"), {});
  await c.look("the old file is back");
  await c.ask("no more", "POST", url(c.id, "/undo"), {});
  w.script.push({ hold: true });
  const before = w.script.heard.length;
  await w.call("POST", url(c.id, "/messages"), { text: "wait" });
  await until(() => w.script.heard.length > before, "the model's turn");
  await c.ask("while answering", "POST", url(c.id, "/undo"), {});
  w.script.release();
  await w.idle(c.id);
  await c.ask("no such chat", "POST", url("no-such-chat", "/undo"), {});
  return { steps: c.list, views: c.views, heard: w.script.heard };
}

async function restore(w: World): Promise<Obj> {
  const c = await coding(w, "example-restore");
  await c.turn("first", { text: "One." });
  await c.turn("second", { text: "Two." });
  const cp = (await c.events()).find((e) => e.type === "checkpoint")!.id as string;
  const restoreUrl = (of: string, id = c.id) => url(id, `/checkpoints/${of}/restore`);
  await c.ask("a bad id", "POST", restoreUrl("not-a-checkpoint"), {});
  await c.ask("an unknown checkpoint", "POST", restoreUrl("f".repeat(40)), {});
  await c.ask("an unknown game checkpoint", "POST", restoreUrl("g:00000000-0000-0000-0000-000000000000"), {});
  await c.ask("the first message's checkpoint", "POST", restoreUrl(cp), {});
  await c.look("restored");
  w.script.push({ hold: true });
  const before = w.script.heard.length;
  await w.call("POST", url(c.id, "/messages"), { text: "third" });
  await until(() => w.script.heard.length > before, "the model's turn");
  await c.ask("while answering", "POST", restoreUrl(cp), {});
  w.script.release();
  await w.idle(c.id);
  const plain = await w.chat();
  await c.ask("a chat with no project folder", "POST", restoreUrl(cp, plain), {});
  await c.ask("no such chat", "POST", restoreUrl(cp, "no-such-chat"), {});
  return { steps: c.list, views: c.views, hostCalls: w.hostCalls };
}

async function branch(w: World): Promise<Obj> {
  const c = await coding(w, "example-branch");
  await c.turn("first question", { tools: [write("a.txt", "a\n")] }, { text: "First answer." });
  await c.turn("second question", { text: "Second answer." });
  await c.look("the chat");
  const events = await c.events();
  const seqOf = (type: string, text: string) => events.find((e) => e.type === type && e.text === text)!.seq as number;
  await c.ask("no message named", "POST", url(c.id, "/branch"), {});
  await c.ask("a message that is not there", "POST", url(c.id, "/branch"), { seq: 9999 });
  await c.ask("an empty edit", "POST", url(c.id, "/branch"), { seq: seqOf("user", "second question"), text: " " });
  await c.ask("an edit of an answer", "POST", url(c.id, "/branch"), { seq: seqOf("assistant", "First answer."), text: "x" });
  await c.ask("no such chat", "POST", url("no-such-chat", "/branch"), { seq: 1 });
  const at = await c.ask("branch after the first answer", "POST", url(c.id, "/branch"), { seq: seqOf("assistant", "First answer.") });
  await c.ask("the branch", "GET", url(at.id));
  w.script.push({ text: "Answer to the edit." });
  const edited = await c.ask("edit the second question", "POST", url(c.id, "/branch"), { seq: seqOf("user", "second question"), text: "second question, edited" });
  await w.idle(edited.id);
  await c.ask("the edited branch", "GET", url(edited.id));
  w.script.push({ text: "On in the branch." });
  await w.call("POST", url(at.id, "/messages"), { text: "go on" });
  await w.idle(at.id);
  await c.ask("the branch after one more", "GET", url(at.id));
  await c.ask("a branch of a branch", "POST", url(edited.id, "/branch"), { seq: 2 });
  await c.look("the first chat is as it was");
  return { steps: c.list, views: c.views, heard: w.script.heard };
}

async function compact(w: World): Promise<Obj> {
  const summaries: string[] = [];
  const answers = ["", "The user asked two example questions.", "Three example questions by now."];
  w.script.side = (system, last, hasTools) => {
    if (hasTools) return undefined;
    // The summary's own turn; other turns without tools are answered in passing.
    if (/summar/i.test(system)) {
      summaries.push(last);
      return { text: answers.shift() ?? "An example summary." };
    }
    return { text: "ok" };
  };
  const c = await coding(w, "example-compact");
  await c.ask("an empty chat", "POST", url(c.id, "/compact"), {});
  await c.turn("first question", { text: "First answer." });
  await c.ask("one message only", "POST", url(c.id, "/compact"), {});
  await c.turn("second question", { text: "Second answer." });
  await c.ask("the model gives nothing", "POST", url(c.id, "/compact"), {});
  await c.ask("compact", "POST", url(c.id, "/compact"), {});
  await c.ask("nothing new to sum up", "POST", url(c.id, "/compact"), {});
  await c.look("compacted");
  await c.turn("third question", { text: "Third answer." });
  await c.ask("compact again", "POST", url(c.id, "/compact"), {});
  await c.look("compacted again");
  w.script.push({ hold: true });
  const before = w.script.heard.length;
  await w.call("POST", url(c.id, "/messages"), { text: "fourth question" });
  await until(() => w.script.heard.length > before, "the model's turn");
  await c.ask("while answering", "POST", url(c.id, "/compact"), {});
  w.script.release();
  await w.idle(c.id);
  await c.ask("no such chat", "POST", url("no-such-chat", "/compact"), {});
  return { steps: c.list, views: c.views, summaries, heard: w.script.heard };
}

await record("chat-undo", [["runs", runs], ["undo", undo], ["restore", restore], ["branch", branch], ["compact", compact]]);
