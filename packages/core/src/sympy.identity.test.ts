/**
 * Golden cases for the Rust port of sympy.ts (apps/kesherd/crates/kesher-core/tests/sympy.rs): the TypeScript
 * writes one `JSON.stringify` line per case, and `cargo test` must read and write the same bytes. Made-up data only.
 * Run with `node --conditions=source --import tsx packages/core/src/sympy.identity.test.ts`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { SOLVER_SCRIPT, SYMPY_REQUIREMENTS, Sympy, uvFrom, type RunProgram } from "./sympy.js";

const cases: unknown[] = [];

test("sympy identity cases", async () => {
  // The runner's own value differs in case between machines; the recorded one is fixed.
  if (process.platform === "win32") process.env.SystemRoot = "C:\\WINDOWS";
  // The constants, byte for byte.
  cases.push({ fn: "requirements", in: {}, out: SYMPY_REQUIREMENTS });
  cases.push({ fn: "solverScript", in: {}, out: SOLVER_SCRIPT });

  // uvFrom: the first path that has uv, and the error when none does.
  // Fixed folders, not mkdtemp: the recorded paths must be the same on every run, or the fixture never matches.
  const uvDir = join(".kesher-tmp", "sympy-uv");
  await rm(uvDir, { recursive: true, force: true });
  await mkdir(uvDir, { recursive: true });
  const uvPath = join(uvDir, process.platform === "win32" ? "uv.exe" : "uv");
  await writeFile(uvPath, "");
  const uv = await uvFrom({ install: async () => {}, paths: async () => [join(uvDir, "nope"), uvDir] } as never);
  cases.push({ fn: "uvFrom", in: { windows: process.platform === "win32", paths: [join(uvDir, "nope"), uvDir], existing: [uvPath] }, out: uv });
  const uvMissing = await uvFrom({ install: async () => {}, paths: async () => [join(uvDir, "nope")] } as never).catch((e: Error) => e.message);
  cases.push({ fn: "uvFrom", in: { windows: process.platform === "win32", paths: [join(uvDir, "nope")], existing: [] }, out: uvMissing });
  await rm(uvDir, { recursive: true, force: true });

  // install: the venv is made only when the python is missing, and the requirements go in first.
  const dir = join(".kesher-tmp", "sympy-install");
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const calls: { cmd: string; args: string[]; env: Record<string, string>; timeoutMs: number }[] = [];
  const run: RunProgram = async (cmd, args, opts) => {
    calls.push({ cmd, args, env: { UV_PYTHON_INSTALL_DIR: opts.env?.UV_PYTHON_INSTALL_DIR ?? "", UV_CACHE_DIR: opts.env?.UV_CACHE_DIR ?? "" }, timeoutMs: opts.timeoutMs });
    return "";
  };
  const sympy = new Sympy(dir, () => Promise.resolve("/uv"), run);
  await sympy.install();
  const requirements = await readFile(join(dir, "requirements.txt"), "utf8");
  const ready = await stat(join(dir, "ready")).then(() => true).catch(() => false);
  cases.push({
    fn: "install",
    in: { windows: process.platform === "win32", pythonExists: false },
    out: { calls, requirements, ready },
  });
  await rm(dir, { recursive: true, force: true });

  // solve: the clean environment, the input and the time limit.
  const dir2 = join(".kesher-tmp", "sympy-solve");
  await rm(dir2, { recursive: true, force: true });
  await mkdir(dir2, { recursive: true });
  const solveCalls: { cmd: string; args: string[]; input?: string; env: Record<string, string>; timeoutMs: number; signal: boolean }[] = [];
  const solveRun: RunProgram = async (cmd, args, opts) => {
    solveCalls.push({ cmd, args, input: opts.input, env: opts.env ?? {}, timeoutMs: opts.timeoutMs, signal: !!opts.signal });
    return '{"solutions":[{"x":{"exact":"1","approx":"1.0"}}]}';
  };
  const solver = new Sympy(dir2, () => Promise.resolve("/uv"), solveRun);
  const problem = { equations: [["+", ["n", "2"], ["s", "x"]]], unknowns: ["x"] };
  const answer = await solver.solve(problem);
  cases.push({
    fn: "solve",
    in: { windows: process.platform === "win32", problem, systemRoot: process.env.SystemRoot },
    out: { answer, calls: solveCalls },
  });
  await rm(dir2, { recursive: true, force: true });

  // The answer, as the script prints it.
  for (const text of [
    '{"solutions":[{"x":{"exact":"1","approx":"1.0"}}]}',
    '{"all":true}',
    '{"error":"Division by zero."}',
    '{"solutions":[{"x":{"exact":"1"}}]}',
  ]) {
    cases.push({ fn: "answer", in: { text }, out: JSON.parse(text) });
  }

  // The paths differ by platform, so each platform has its own fixture.
  const golden = process.platform === "win32" ? "sympy" : "sympy_posix";
  if (process.env.KESHER_GOLDEN_WRITE === "1") {
    writeGolden(golden, cases);
  } else {
    // As JSON reads back: an undefined member (SystemRoot off Windows) is no member.
    assert.deepEqual(readGolden(golden), JSON.parse(JSON.stringify(cases)));
  }
});
