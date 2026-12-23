import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDesignSubmission, type DesignSubmission } from "@kesher/shared";
import { DesignProposals, designShooter } from "./design-proposals.js";
import { GameSignal, waitForNoGame } from "./game-signal.js";
import { canvasIndexItem } from "./design-proposals-light.js";
import { waitFor } from "./test-util.js";

/** A 1×1 PNG header is enough: the store reads only the size. */
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4d90000000049454e44ae426082", "hex");

function sub(title: string): DesignSubmission {
  const r = parseDesignSubmission({ title, screen: `Screen ${title}`, kind: "new", html: `<main>${title}</main>`, notes: "A short note." });
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

/** A store whose "browser" comes and goes (`pc.browser`), counting pictures. */
async function rig() {
  const dir = await mkdtemp(join(tmpdir(), "kesher-gresume-"));
  const pc: { browser: boolean; shots: number; hold?: Promise<void> } = { browser: false, shots: 0 };
  const store = new DesignProposals({
    dir,
    shoot: async () => {
      if (!pc.browser) throw new Error("no-browser");
      await pc.hold;
      pc.shots++;
      return PNG;
    },
    canShoot: () => pc.browser,
    sharpThumb: async () => undefined,
  });
  return { dir, store, pc, done: () => rm(dir, { recursive: true, force: true }) };
}

/** Puts a proposal back to "waiting" on disk, as a restart in the middle of the queue leaves it. */
async function leaveWaiting(dir: string, id: string): Promise<void> {
  const f = join(dir, id, "proposal.json");
  const meta = JSON.parse(await readFile(f, "utf8"));
  await writeFile(f, JSON.stringify({ ...meta, render: "waiting" }));
}

test("resumeRenders: without a browser the waiting ones become no-browser; once one is found every one renders", async () => {
  const r = await rig();
  try {
    const [a] = await r.store.add(sub("A"));
    const [b] = await r.store.add(sub("B"));
    await r.store.idle();
    assert.deepEqual((await r.store.list()).map((p) => p.render), ["no-browser", "no-browser"]);
    await leaveWaiting(r.dir, a!);
    assert.equal(await r.store.resumeRenders({ retryMs: 60_000 }), 0);
    assert.equal((await r.store.read(a!))?.render, "no-browser", "a stuck 'waiting' says no browser instead of 'Rendering…'");
    r.pc.browser = true;
    assert.equal(await r.store.resumeRenders(), 2);
    assert.deepEqual([(await r.store.read(a!))?.render, (await r.store.read(b!))?.render], ["done", "done"]);
    assert.equal(r.pc.shots, 4, "two widths each");
    assert.equal(await r.store.resumeRenders(), 0, "nothing left");
  } finally {
    r.store.scheduleResume(1e9);
    await r.done();
  }
});

test("resumeRenders: rests between rounds (time cap) and still renders all of them", async () => {
  const r = await rig();
  try {
    for (const t of ["A", "B", "C"]) await r.store.add(sub(t));
    await r.store.idle();
    r.pc.browser = true;
    assert.equal(await r.store.resumeRenders({ roundMs: 0, restMs: 1 }), 3);
  } finally {
    await r.done();
  }
});

test("queueAhead: the one rendering is 0, the next 1; a repeat render request joins the queue once", async () => {
  const r = await rig();
  try {
    r.pc.browser = true;
    // The first picture waits here, so a slow disk cannot finish it before the queue is read.
    let release!: () => void;
    r.pc.hold = new Promise<void>((res) => { release = res; });
    const [a] = await r.store.add(sub("A"));
    const [b] = await r.store.add(sub("B"));
    assert.equal(r.store.queueAhead(a!), 0);
    assert.equal(r.store.queueAhead(b!), 1);
    assert.equal(r.store.render(b!), r.store.render(b!));
    release();
    await r.store.idle();
    assert.equal(r.store.queueAhead(a!), undefined);
    assert.equal(r.pc.shots, 4);
  } finally {
    await r.done();
  }
});

test("designShooter: the system browser when there is one; available says whether any renderer is there", () => {
  assert.equal(designShooter([], () => "/x/msedge.exe").available(), true);
  const none = designShooter(["/no/such/folder"], () => undefined);
  assert.equal(typeof none.available(), "boolean");
});

test("a game pauses the render queue; it goes on once the game is off", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-ggame-"));
  const game = new GameSignal();
  let shots = 0;
  const store = new DesignProposals({ dir, shoot: async () => (shots++, PNG), sharpThumb: async () => undefined, whenNoGame: () => waitForNoGame(game) });
  try {
    game.set(true, ["GTA5"], true);
    const [id] = await store.add(sub("G"));
    // The render reads the page from disk before it asks about games: wait until it is held, however slow the disk.
    await waitFor(() => store.heldByGame(id!));
    // flake-scan-ok: absence, nothing to poll for
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(shots, 0);
    const held = (await store.list())[0]!;
    assert.equal(held.render, "waiting");
    // The canvas says "Paused for a game" on it, not "Rendering now…".
    assert.equal(store.heldByGame(held.id), true);
    assert.equal(canvasIndexItem(held, store.queueAhead(held.id), store.heldByGame(held.id)).game, true);
    game.set(false, [], false);
    await store.idle();
    assert.equal(shots, 2);
    assert.equal(store.heldByGame(held.id), false);
    assert.equal((await store.list())[0]!.render, "done");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
