import { test } from "node:test";
import assert from "node:assert/strict";
import { generateHubKeys, openEnvelope, sealMessage } from "./hub-crypto.js";
import { parseEnvelope, parseSealedBody, ttlFor } from "./hub-protocol.js";
import { TASK_CHAT_LIMITS, TASK_CHAT_OPS, TASK_CHAT_PARTIAL, TASK_CHAT_SCHEMA, boardContext, boardStatus, parseModelReply, parseTaskChatAnswer, parseTaskChatAsk, parseTaskChatPartial, partialPacer, partialReply, taskChatStale, type ChatBoardTask } from "./hub-task-chat.js";

const BOARD: ChatBoardTask[] = [
  { taskId: "r-1", title: "Fix the hub page", state: "waiting", executor: "antigravity" },
  { taskId: "r-2", title: "Port plugin", state: "running", executor: "local" },
  { taskId: "r-3", title: "Fix the hub page again", state: "queued", executor: "local" },
  { taskId: "r-4", title: "Old", state: "done", executor: "gemini" },
];

test("board context: open tasks first, numbered, capped in size", () => {
  const c = boardContext([BOARD[3]!, ...BOARD.slice(0, 3)]);
  assert.deepEqual(c.ids, ["r-1", "r-2", "r-3", "r-4"]);
  assert.match(c.text.split("\n")[0]!, /^1 \| Fix the hub page \| antigravity \| waiting$/);
  const many = Array.from({ length: 100 }, (_, i) => ({ taskId: `t-${i}`, title: "x".repeat(300), state: "waiting", executor: "auto" }));
  const big = boardContext(many);
  assert.ok(big.text.length <= TASK_CHAT_LIMITS.boardChars && big.ids.length <= TASK_CHAT_LIMITS.boardTasks);
  assert.equal(boardContext([]).ids.length, 0);
});

test("model reply: valid actions map to ids and state rules; the rest is refused", () => {
  const raw = 'Sure!\n```json\n{"reply":"Done","actions":[{"op":"add","title":" New  task ","executor":"local"},{"op":"split","id":1,"parts":["a","b"]},{"op":"assign","id":3,"to":"gemini"},{"op":"skip","id":3},{"op":"skip","id":2},{"op":"queue","id":9},{"op":"add","title":"x","executor":"rm -rf"},{"op":"shell","cmd":"ls"},{"op":"unqueue","id":3},{"op":"queue","id":1},{"op":"queue","id":1}]}\n```';
  const r = parseModelReply(raw, BOARD);
  assert.equal(r.ok, true);
  assert.equal(r.reply, "Done");
  assert.deepEqual(
    r.actions.map((a) => [a.op, "taskId" in a ? a.taskId : a.title]),
    [["add", "New task"], ["split", "r-1"], ["assign", "r-3"], ["skip", "r-3"], ["unqueue", "r-3"], ["queue", "r-1"]],
  );
  assert.equal(r.refused, 4, "running skip, unknown id, bad executor, unknown op");
});

test("model reply: invalid JSON is refused, a split needs two parts, at most 8 actions", () => {
  assert.equal(parseModelReply("not json at all", BOARD).ok, false);
  assert.equal(parseModelReply('{"reply": "cut off', BOARD).ok, false);
  assert.equal(parseModelReply("[1,2]", BOARD).ok, false);
  const one = parseModelReply('{"reply":"r","actions":[{"op":"split","id":1,"parts":["only"]}]}', BOARD);
  assert.deepEqual([one.ok, one.actions.length, one.refused], [true, 0, 1]);
  const many = parseModelReply(JSON.stringify({ reply: "r", actions: Array.from({ length: 20 }, (_, i) => ({ op: "add", title: `t${i}` })) }), BOARD);
  assert.equal(many.actions.length, TASK_CHAT_LIMITS.actions);
  assert.equal(parseModelReply('{"reply":"hi","actions":"nope"}', BOARD).actions.length, 0);
});

test("asks and answers: validated, a proposal's actions re-checked", () => {
  assert.equal(parseTaskChatAsk({ chatId: "c1", op: "say", text: "   " }), undefined);
  assert.equal(parseTaskChatAsk({ chatId: "c 1", op: "say", text: "hi" }), undefined);
  assert.equal(parseTaskChatAsk({ chatId: "c1", op: "apply" }), undefined);
  assert.deepEqual(parseTaskChatAsk({ chatId: "c1", op: "apply", proposalId: "p-1", at: 5 }), { chatId: "c1", op: "apply", proposalId: "p-1", at: 5 });
  assert.equal(parseTaskChatAsk({ chatId: "c1", op: "say", text: "x".repeat(2000), at: 1 })!.text!.length, TASK_CHAT_LIMITS.textChars);
  const a = parseTaskChatAnswer({ chatId: "c1", kind: "reply", text: "ok", proposal: { id: "p1", actions: [{ op: "skip", taskId: "r-1", title: "T" }, { op: "skip", taskId: "../x", title: "T" }, { op: "rm", title: "T" }] } })!;
  assert.deepEqual(a.proposal, { id: "p1", actions: [{ op: "skip", taskId: "r-1", title: "T" }] });
  assert.equal(parseTaskChatAnswer({ chatId: "c1", kind: "weird", text: "x" }), undefined);
  assert.equal(taskChatStale(0, 1000), true);
  assert.equal(taskChatStale(1000, 1000 + 6 * 60_000), true);
  assert.equal(taskChatStale(1000, 5000), false);
});

