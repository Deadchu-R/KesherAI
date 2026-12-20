import { test } from "node:test";
import assert from "node:assert/strict";
import { BOARD_H, BOARD_W, applyBoardStep, boardStateForModel, emptyBoard, feedBoardChunk, parseBoardLine, boardTextDir } from "./study-board.js";

test("parseBoardLine reads each step and clamps it to the board", () => {
  assert.deepEqual(parseBoardLine('{"op":"write","id":"t1","x":1200,"y":-5,"text":"משפט פיתגורס"}'),
    { op: "write", id: "t1", x: BOARD_W, y: 0, text: "משפט פיתגורס", size: undefined, color: undefined, dir: "rtl" });
  assert.equal(parseBoardLine('{"op":"math","id":"m1","x":10,"y":10,"tex":"a^2+b^2=c^2"}')?.op, "math");
  const d = parseBoardLine('{"op":"draw","id":"d1","shape":"arrow","points":[[0,0],[2000,800],["x",1]]}');
  assert.deepEqual(d && d.op === "draw" ? d.points : null, [[0, 0], [BOARD_W, BOARD_H]]);
  assert.deepEqual(parseBoardLine('{"op":"pause","ms":99999}'), { op: "pause", ms: 5000 });
  assert.deepEqual(parseBoardLine('{"op":"say","text":"נתחיל"},'), { op: "say", text: "נתחיל" });
});

test("parseBoardLine skips prose, bad JSON, unknown ops and missing fields", () => {
  for (const l of ["Here is the lesson:", "{\"op\":\"write\"", "[1,2]", '{"op":"dance","id":"a"}', '{"op":"write","id":"t","x":1,"y":1}', '{"op":"draw","id":"d","shape":"star","points":[[0,0],[1,1]]}', '{"op":"draw","id":"d","shape":"line","points":[[0,0]]}']) {
    assert.equal(parseBoardLine(l), null, l);
  }
});

test("boardTextDir follows the first strong letter", () => {
  assert.equal(boardTextDir("2 + 3 = חמש"), "rtl");
  assert.equal(boardTextDir("F = ma כוח"), "ltr");
  assert.equal(boardTextDir("123"), "ltr");
});

test("feedBoardChunk joins lines split across chunks and counts non-steps", () => {
  let r = feedBoardChunk("", '```json\n{"op":"say","text":"שלום"}\n{"op":"wri');
  assert.equal(r.steps.length, 1);
  assert.equal(r.skipped, 0);
  r = feedBoardChunk(r.rest, 'te","id":"t1","x":5,"y":5,"text":"hi"}\nnot json\n{"op":"erase","id":"t1"}', true);
  assert.deepEqual(r.steps.map((s) => s.op), ["write", "erase"]);
  assert.equal(r.skipped, 1);
  assert.equal(r.rest, "");
});

test("board state follows erase and redraw, and the model summary keeps the newest narration", () => {
  const b = emptyBoard();
  for (const l of ['{"op":"write","id":"t1","x":900,"y":60,"text":"כוח"}', '{"op":"math","id":"m1","x":500,"y":200,"tex":"F=ma"}', '{"op":"erase","id":"t1"}', '{"op":"say","text":"old"}', '{"op":"say","text":"new"}']) {
    const s = parseBoardLine(l);
    assert.ok(s && applyBoardStep(b, s));
  }
  assert.deepEqual([...b.items.keys()], ["m1"]);
  const text = boardStateForModel(b);
  assert.match(text, /m1: formula F=ma at \(500,200\)/);
  assert.doesNotMatch(text, /t1/);
  assert.match(text, /- old\n- new$/);
  const short = boardStateForModel(b, text.length - 1);
  assert.match(short, /- new$/);
  assert.doesNotMatch(short, /old/);
});
