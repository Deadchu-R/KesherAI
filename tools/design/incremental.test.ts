import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, expectedFiles, fill, missingBoards, plan, sha256, verifiedPcFiles, verifiedPrevFiles, type PrevSet } from "./incremental.js";
import { pcManifest } from "./push-pc-shots.js";

/** A tiny PNG-looking file (the header is what the checks read), different per name. */
function png(tag: string): Buffer {
  const b = Buffer.alloc(40);
  b.writeUInt32BE(0x89504e47, 0);
  b.write("IHDR", 12, "latin1");
  b.writeUInt32BE(10, 16);
  b.writeUInt32BE(10, 20);
  b.write(tag.slice(0, 15), 24, "latin1");
  return b;
}

const scenario = (boards: Array<{ id: string; title: string; viewports?: string[] }>) => JSON.stringify({ group: "ג · G", boards: boards.map((b) => ({ route: "#/logs", ...b })) }, null, 1);

function git(repo: string, ...args: string[]): string {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

/** A repo with one scenario file (A, B desktop+phone; C phone only) committed, and the last site published from it. */
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "kesher-incr-"));
  const repo = join(root, "repo");
  await mkdir(join(repo, "tools", "design", "scenarios"), { recursive: true });
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "t");
  const boards = [{ id: "A", title: "א" }, { id: "B", title: "ב" }, { id: "C", title: "ג", viewports: ["phone"] }];
  await writeFile(join(repo, "tools", "design", "scenarios", "a.json"), scenario(boards));
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "one");
  const first = git(repo, "rev-parse", "HEAD");
  const prev = join(root, "prev");
  await mkdir(join(prev, "img"), { recursive: true });
  const files = ["A.png", "APhone.png", "B.png", "BPhone.png", "CPhone.png"];
  for (const f of files) await writeFile(join(prev, "img", f), png(`old-${f}`));
  const set: PrevSet = { commit: first, stale: [], failed: [], groups: [{ slug: "a", boards: ["A", "B", "C"].map((id) => ({ id, images: files.filter((f) => f.startsWith(id)).map((f) => ({ file: `img/${f}`, sha256: sha256(png(`old-${f}`)) })) })) }] };
  await writeFile(join(prev, "boards.json"), JSON.stringify(set));
  return { root, repo, prev, boards, shots: join(root, "shots"), first };
}

test("expected pictures follow the viewports; missing boards are listed once", () => {
  const exp = expectedFiles([{ group: "g", boards: [{ id: "A", route: "#/" }, { id: "C", route: "#/", viewports: ["phone"] }] }]);
  assert.deepEqual([...exp.keys()], ["A.png", "APhone.png", "CPhone.png"]);
  assert.deepEqual(missingBoards(exp, (f) => f === "A.png"), ["A", "C"]);
});

test("quick: only the changed board renders; the others are reused after their hash is checked", async () => {
  const t = await setup();
  await writeFile(join(t.repo, "tools", "design", "scenarios", "a.json"), scenario([t.boards[0]!, { id: "B", title: "חדש" }, t.boards[2]!]));
  git(t.repo, "commit", "-qam", "two");
  const p = await plan(t.repo, { prev: t.prev, shots: t.shots });
  assert.equal(p.mode, "quick", p.reasons.join("\n"));
  assert.deepEqual(p.ids, ["B"]);
  assert.equal(p.commit, git(t.repo, "rev-parse", "HEAD"));
  assert.ok(existsSync(join(t.shots, "A.png")) && existsSync(join(t.shots, "CPhone.png")));
  assert.ok(!existsSync(join(t.shots, "B.png")), "a changed board is never seeded with its old picture");

  // The render left out B's phone picture: the run turns full (never a partial set).
  await writeFile(join(t.root, "plan.json"), JSON.stringify(p));
  const rendered = join(t.root, "rendered");
  await mkdir(rendered);
  await writeFile(join(rendered, "B.png"), png("new-B"));
  assert.equal((await check(t.repo, { plan: join(t.root, "plan.json"), rendered, shots: t.shots })).mode, "full");
  await writeFile(join(rendered, "BPhone.png"), png("new-BPhone"));
  const ok = await check(t.repo, { plan: join(t.root, "plan.json"), rendered, shots: t.shots });
  assert.equal(ok.mode, "quick");
  assert.deepEqual(await readFile(join(t.shots, "B.png")), png("new-B"));
});