test("sealing round trip: the chat's messages ride sealed, a kind cannot be swapped, ttl is short", async () => {
  const page = await generateHubKeys(true);
  const pc = await generateHubKeys(true);
  const body = { type: "taskchat" as const, chatId: "c1", op: "say" as const, text: "פצל את משימה 3", at: 7 };
  const env = await sealMessage({ from: "page", to: "pc", kind: "taskchat" }, body, page.privateKey, pc.publicKey);
  assert.ok(!JSON.stringify(env).includes("משימה"), "the hub sees only ciphertext");
  assert.ok(parseEnvelope(JSON.parse(JSON.stringify(env))));
  assert.deepEqual(await openEnvelope(env, pc.privateKey, page.publicKey), body);
  await assert.rejects(openEnvelope(env, page.privateKey, page.publicKey));
  assert.equal(parseSealedBody({ ...body }, "taskchat_answer"), null, "a kind cannot be swapped");
  assert.deepEqual(parseSealedBody({ type: "taskchat_answer", chatId: "c1", kind: "refused", text: "no" }, "taskchat_answer"), { type: "taskchat_answer", chatId: "c1", kind: "refused", text: "no" });
  assert.ok(ttlFor("taskchat", 999_999) <= 1800);
});

test("run and stop: run only before it started, stop only while running; the schema holds the same ops", () => {
  const r = parseModelReply('{"reply":"ok","actions":[{"op":"run","id":1},{"op":"run","id":2},{"op":"stop","id":2},{"op":"stop","id":1},{"op":"run","id":4}]}', BOARD);
  assert.deepEqual(r.actions.map((a) => [a.op, "taskId" in a ? a.taskId : ""]), [["run", "r-1"], ["stop", "r-2"]]);
  assert.equal(r.refused, 3);
  assert.deepEqual(TASK_CHAT_SCHEMA.properties.actions.items.properties.op.enum, [...TASK_CHAT_OPS]);
  assert.equal(parseTaskChatAnswer({ chatId: "c", kind: "reply", text: "t", proposal: { id: "p1", actions: [{ op: "stop", taskId: "r-2", title: "Port" }] } })?.proposal?.actions[0]?.op, "stop");
});

test("board context: tasks named in the message come first", () => {
  const c = boardContext(BOARD, "please queue the plugin port");
  assert.equal(c.ids[0], "r-2");
  assert.deepEqual(boardContext(BOARD, "").ids, boardContext(BOARD).ids);
});

test("status: a fixed summary without the model, Hebrew and English; the ask carries its language", () => {
  const en = boardStatus(BOARD, false);
  assert.match(en, /Running now \(1\): "Port plugin"/);
  assert.match(en, /In the queue \(1\)/);
  assert.doesNotMatch(en, /Old/);
  assert.match(boardStatus(BOARD, true), /רצות עכשיו \(1\)/);
  assert.equal(boardStatus([], false), "No open tasks on the board.");
  const many = Array.from({ length: 5 }, (_, i) => ({ taskId: `t${i}`, title: `T${i}`, state: "waiting", executor: "auto" }));
  assert.match(boardStatus(many, false), /and 2 more/);
  assert.deepEqual(parseTaskChatAsk({ chatId: "c1", op: "status", lang: "he", at: 5 }), { chatId: "c1", op: "status", lang: "he", at: 5 });
  assert.equal(parseTaskChatAsk({ chatId: "c1", op: "status", lang: "xx", at: 5 })?.lang, "en");
});

test("shortTitle never cuts a word; headline names counts and the running task", async () => {
  const { shortTitle, boardHeadline } = await import("./hub-task-chat.js");
  assert.equal(shortTitle("Overlay state as one pure module (frame budget)", 30), "Overlay state as one pure…");
  assert.equal(shortTitle("short", 30), "short");
  assert.ok(shortTitle("x".repeat(80), 20).length <= 20);
  const h = boardHeadline(BOARD, true);
  assert.match(h, /^בלוח: 1 רצות, 1 בתור, 1 ממתינות\.\nרצה עכשיו: «Port plugin»\./);
  assert.equal(boardHeadline([], false), "No open tasks on the board.");
  assert.equal(parseTaskChatAsk({ chatId: "c1", op: "summary", lang: "he", at: 5 })?.op, "summary");
});

