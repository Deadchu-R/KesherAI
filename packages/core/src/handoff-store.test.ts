import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { HANDOFF_MAX_CHARS, SqliteHandoffStore } from "./handoff-store.js";

const open = () => new DatabaseSync(":memory:");

describe("SqliteHandoffStore", () => {
  it("returns empty render and undefined session for unknown folder", () => {
    const store = new SqliteHandoffStore(open());
    assert.equal(store.render("/nope"), "");
    assert.equal(store.getSession("/nope"), undefined);
    const entry = store.get("/nope");
    assert.deepEqual(entry.turns, []);
    assert.equal(entry.sessionId, undefined);
    assert.equal(entry.usedAt, 0);
  });

  it("records turns and renders them oldest-first under the char cap", () => {
    let t = 1_000;
    const store = new SqliteHandoffStore(open(), () => (t += 1));
    store.record("/a", "first user", "first reply");
    store.record("/a", "second user", "second reply");
    const text = store.render("/a");
    assert.ok(text.startsWith("Earlier in this chat"));
    assert.ok(text.includes("- User: first user"));
    assert.ok(text.indexOf("first user") < text.indexOf("second user"));
    assert.ok(text.length <= HANDOFF_MAX_CHARS);
    const entry = store.get("/a");
    assert.equal(entry.turns.length, 2);
    assert.equal(entry.turns[0].user, "first user");
    assert.equal(entry.turns[1].claude, "second reply");
    assert.equal(entry.usedAt, 1_002);
  });

  it("trims to MAX_TURNS newest entries", () => {
    let t = 0;
    const store = new SqliteHandoffStore(open(), () => ++t);
    for (let i = 0; i < 20; i++) store.record("/a", `u${i}`, `c${i}`);
    const entry = store.get("/a");
    assert.equal(entry.turns.length, 12);
    assert.equal(entry.turns[0].user, "u8");
    assert.equal(entry.turns.at(-1)?.user, "u19");
  });

  it("squashes whitespace and caps each side length", () => {
    const store = new SqliteHandoffStore(open());
    const long = "x".repeat(300);
    store.record("/a", `  ${long}  `, "\n\nshort\n\n");
    const entry = store.get("/a");
    assert.equal(entry.turns[0].user.length, 220);
    assert.ok(entry.turns[0].user.endsWith("…"));
    assert.equal(entry.turns[0].claude, "short");
  });

  it("stops rendering when adding another turn would exceed HANDOFF_MAX_CHARS", () => {
    const store = new SqliteHandoffStore(open());
    const big = "y".repeat(200);
    // Fill near the cap.
    for (let i = 0; i < 12; i++) store.record("/a", big, big);
    const text = store.render("/a");
    assert.ok(text.length <= HANDOFF_MAX_CHARS);
    // At least one turn rendered.
    assert.ok(text.includes("- User:"));
  });

  it("stores and clears a session id independently of turns", () => {
    const store = new SqliteHandoffStore(open());
    store.record("/a", "u", "c");
    store.setSession("/a", "sess-1");
    assert.equal(store.getSession("/a"), "sess-1");
    store.setSession("/a", undefined);
    assert.equal(store.getSession("/a"), undefined);
    // Turns still there after clearing the session.
    assert.equal(store.get("/a").turns.length, 1);
  });

  it("clear() drops turns and session for the folder only", () => {
    const store = new SqliteHandoffStore(open());
    store.record("/a", "au", "ac");
    store.record("/b", "bu", "bc");
    store.setSession("/a", "sa");
    store.clear("/a");
    assert.equal(store.render("/a"), "");
    assert.equal(store.getSession("/a"), undefined);
    assert.equal(store.get("/a").usedAt, 0);
    // /b untouched.
    assert.ok(store.render("/b").includes("bu"));
  });

  it("isolates folders", () => {
    const store = new SqliteHandoffStore(open());
    store.record("/a", "au", "ac");
    store.record("/b", "bu", "bc");
    assert.ok(!store.render("/a").includes("bu"));
    assert.ok(!store.render("/b").includes("au"));
  });
});