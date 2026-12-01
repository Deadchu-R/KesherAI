import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { parseDesignSubmission, type DesignSubmission } from "@kesher/shared";
import { boardName, CANDIDATE_GROUP, DesignProposals } from "./design-proposals.js";

/** A real, tiny PNG of a size (the store reads its IHDR). */
function png(w: number, h: number): Buffer {
  const crc = (b: Buffer) => {
    let c = ~0;
    for (const x of b) {
      c ^= x;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  const raw = Buffer.alloc((w + 1) * h);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

function sub(over: Record<string, unknown> = {}): DesignSubmission {
  const r = parseDesignSubmission({ title: "Designs list", screen: "Research tab", kind: "new", html: "<main>שלום</main>", notes: "A column of cards.", ...over });
  assert.ok(r.ok);
  return r.value;
}

async function rig(o: { shoot?: boolean; failShoot?: boolean } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "kesher-gdesign-"));
  const shots: Array<{ html: string; width: number }> = [];
  const tasks: Array<{ title: string; goal: string }> = [];
  const notes: string[] = [];
  const store = new DesignProposals({
    dir,
    ...(o.shoot === false ? {} : {
      shoot: async (html: string, width: number) => {
        if (o.failShoot) throw new Error("boom\nstack");
        shots.push({ html, width });
        return png(width, width === 390 ? 1200 : 900);
      },
    }),
    addTask: async (t) => (tasks.push(t), { id: "r-20261130-01" }),
    notify: (title) => notes.push(title),
    now: () => Date.parse("2026-11-30T09:00:00Z"),
  });
  return { dir, store, shots, tasks, notes, done: () => rm(dir, { recursive: true, force: true }) };
}

test("add: one proposal per page, rendered at 1280 and 390 behind the locked-page CSP; a repeat is not saved again", async () => {
  const r = await rig();
  try {
    const ids = await r.store.add(sub({ variants: [{ label: "B", html: "<div>b</div>" }] }));
    assert.equal(ids.length, 2);
    await r.store.idle();
    const list = await r.store.list();
    assert.equal(list.length, 2);
    assert.ok(list.every((p) => p.state === "new" && p.render === "done" && p.group === list[0]!.group));
    assert.deepEqual(list.map((p) => p.variant).sort(), ["A", "B"]);
    assert.deepEqual(r.shots.map((s) => s.width), [1280, 390, 1280, 390]);
    assert.ok(r.shots.every((s) => s.html.includes("default-src 'none'")));
    assert.deepEqual(list.find((p) => p.variant === "B")?.sizes, { desktop: { w: 1280, h: 900 }, phone: { w: 390, h: 1200 } });
    assert.equal(r.notes.length, 1);
    assert.deepEqual(await r.store.add(sub({ variants: [{ label: "B", html: "<div>b</div>" }] })), []);
    assert.match((await r.store.page(ids[0]!)) ?? "", /Content-Security-Policy/);
    assert.ok(await r.store.shot(ids[0]!, "phone"));
  } finally {
    await r.done();
  }
});

test("render: no Playwright → no-browser (the live sandboxed preview), a failure keeps one line of the error", async () => {
  const a = await rig({ shoot: false });
  const b = await rig({ failShoot: true });
  try {
    const [ia] = await a.store.add(sub());
    await a.store.idle();
    assert.equal((await a.store.read(ia!))?.render, "no-browser");
    const [ib] = await b.store.add(sub());
    await b.store.idle();
    const p = await b.store.read(ib!);
    assert.equal(p?.render, "failed");
    assert.equal(p?.renderError, "boom");
  } finally {
    await a.done();
    await b.done();
  }
});

test("decide: accept writes design-doc candidate boards (night_merge layout) and the build task; reject removes them", async () => {
  const r = await rig();
  try {
    const [id] = await r.store.add(sub());
    await r.store.idle();
    const acc = await r.store.decide(id!, "accepted", { task: true });
    assert.equal(acc.state, "accepted");
    assert.equal(acc.task, "r-20261130-01");
    assert.match(r.tasks[0]!.title, /^Build screen: Research tab/);
    assert.match(r.tasks[0]!.goal, /page\.html/);
    const state = JSON.parse(await readFile(join(r.store.candidatesDir, "state.json"), "utf8")) as { boards: Record<string, { group: string; viewport: string; w: number; h: number; title: string }>; pending: string[] };
    const desk = state.boards[boardName(id!, "desktop")]!;
    const phone = state.boards[boardName(id!, "phone")]!;
    assert.equal(desk.group, CANDIDATE_GROUP);
    assert.deepEqual([desk.viewport, desk.w, desk.h], ["desktop", 1200, Math.round((900 * 1200) / 1280)]);
    assert.deepEqual([phone.viewport, phone.w, phone.h], ["phone", 390, 1200]);
    assert.ok(desk.title.length <= 160 && desk.title.startsWith("Gemini: "));
    assert.deepEqual(state.pending.sort(), [boardName(id!, "desktop"), boardName(id!, "phone")].sort());
    assert.match(await readFile(join(r.store.candidatesDir, "project", boardName(id!, "phone")), "utf8"), /data:image\/png;base64,/);
    // Accepting again adds no second task.
    await r.store.decide(id!, "accepted", { task: true });
    assert.equal(r.tasks.length, 1);

    await assert.rejects(r.store.decide(id!, "changes", {}), /what to change/);
    const ch = await r.store.decide(id!, "changes", { note: "  Bigger   buttons " });
    assert.equal(ch.note, "Bigger buttons");
    const after = JSON.parse(await readFile(join(r.store.candidatesDir, "state.json"), "utf8")) as { boards: Record<string, unknown>; pending: string[] };
    assert.deepEqual(after.boards, {});
    assert.deepEqual(after.pending, []);
    await assert.rejects(stat(join(r.store.candidatesDir, "project", boardName(id!, "desktop"))));
    assert.equal((await r.store.decide(id!, "rejected")).note, undefined);
  } finally {
    await r.done();
  }
});

test("decide: closed leaves the publish list; the flow follows nextProposalState", async () => {
  const r = await rig();
  try {
    const [id] = await r.store.add(sub());
    await r.store.idle();
    await r.store.decide(id!, "accepted");
    await assert.doesNotReject(stat(join(r.store.candidatesDir, "project", boardName(id!, "desktop"))));
    assert.equal((await r.store.decide(id!, "closed")).state, "closed");
    await assert.rejects(stat(join(r.store.candidatesDir, "project", boardName(id!, "desktop"))));
    assert.equal((await r.store.decide(id!, "new")).state, "new");
  } finally {
    await r.done();
  }
});

test("ids: only the store's own ids are read (no paths)", async () => {
  const r = await rig();
  try {
    for (const bad of ["../x", "d-20261130-zzzzzz", "candidates", "d-20261130-abcdef/../../x"]) await assert.rejects(r.store.decide(bad, "rejected"), /No such design/);
    await assert.rejects(r.store.page("../../etc"), /No such design/);
    await assert.rejects(r.store.decide("d-20261130-abcdef", "rejected"), /No such design/);
  } finally {
    await r.done();
  }
});
