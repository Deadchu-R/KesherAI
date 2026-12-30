import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error the golden helper is plain JavaScript with JSDoc
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { BG_MODELS, BgRemover } from "./bg-remove.js";

/** A remover's folder, with the runner and the Python set up (empty files; nothing here is ever started) or not. */
async function folder(installed: boolean): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "bg-id-"));
  if (installed) {
    const py = join(dir, "venv", process.platform === "win32" ? "Scripts" : "bin");
    await mkdir(py, { recursive: true });
    await writeFile(join(py, process.platform === "win32" ? "python.exe" : "python"), "");
    await writeFile(join(dir, "runner.py"), "");
  }
  return dir;
}

const GB = 1024 ** 3;
const PNG = "89504e470d0a1a0a";
/** Requests that are all refused before any program would start: what is asked, and what the remover answers. */
const refusals: Array<{ name: string; installed: boolean; free?: number; model?: string; point?: [number, number]; picture: string }> = [
  { name: "not set up", installed: false, picture: PNG },
  { name: "not set up, SAM", installed: false, model: "sam", picture: PNG },
  { name: "card full", installed: true, free: 0.5 * GB, picture: PNG },
  { name: "card full, a quarter", installed: true, free: 0.25 * GB, picture: PNG },
  { name: "card full, nothing", installed: true, free: 0, picture: PNG },
  { name: "card just short", installed: true, free: 2 * GB - 1, picture: PNG },
  { name: "card full before model", installed: true, free: 1 * GB, model: "nope", picture: PNG },
  { name: "unknown model", installed: true, model: "nope", picture: PNG },
  { name: "empty model", installed: true, model: "", picture: PNG },
  { name: "Hebrew model", installed: true, model: "מודל", picture: PNG },
  { name: "SAM without a point", installed: true, model: "sam", picture: PNG },
  { name: "not a picture", installed: true, picture: "47494638" },
  { name: "too short", installed: true, picture: "ffd8ff" },
  { name: "empty picture", installed: true, picture: "" },
  { name: "unknown model before picture", installed: true, model: "nope", picture: "00000000" },
  { name: "SAM point, not a picture", installed: true, model: "sam", point: [3, 4], picture: "00000000" },
  { name: "text file", installed: true, picture: Buffer.from("שלום", "utf8").toString("hex") },
];

async function cases(): Promise<unknown[]> {
  const out: unknown[] = [{ models: BG_MODELS }];
  for (const r of refusals) {
    const b = new BgRemover(await folder(r.installed), async () => "uv", r.free === undefined ? undefined : () => r.free);
    const status = b.status();
    let answer: unknown;
    try {
      await b.remove(Buffer.from(r.picture, "hex"), r.model ?? BG_MODELS[0], r.point ? { point: r.point } : {});
      answer = { ok: true };
    } catch (e) {
      const err = e as Error & { statusCode?: number; code?: string };
      answer = { message: err.message, statusCode: err.statusCode, code: err.code };
    }
    out.push({ ...r, installedNow: status.installed, logLength: status.log.length, answer });
  }
  // Installed only when both files are there.
  for (const [name, runner, python] of [["runner only", true, false], ["python only", false, true]] as const) {
    const dir = await folder(false);
    if (runner) await writeFile(join(dir, "runner.py"), "");
    if (python) {
      const py = join(dir, "venv", process.platform === "win32" ? "Scripts" : "bin");
      await mkdir(py, { recursive: true });
      await writeFile(join(py, process.platform === "win32" ? "python.exe" : "python"), "");
    }
    out.push({ name, installedNow: new BgRemover(dir, async () => "uv").status().installed });
  }
  return out;
}

test("bg_remove: the refusals, the models and the set-up check are what the Rust port reads", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("bg_remove", made);
  assert.deepEqual(readGolden("bg_remove").map((c: unknown) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
