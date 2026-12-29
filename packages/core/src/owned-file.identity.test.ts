/**
 * The identity cases of `OwnedFile` for the Rust port (apps/kesherd/crates/kesher-core/tests/owned_file.rs): each case
 * is a few calls on one file in a temporary folder, with a fake kesherd. Made-up data only; no real network.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { OwnedFile, type OwnedName } from "./owned-file.js";

/** The fake kesherd's answer to one request; past the end of the list it is "refused". */
type Reply = { status: number; body: string } | "refused" | "lost";

interface Change {
  set?: string;
  add?: string;
  throw?: string;
  /** A text of this many copies of `unit`. */
  big?: number;
  unit?: string;
}

type Op = { op: "read" } | { op: "remove" } | { op: "update"; change: Change[] };

interface Input {
  label: string;
  file: string;
  name: string;
  /** The data folder, under the root; none: the file's folder. */
  data?: string;
  mode?: number;
  asIs?: boolean;
  /** kesherd's answers; none: kesherd is off. */
  replies?: Reply[];
  files?: Record<string, string>;
  dirs?: string[];
  /** The calls are started together, not one after the other. */
  together?: boolean;
  ops: Op[];
}

/** A long text is written as its length, to keep the fixture small. */
const short = (text: string) => (text.length > 1000 ? `#${text.length}` : text);

const listing = async (root: string, dir = root): Promise<Array<[string, string]>> => {
  const out: Array<[string, string]> = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listing(root, path)));
    else out.push([relative(root, path).replaceAll("\\", "/").replace(/\.damaged-\d+$/, ".damaged-N"), short(await readFile(path, "utf8"))]);
  }
  return out;
};