test("a reused picture whose hash does not match is rendered again", async () => {
  const t = await setup();
  await writeFile(join(t.prev, "img", "A.png"), png("tampered"));
  const ok = await verifiedPrevFiles(t.prev, JSON.parse(await readFile(join(t.prev, "boards.json"), "utf8")) as PrevSet);
  assert.equal(ok.has("A.png"), false);
  assert.equal(ok.has("APhone.png"), true);
  const p = await plan(t.repo, { prev: t.prev, shots: t.shots });
  assert.deepEqual([p.mode, p.ids], ["quick", ["A"]]);
});

test("full when there is no last set, it has no commit, the commit is unknown, or it is asked for", async () => {
  const t = await setup();
  assert.equal((await plan(t.repo, { prev: join(t.root, "nothing"), shots: t.shots })).mode, "full");
  assert.equal((await plan(t.repo, { prev: t.prev, shots: t.shots, full: "true" })).mode, "full");
  const set = JSON.parse(await readFile(join(t.prev, "boards.json"), "utf8")) as PrevSet;
  await writeFile(join(t.prev, "boards.json"), JSON.stringify({ ...set, commit: "0".repeat(40) }));
  assert.equal((await plan(t.repo, { prev: t.prev, shots: t.shots })).mode, "full");
  delete set.commit;
  await writeFile(join(t.prev, "boards.json"), JSON.stringify(set));
  assert.equal((await plan(t.repo, { prev: t.prev, shots: t.shots })).mode, "full");
});

test("PC pictures: verified by the manifest, they replace the render of their board", async () => {
  const t = await setup();
  await writeFile(join(t.repo, "tools", "design", "scenarios", "a.json"), scenario([t.boards[0]!, { id: "B", title: "חדש" }, t.boards[2]!]));
  git(t.repo, "commit", "-qam", "two");
  const pc = join(t.root, "pc");
  await mkdir(pc);
  const files = new Map([["B.png", png("pc-B")], ["BPhone.png", png("pc-BPhone")], ["Other.png", png("x")], ["A.png", png("pc-A")]]);
  for (const [n, b] of files) await writeFile(join(pc, n), b);
  const manifest = pcManifest(files, "abc");
  manifest.files["A.png"] = "0".repeat(64); // a picture that does not match its manifest is refused
  await writeFile(join(pc, "manifest.json"), JSON.stringify(manifest));
  const exp = expectedFiles([JSON.parse(scenario(t.boards))]);
  const v = await verifiedPcFiles(pc, exp);
  assert.deepEqual(v.ok, ["B.png", "BPhone.png"]);
  assert.equal(v.refused.length, 2);
  const p = await plan(t.repo, { prev: t.prev, shots: t.shots, pc, "pc-sha": "f".repeat(40) });
  assert.deepEqual([p.mode, p.ids, p.pc], ["quick", [], "f".repeat(40)]);
  assert.deepEqual(await readFile(join(t.shots, "B.png")), png("pc-B"));
  assert.deepEqual(await readFile(join(t.shots, "A.png")), png("old-A.png"), "the refused PC picture does not replace the old one");
});

test("fill: a board that failed the full render keeps its last verified picture and is marked stale", async () => {
  const t = await setup();
  await mkdir(t.shots);
  for (const f of ["A.png", "APhone.png", "CPhone.png"]) await writeFile(join(t.shots, f), png(`new-${f}`));
  await writeFile(join(t.shots, "BPhone.png"), png("new-BPhone"));
  const p = await fill(t.repo, { prev: t.prev, shots: t.shots });
  assert.deepEqual([p.stale, p.failed], [["B"], []]);
  assert.deepEqual(await readFile(join(t.shots, "B.png")), png("old-B.png"));
  assert.deepEqual(await readFile(join(t.shots, "BPhone.png")), png("new-BPhone"), "a new picture is never replaced by an old one");
  // The next quick run renders the stale board again.
  await writeFile(join(t.prev, "boards.json"), JSON.stringify({ ...(JSON.parse(await readFile(join(t.prev, "boards.json"), "utf8")) as PrevSet), stale: ["B"] }));
  assert.deepEqual((await plan(t.repo, { prev: t.prev, shots: join(t.root, "shots2") })).ids, ["B"]);
});
