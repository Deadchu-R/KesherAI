import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { calculateTools, type AdvancedSolver } from "./calculate-tool.js";
import { parseProblem } from "./sympy-parse.js";
import { SOLVER_SCRIPT, Sympy, type RunProgram } from "./sympy.js";

test("equations become data only: nothing but the allowed words and signs gets through", () => {
  const p = parseProblem("x + 2y = 10; x - y = 1.5");
  assert.deepEqual(p.unknowns, ["x", "y"]);
  assert.equal(p.equations.length, 2);
  for (const bad of ["__import__('os') = 1", "x.__class__ = 1", "open(x) = 1", "x[0] = 1", "lambda = 1", "x = 1 = 2", "2 = 2", "x! = 1"]) assert.throws(() => parseProblem(bad), bad);
});

test("powers that would never finish are refused", () => {
  for (const bad of ["x = 9^9^9", "x = 2^(100*100*100)", "x = ((2^50)^50)^50", "x = 2^101", "x = 2^(x + 9^9)"]) assert.throws(() => parseProblem(bad), /Powers|power/, bad);
  for (const good of ["x^5 - x = 1", "2^x = 8", "x^(1/2) = 3", "x^-2 = 4", "x^10 = 2"]) assert.ok(parseProblem(good), good);
});

test("calculate sends only what its own solver cannot do to SymPy, and offers the download when it is missing", async () => {
  let installed = false;
  const asked: string[][] = [];
  const advanced: AdvancedSolver = {
    installed: () => installed,
    solve: async (p) => {
      asked.push(p.unknowns);
      return { solutions: [{ x: { exact: "7" }, y: { exact: "3" } }] };
    },
  };
  const run = (expression: string) => calculateTools(advanced)[0]!.run({ expression }, {} as never);
  assert.equal((await run("2x + 3 = 7")).output, "x = 2");
  const missing = await run("x + y = 10; x - y = 4");
  assert.ok(missing.isError);
  assert.match(missing.output, /offer_install.*sympy/);
  installed = true;
  assert.equal((await run("x + y = 10; x - y = 4")).output, "x = 7, y = 3");
  assert.equal((await run("x + y = 10")).output, "x = 7, y = 3");
  assert.equal(asked.length, 2);
  assert.ok((await run("x + os.system = 1")).isError);
  assert.equal(asked.length, 2);
});

test("install is by hash and marked ready only at the end; the model's text is never an argument of Python", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sympy-"));
  const calls: Array<{ cmd: string; args: string[]; input?: string }> = [];
  let fail = true;
  const run: RunProgram = async (cmd, args, o) => {
    calls.push({ cmd, args, ...(o.input ? { input: o.input } : {}) });
    if (args[0] === "venv") {
      const python = join(dir, "venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
      await mkdir(dirname(python), { recursive: true });
      await writeFile(python, "");
    }
    if (args[0] === "pip" && fail) throw new Error("no network");
    return '{"solutions":[]}';
  };
  const sympy = new Sympy(dir, async () => "uv", run);
  await assert.rejects(sympy.install(), /no network/);
  assert.equal(sympy.installed(), false);
  fail = false;
  await sympy.install();
  assert.equal(sympy.installed(), true);
  assert.ok(calls.at(-1)!.args.includes("--require-hashes"));
  assert.match(await readFile(join(dir, "requirements.txt"), "utf8"), /sympy==.* --hash=sha256:/);
  await sympy.solve(parseProblem("x + y = 1"));
  assert.deepEqual(calls.at(-1)!.args, ["-I", "-c", SOLVER_SCRIPT]);
  assert.doesNotMatch(SOLVER_SCRIPT, /\b(eval|exec|sympify|parse_expr)\b/);
  await rm(dir, { recursive: true, force: true });
});