async function run(input: Input) {
  const root = await mkdtemp(join(tmpdir(), "owned-file-"));
  try {
    for (const dir of input.dirs ?? []) await mkdir(join(root, dir), { recursive: true });
    for (const [path, text] of Object.entries(input.files ?? {})) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text, "utf8");
    }
    const file = join(root, input.file);
    const calls: unknown[] = [];
    let at = 0;
    const fake = (async (url: URL, init: { method: string; headers: Record<string, string>; body?: string }) => {
      const data = decodeURIComponent(init.headers["x-kesher-data"] ?? "");
      calls.push([init.method, url.pathname, relative(root, data).replaceAll("\\", "/"), init.body === undefined ? null : short(init.body)]);
      const reply = input.replies?.[at++] ?? "refused";
      if (reply === "refused") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
      if (reply === "lost") throw new Error("timeout");
      return new Response(reply.body, { status: reply.status });
    }) as unknown as typeof fetch;
    const owned = new OwnedFile(
      file,
      input.name as OwnedName,
      () => (input.replies ? { enabled: true, target: { url: "http://127.0.0.1:1", token: "made-up" }, fetch: fake } : undefined),
      input.data === undefined ? undefined : join(root, input.data),
      input.mode,
      input.asIs,
    );
    const call = async (op: Op) => {
      const seen: unknown[] = [];
      try {
        if (op.op === "read") return { ok: short((await owned.read()) ?? "(none)"), seen };
        if (op.op === "remove") return { ok: (await owned.remove()) ?? null, seen };
        const ok = await owned.update((was) => {
          const c = op.change[Math.min(seen.length, op.change.length - 1)]!;
          seen.push([was === undefined ? null : short(was), existsSync(`${file}.lock`)]);
          if (c.throw !== undefined) throw new Error(c.throw);
          const text = c.big !== undefined ? c.unit!.repeat(c.big) : c.add !== undefined ? (was ?? "") + c.add : c.set;
          return { ...(text === undefined ? {} : { text }), result: seen.length };
        });
        return { ok, seen };
      } catch (e) {
        // A system error's message has the path and differs by platform.
        return { error: (e as NodeJS.ErrnoException).code ? "io" : (e as Error).message, seen };
      }
    };
    const results: unknown[] = [];
    if (input.together) results.push(...(await Promise.all(input.ops.map(call))));
    else for (const op of input.ops) results.push(await call(op));
    return { results, calls, files: (await listing(root)).sort(([a], [b]) => (a < b ? -1 : 1)), folder: existsSync(dirname(file)) };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function inputs(): Input[] {
  const all: Input[] = [];
  const read: Op = { op: "read" };
  const remove: Op = { op: "remove" };
  const update = (...change: Change[]): Op => ({ op: "update", change });
  const add = (label: string, more: Partial<Input> & { ops: Op[] }) => all.push({ label, file: "data/memory.json", name: "memory", ...more });
  const file = "data/memory.json";
  const old = '{"a":"שלום"}';
  const ok = (text: unknown): Reply => ({ status: 200, body: JSON.stringify({ text }) });
  const done: Reply = { status: 200, body: "{}" };
  const changed: Reply = { status: 409, body: '{"error":"changed"}' };
  const next = update({ set: '{"b":"עולם 🙂"}' });

  // kesherd off: the app's own path.
  add("read: no file", { ops: [read] });
  add("read: a file", { files: { [file]: old }, ops: [read] });
  add("read: empty file", { files: { [file]: "" }, ops: [read] });
  add("read: damaged is given as it is", { files: { [file]: "{nope" }, ops: [read] });
  add("read: a folder in its place", { dirs: [file], ops: [read] });
  add("update: no file, no folder", { ops: [next] });
  add("update: over a file", { files: { [file]: old }, ops: [next] });
  add("update: nothing to write", { files: { [file]: old }, ops: [update({})] });
  add("update: nothing to write, no file", { ops: [update({})] });
  add("update: empty text is written", { files: { [file]: old }, ops: [update({ set: "" })] });
  add("update: the change throws, then the next runs", { files: { [file]: old }, ops: [update({ throw: "לא ניתן" }), next] });
  add("update: a folder in its place", { dirs: [file], ops: [next] });
  for (const [label, text] of [["not JSON", "{nope"], ["empty", ""], ["a comma at the end", "[1,]"], ["a byte order mark", "\ufeff{}"], ["two values", "{}{}"]] as const) {
    add(`damaged: ${label}`, { files: { [file]: text }, ops: [next] });
    add(`damaged, as is: ${label}`, { files: { [file]: text }, asIs: true, ops: [update({ add: "+" })] });
  }
  for (const text of ["null", '"טקסט"', "7", " [1] \n", '{"a":1,"a":2}']) add(`not damaged: ${text}`, { files: { [file]: text }, ops: [update({ add: " " })] });
  add("remove: a file, others stay", { files: { [file]: old, "data/other.json": "{}" }, ops: [remove, read] });
  add("remove: no file, no folder", { ops: [remove] });
  add("remove: a folder is not deleted", { files: { [`${file}/kept.json`]: "{}" }, ops: [remove] });
  add("together: in turn", { files: { [file]: "[]" }, asIs: true, together: true, ops: [update({ add: "1" }), update({ throw: "no" }), update({ add: "2" }), remove, update({ add: "3" })] });

  // The names and the data folder.
  for (const name of ["study-grades", "course/c1", "canvas/ציור", "design-proposal/p1"]) {
    add(`name off: ${name}`, { file: "data/study/x.json", name, data: "data", mode: 0o600, ops: [next] });
  }
  for (const name of ["study-grades", "course/c1", "canvas/a-1", "doc/d1", "scheduled-runs"]) {
    add(`name at kesherd: ${name}`, { file: "data/study/x.json", name, data: "data", replies: [ok(null), done], ops: [next] });
  }
  add("data folder: the file's own", { replies: [ok(null)], ops: [read] });
  add("data folder: given, not ASCII", { file: "נתונים/study/x.json", data: "נתונים", replies: [ok(null)], ops: [read] });

  // What kesherd read.
  for (const body of ['{"text":"של kesherd"}', '{"text":""}', '{"text":null}', "{}", '{"text":5}', '{"text":["a"]}', "null", "[]", '"str"', "not json", "", '{"text":5,"text":"last"}', '{"text":"first","text":5}']) {
    add(`kesherd read: ${body}`, { files: { [file]: old }, replies: [{ status: 200, body }], ops: [read] });
  }
  for (const [label, reply] of [["refused", "refused"], ["lost", "lost"], ["409", changed], ["500", { status: 500, body: '{"text":"no"}' }]] as const) {
    add(`kesherd read: ${label}`, { files: { [file]: old }, replies: [reply], ops: [read] });
    add(`update, GET ${label}`, { files: { [file]: old }, replies: [reply], ops: [next] });
  }

  // kesherd writes.
  add("update: kesherd writes, no file", { replies: [ok(null), done], ops: [next] });
  add("update: kesherd writes over a Hebrew text", { files: { [file]: "local" }, replies: [ok(old), done], ops: [next] });
  add("update: kesherd, nothing to write", { replies: [ok(old)], ops: [update({})] });
  add("update: kesherd, the change throws", { replies: [ok(old)], ops: [update({ throw: "bad" })] });
  add("update: damaged at kesherd goes to the change", { replies: [ok("{nope"), done], ops: [next] });
  add("update: one refusal, then written", { replies: [ok("1"), changed, ok("2"), done], ops: [update({ add: "+" })] });
  add("update: five refusals, the app writes", { files: { [file]: "9" }, replies: Array.from({ length: 5 }, (_, i) => [ok(String(i)), changed]).flat(), ops: [update({ add: "+" })] });
  add("update: POST refused, the app writes", { files: { [file]: old }, replies: [ok(old), "refused"], ops: [next] });
  add("update: POST 500, the app writes", { files: { [file]: old }, replies: [ok(old), { status: 500, body: "" }], ops: [next] });
  add("update: POST lost", { files: { [file]: old }, replies: [ok(old), "lost"], ops: [next, read] });
  add("update: second GET fails after a refusal", { files: { [file]: old }, replies: [ok("1"), changed, "refused"], ops: [next] });
  for (const [big, unit] of [[999_978, "x"], [999_979, "x"], [499_989, "א"], [499_990, "א"], [499_990, '"']] as const) {
    add(`update: ${big} of ${unit}`, { replies: [ok(null), done], ops: [update({ big, unit })] });
  }

  // kesherd deletes.
  add("remove: kesherd does", { files: { [file]: old }, replies: [done], ops: [remove] });
  for (const [label, reply] of [["409", changed], ["500", { status: 500, body: "" }], ["refused", "refused"]] as const) {
    add(`remove: kesherd ${label}, the app does`, { files: { [file]: old }, replies: [reply], ops: [remove] });
  }
  add("remove: kesherd lost", { files: { [file]: old }, replies: ["lost"], ops: [remove] });
  return all;
}

test("owned_file identity cases", async () => {
  const cases: unknown[] = [];
  for (const input of inputs()) cases.push({ in: input, out: await run(input) });
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("owned_file", cases);
  assert.deepEqual(readGolden("owned_file").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