test("manage actions: a new task keeps its fields, category and priority are checked, a split keeps only earlier 'after'", () => {
  const board = [{ taskId: "a", title: "Fix hub", state: "waiting", executor: "local" }, { taskId: "b", title: "Run it", state: "running", executor: "local" }];
  const raw = JSON.stringify({
    reply: "ok",
    actions: [
      { op: "add", title: "Fix X", goal: "g", acceptance: "tests pass", category: "0b", size: "S", executor: "gemini-code" },
      { op: "add", title: "Bad", category: "nope", size: "XL" },
      { op: "category", id: 1, category: "0c" },
      { op: "category", id: 1, category: "zzz" },
      { op: "priority", id: 1, priority: "high" },
      { op: "priority", id: 2, priority: "high" },
      { op: "split", id: 1, parts: [{ title: "one" }, { title: "two", after: 1 }, { title: "three", after: 9 }] },
    ],
  });
  const r = parseModelReply(raw, board);
  assert.deepEqual(r.actions[0], { op: "add", title: "Fix X", goal: "g", acceptance: "tests pass", category: "0b", size: "S", executor: "gemini-code" });
  assert.deepEqual(r.actions[1], { op: "add", title: "Bad", executor: "auto" }, "unknown category and size are dropped, not trusted");
  assert.deepEqual(r.actions.slice(2, 4).map((a) => a.op), ["category", "priority"]);
  assert.equal(r.refused, 2, "an unknown category and the priority of a running task are refused");
  const split = r.actions[4] as { parts: Array<{ after?: number }> };
  assert.deepEqual(split.parts.map((p) => p.after), [undefined, 1, undefined]);
});

test("asks: undo and log are read, confirmBulk only on apply", () => {
  assert.deepEqual(parseTaskChatAsk({ chatId: "c", op: "undo", logId: "x-1", at: 5 }), { chatId: "c", op: "undo", logId: "x-1", at: 5 });
  assert.deepEqual(parseTaskChatAsk({ chatId: "c", op: "log", at: 5 }), { chatId: "c", op: "log", at: 5 });
  assert.equal(parseTaskChatAsk({ chatId: "c", op: "apply", proposalId: "p", confirmBulk: true, at: 5 })?.confirmBulk, true);
  assert.equal(parseTaskChatAsk({ chatId: "c", op: "cancel", proposalId: "p", confirmBulk: true, at: 5 })?.confirmBulk, undefined);
});

test("partialReply reads the reply field while the JSON is still being written", () => {
  assert.equal(partialReply('{"act'), undefined);
  assert.equal(partialReply('{"reply":'), undefined);
  assert.equal(partialReply('{"reply": "'), "");
  assert.equal(partialReply('{"reply":"Splitting task 3'), "Splitting task 3");
  assert.equal(partialReply('{"reply":"Done.","actions":[{"op":"add","title":"x"}]}'), "Done.");
  assert.equal(partialReply('{"reply":"a \\"b\\" c\\nd'), 'a "b" c d');
  assert.equal(partialReply('{"reply":"\\u05e9\\u05dc'), "של");
  // An escape cut in the middle is left out until the rest comes.
  assert.equal(partialReply('{"reply":"ab\\'), "ab");
  assert.equal(partialReply('{"reply":"ab\\u05'), "ab");
});

test("partialPacer sends a growing reply at most every minMs, at most max times, and cleans it", () => {
  let t = 0;
  const pace = partialPacer(() => t);
  assert.equal(pace("short"), undefined, "below minChars");
  assert.equal(pace("Splitting the\ntask"), "Splitting the task");
  t += TASK_CHAT_PARTIAL.minMs - 1;
  assert.equal(pace("Splitting the task into"), undefined, "too soon");
  t += 1;
  assert.equal(pace("Splitting the task into"), "Splitting the task into");
  t += TASK_CHAT_PARTIAL.minMs;
  assert.equal(pace("Splitting the task into"), undefined, "did not grow");
  let sent = 2;
  for (let i = 0; i < 20; i++) {
    t += TASK_CHAT_PARTIAL.minMs;
    if (pace(`Splitting the task into ${"x".repeat(i + 1)}`)) sent++;
  }
  assert.equal(sent, TASK_CHAT_PARTIAL.max);
});

test("a partial reply is checked like an answer and goes sealed with its own short-lived kind", async () => {
  assert.equal(parseTaskChatPartial({ chatId: "bad id!", text: "x" }), undefined);
  assert.equal(parseTaskChatPartial({ chatId: "c1", text: "  " }), undefined);
  assert.deepEqual(parseTaskChatPartial({ chatId: "c1", text: `a\u0000b${"z".repeat(900)}` })?.text.length, TASK_CHAT_LIMITS.replyChars);
  assert.equal(parseSealedBody({ type: "taskchat_partial", chatId: "c1", text: "hi" }, "taskchat_partial")?.type, "taskchat_partial");
  assert.equal(parseSealedBody({ type: "taskchat_partial", chatId: "c1", text: "hi" }, "taskchat_answer"), null);
  assert.equal(ttlFor("taskchat_partial", 3600), 60);
});
