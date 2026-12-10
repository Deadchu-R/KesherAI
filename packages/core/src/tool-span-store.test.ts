import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openToolSpanStore } from "./tool-span-store.js";
import type { ToolSpanStore, ToolSpanInput } from "../../shared/src/tool-span.js";

describe("ToolSpan store", () => {
  let dir: string;
  let store: ToolSpanStore;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "toolspan-test-"));
    store = await openToolSpanStore(dir);
  });

  afterEach(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("records and replays multi-domain events in order without drops", async () => {
    const session = "sess-multi-domain";
    const inputs: ToolSpanInput[] = [
      { sessionId: session, domain: "engine", tool: "unity_create_gameobject", summary: "Created Cube" },
      { sessionId: session, domain: "image", tool: "generate_image", summary: "Generated texture", artifact: "a.tex1" },
      { sessionId: session, domain: "sound", tool: "make_sound", summary: "Made footstep", artifact: "a.snd1" },
      { sessionId: session, domain: "video", tool: "generate_video", summary: "Rendered clip", artifact: "a.vid1" },
      { sessionId: session, domain: "3d", tool: "model_bones", summary: "Rigged character", artifact: "a.glb1" },
      { sessionId: session, domain: "engine", tool: "unity_modify_scene", summary: "Moved Cube", meta: { dx: 1 } },
    ];

    const seqs: number[] = [];
    for (const inp of inputs) {
      seqs.push(await store.record(inp));
    }

    // Sequences are strictly increasing.
    for (let i = 1; i < seqs.length; i++) {
      assert.ok(seqs[i] > seqs[i - 1], `seq ${seqs[i]} should exceed ${seqs[i - 1]}`);
    }

    const timeline = await store.replay(session);
    assert.equal(timeline.sessionId, session);
    assert.equal(timeline.events.length, inputs.length, "no events dropped");

    for (let i = 0; i < inputs.length; i++) {
      const ev = timeline.events[i];
      const inp = inputs[i];
      assert.equal(ev.seq, seqs[i]);
      assert.equal(ev.domain, inp.domain);
      assert.equal(ev.tool, inp.tool);
      assert.equal(ev.summary, inp.summary);
      assert.equal(ev.artifact ?? undefined, inp.artifact);
      if (inp.meta) assert.deepEqual(ev.meta, inp.meta);
      assert.ok(ev.at > 0);
    }
  });

  it("isolates sessions", async () => {
    await store.record({ sessionId: "a", domain: "image", tool: "t", summary: "s" });
    await store.record({ sessionId: "b", domain: "sound", tool: "t", summary: "s" });
    const a = await store.replay("a");
    const b = await store.replay("b");
    assert.equal(a.events.length, 1);
    assert.equal(b.events.length, 1);
    assert.equal(a.events[0].sessionId, "a");
    assert.equal(b.events[0].sessionId, "b");
  });

  it("prunes old events by age", async () => {
    const session = "sess-prune";
    await store.record({ sessionId: session, domain: "engine", tool: "t", summary: "old" });
    // Force an old timestamp by recording then pruning with a zero keep window.
    await store.prune(0);
    const tl = await store.replay(session);
    assert.equal(tl.events.length, 0);
  });

  it("replays empty session without error", async () => {
    const tl = await store.replay("nonexistent");
    assert.equal(tl.sessionId, "nonexistent");
    assert.equal(tl.events.length, 0);
  });
});