import assert from "node:assert/strict";
import test from "node:test";
import { buildChatCodeQueue, chatCodeEligible, chatCodeFiles, chatCodePrompt, checkChatDiff, geminiChatRoom, type ChatCodeTask } from "./chat-code.js";
// @ts-expect-error plain JavaScript without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const task = (o: Partial<ChatCodeTask> = {}): ChatCodeTask => ({ id: "r-1", title: "Fix the button", goal: "Make it blue.", status: "waiting", risk: "low", allowedPaths: ["apps/web/src/a.ts", "apps/web/src/b.ts"], forbiddenPaths: [], maxFiles: 2, check: "pnpm -s test", ...o });

const eligible: ChatCodeTask[] = [
  task(), task({ kind: "code", status: "queued" }), task({ kind: "research" }), task({ status: "running" }), task({ risk: "normal" }),
  task({ maxFiles: 5 }), task({ size: "L" }), task({ size: "" }), task({ allowedPaths: [] }), task({ allowedPaths: ["**"] }), task({ allowedPaths: [".github/x.yml"] }),
  task({ allowedPaths: ["apps/hub/src/x.ts"] }), task({ allowedPaths: ["src/MCP-server.ts"] }), task({ allowedPaths: ["src/hubcap.ts"] }),
  task({ goal: "Redacted lines" }), task({ title: "Send an E-mail" }), task({ acceptance: "the Hub shows it" }), task({ goal: "שדה פרטי" }), task({ outOfScope: "hubris" }),
  task({ chat: { tries: 1 } }), task({ chat: { tries: 2 } }), task({ goal: "rotate the password" }),
];

const trees = [
  ["apps/web/src/b.ts", "apps/web/src/a.ts", "apps/web/src/c.ts", "README.md"],
  Array.from({ length: 13 }, (_, i) => `src/f${i}.ts`),
];
const reads: Array<{ t: ChatCodeTask; tree: number; texts: Record<string, string | number> }> = [
  { t: task(), tree: 0, texts: { "apps/web/src/a.ts": "const a = 1;\r\n", "apps/web/src/b.ts": "שלום" } },
  { t: task({ forbiddenPaths: ["apps/web/src/b.ts"] }), tree: 0, texts: { "apps/web/src/a.ts": "a" } },
  { t: task(), tree: 0, texts: { "apps/web/src/a.ts": "a" } },
  { t: task(), tree: 0, texts: { "apps/web/src/a.ts": "a\u0000", "apps/web/src/b.ts": "b" } },
  { t: task(), tree: 0, texts: { "apps/web/src/a.ts": 16_001, "apps/web/src/b.ts": "b" } },
  { t: task({ allowedPaths: ["src/**"] }), tree: 1, texts: {} },
  { t: task({ allowedPaths: ["none/x.ts"] }), tree: 0, texts: {} },
];

const file = (path: string, added = "+const x = 2;", head = "") => `diff --git a/${path} b/${path}\n${head}--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-const x = 1;\n${added}\n`;
const A = "apps/web/src/a.ts";
const diffs: Array<[string, Partial<ChatCodeTask>?]> = [
  [""], ["  \n"], [file(A)], [`\n  \n${file(A).replace(/\n/g, "\r\n")}`], [`\`\`\`diff\n${file(A)}\`\`\``], [`Here it is:\n${file(A)}`],
  [`${file(A)}Binary files a/x and b/x differ\n`], ["diff --git a/a b c\n"], ["diff --git a/x.ts b/y.ts\n"], [file("../x.ts")], [file("src/.GIT/x")],
  [file(A, "+x", "rename from a\n")], [file(A, "+x", "new file mode 100755\n")], [file(A, "+x", "new file mode 100644\n")], [file(A, "+x", "old mode 100644\n")],
  [file(A, "+x", "deleted file mode 100644\n")], [file(A) + file(A)], [file(A) + file("apps/web/src/b.ts") + file("apps/web/src/c.ts")], [file("README.md")],
  [file("apps/web/src/auth.ts"), { allowedPaths: ["apps/web/src/**"] }], [file("package.json", '+  "version": "9.9.9",'), { allowedPaths: ["package.json"] }],
  [file(A, "+const who = \"someone@example.org\";")], [file(A, "+// made-up-user was here")], [file(A, "+<long>")],
];

const queued: ChatCodeTask[] = [
  task({ id: "r-1", title: "0b - later" }), task({ id: "r-2", title: "0a - first   one" }), task({ id: "r-3", title: "Colors", chat: { tries: 1, reason: "Outside.", agent: "B" } }),
  task({ id: "r-4", status: "failed" }), task({ id: "r-5", title: "Make the voice clearer" }), task({ id: "r-6", title: "0a - second" }),
];
const queues: Array<{ blocked?: string; done?: string[]; room?: number; unseen?: string[]; leak?: string }> = [
  {}, { room: 0 }, { blocked: "off" }, { room: 1 }, { room: 10, done: ["r-3-r2"] }, { unseen: ["r-2"], leak: "r-6" },
];

const me = { username: "made-up-user", home: "/home/made-up-user" };

async function cases() {
  const out: unknown[] = [];
  for (const t of eligible) out.push({ kind: "eligible", t, made: chatCodeEligible(t) });
  for (const { t, tree, texts } of reads) {
    const read = async (p: string) => (typeof texts[p] === "number" ? "z".repeat(texts[p] as number) : (texts[p] as string | undefined));
    const made = await chatCodeFiles(t, trees[tree]!, read);
    out.push({ kind: "files", t, tree: trees[tree], texts, made: made?.existing.map((f) => [f.path, f.text]) ?? null });
  }
  for (const t of [task(), task({ acceptance: " blue ", outOfScope: "red", check: " ", maxFiles: 9, chat: { tries: 1, reason: "Outside." }, allowedPaths: ["src/**", "new.ts"] })]) {
    for (const files of [[], [["new.ts", "a\r\nb"], ["src/x.ts", "c\n"]]] as Array<Array<[string, string]>>) {
      out.push({ kind: "prompt", t, files, made: chatCodePrompt(t, { existing: files.map(([path, text]) => ({ path, text })) }, "abc1234") });
    }
  }
  for (const [cap, used] of [[10, 3], [10.9, 3.9], [2, 5], [5, -2]] as const) out.push({ kind: "room", cap, used, made: geminiChatRoom(cap, used) });
  for (const [raw, o] of diffs) {
    const t = task(o);
    // `<long>` stands for 60,000 letters (no huge lines in the fixture).
    const made = checkChatDiff(raw.replace("<long>", "y".repeat(60_000)), t, me);
    out.push({ kind: "diff", raw, t, me, made: made.ok ? { diff: made.diff, files: made.files } : { reason: made.reason } });
  }
  for (const q of queues) {
    const made = await buildChatCodeQueue({
      tasks: queued, sha: "abc1234", blocked: q.blocked, done: q.done, room: q.room,
      files: async (t) => (q.unseen?.includes(t.id) ? undefined : { existing: [] }),
      leaks: (text) => !!q.leak && text.includes(`task ${q.leak}:`),
    });
    out.push({ kind: "queue", tasks: queued, ...q, made });
  }
  return out;
}

test("chat code tasks match their golden cases", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("chat_code", made);
  assert.deepEqual((readGolden("chat_code") as unknown[]).map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
