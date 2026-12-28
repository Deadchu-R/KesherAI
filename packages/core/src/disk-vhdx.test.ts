import { test } from "node:test";
import assert from "node:assert/strict";
import { compactScript, runVhdxCompact, validVhdxPath, vhdxPlan, type VhdxDeps } from "./disk-vhdx.js";
import { diskEnv } from "./disk-rules.js";

const win = diskEnv("win32", { SystemDrive: "C:" }, "C:\\Users\\x", "C:\\Temp");
const GOOD = "C:\\Users\\x\\AppData\\Local\\Packages\\Distro\\LocalState\\ext4.vhdx";

function fake(sizes: number[]) {
  const ran: string[] = [];
  const notes: Array<{ path: string; bytes: number }> = [];
  const d: VhdxDeps = { e: win, elevatedScript: async (s) => void ran.push(s), sizeOf: async () => sizes.shift() ?? 0, note: async (n) => void notes.push(n) };
  return { d, ran, notes };
}

test("only a plain absolute .vhdx path is accepted (no quotes, wildcards, '..', other extensions)", () => {
  assert.equal(validVhdxPath(GOOD), true);
  for (const bad of ["ext4.vhdx", "C:\\a\\b.vhd", "C:\\a\\..\\b.vhdx", "C:\\a'b\\c.vhdx", 'C:\\a"b\\c.vhdx', "C:\\a\\*.vhdx", "C:\\a;calc\\c.vhdx", "C:\\a\\b.vhdx\nformat", "C:\\a$x\\b.vhdx", "C:\\a\u2019b\\c.vhdx", "C:\\a/../b.vhdx", 7, undefined]) assert.equal(validVhdxPath(bad), false, String(bad));
});

test("the compact plan stops WSL only with approval and never mentions deleting; the move plan runs nothing", () => {
  const c = vhdxPlan("compact", GOOD, win);
  assert.ok(c.ok);
  if (c.ok) {
    assert.ok(c.steps.filter((s) => s.approval).length >= 2);
    assert.ok(c.steps.some((s) => s.command === "wsl --shutdown"));
  }
  const m = vhdxPlan("move", GOOD, win);
  assert.ok(m.ok);
  if (m.ok) {
    assert.ok(m.steps.every((s) => !s.runs));
    assert.ok(m.steps.some((s) => /--manage <distro> --move/.test(s.command ?? "")));
    assert.ok(!m.steps.some((s) => /unregister|\bdel\b|Remove-Item/i.test(`${s.command ?? ""}${s.en}`)));
  }
  assert.equal(vhdxPlan("compact", GOOD, diskEnv("linux", {}, "/h", "/t")).ok, false);
  assert.equal(vhdxPlan("compact", "C:\\x.txt", win).ok, false);
});

test("the compact script touches only diskpart and WSL's stop; its only removal is its own temporary file", () => {
  const s = compactScript(GOOD);
  assert.match(s, /wsl\.exe" --shutdown/);
  assert.match(s, new RegExp(`select vdisk file="${GOOD.replace(/\\/g, "\\\\")}"`));
  assert.match(s, /attach vdisk readonly/);
  assert.match(s, /compact vdisk/);
  const removals = s.match(/Remove-Item[^\n]*/g) ?? [];
  assert.equal(removals.length, 1);
  assert.match(removals[0]!, /-LiteralPath \$f /);
  assert.throws(() => compactScript("C:\\a'b.vhdx"), /Not a virtual disk/);
});

test("compact runs only after the approval; nothing runs without it", async () => {
  const f = fake([10, 5]);
  await assert.rejects(runVhdxCompact(GOOD, false, f.d), /approval/);
  assert.deepEqual([f.ran, f.notes], [[], []]);
  const r = await runVhdxCompact(GOOD, true, f.d);
  assert.deepEqual(r, { before: 10, after: 5, freed: 5 });
  assert.equal(f.ran.length, 1);
  assert.deepEqual(f.notes, [{ path: GOOD, bytes: 5 }]);
});

test("a path that is not a virtual disk is refused before anything runs", async () => {
  const f = fake([1, 1]);
  await assert.rejects(runVhdxCompact("C:\\Users\\x\\notes.txt", true, f.d), /Not a virtual disk/);
  assert.deepEqual(f.ran, []);
});
