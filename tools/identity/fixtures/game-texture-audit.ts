/** Golden cases for game_texture_audit.rs (GE4.4): game-texture-audit.ts. Made-up projects and headers only. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { auditTextures, describeAudit, engineOf, gameTextureAuditTool, imageSize, textureBytes, tgaSize } from "../../../packages/core/src/game-texture-audit.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const bytes = (size: number, parts: Array<[number, number[] | string]>) => {
  const b = Buffer.alloc(size);
  for (const [at, v] of parts) Buffer.from(typeof v === "string" ? Buffer.from(v, "latin1") : v).copy(b, at);
  return b;
};
const be = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le = (n: number) => be(n).reverse();
const png = (w: number, h: number, size = 24) => bytes(size, [[0, [0x89, 0x50, 0x4e, 0x47]], [12, "IHDR"], [16, be(w)], [20, be(h)]]);
const jpeg = (w: number, h: number) => bytes(40, [[0, [0xff, 0xd8, 0x00, 0xff, 0xff, 0xd0, 0xff, 0xe0, 0, 6, 1, 2, 3, 4, 0xff, 0xc4, 0, 2, 0xff, 0xc2, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255]]]);
const bmp = (w: number, h: number) => bytes(26, [[0, "BM"], [18, le(w >>> 0)], [22, le(h >>> 0)]]);
const dds = (w: number, h: number) => bytes(20, [[0, "DDS "], [12, le(h)], [16, le(w)]]);
const psd = (w: number, h: number) => bytes(22, [[0, "8BPS"], [14, be(h)], [18, be(w)]]);
const tga = (w: number, h: number, type = 2) => bytes(18, [[2, [type]], [12, [w & 255, w >> 8]], [14, [h & 255, h >> 8]]]);
const heads = [png(512, 256), png(1, 1, 23), jpeg(640, 480), jpeg(640, 480).subarray(0, 28), jpeg(1, 2).subarray(0, 4), bytes(30, [[0, [0xff, 0xd8, 0xff, 0xe0, 0, 1]]]), bmp(100, -200), bmp(-3, 4), dds(8, 16), psd(30, 40), bytes(26, [[0, [0xc2, 0xcd]], [18, le(5)], [22, le(6)]]), Buffer.alloc(30), Buffer.alloc(0)];
for (const h of heads) add("image", h.toString("hex"), imageSize(h) && [imageSize(h)!.width, imageSize(h)!.height]);
for (const h of [tga(64, 32), tga(64, 32, 4), tga(0, 32, 10), tga(5, 5).subarray(0, 17)]) add("tga", h.toString("hex"), tgaSize(h) && [tgaSize(h)!.width, tgaSize(h)!.height]);
for (const [w, h] of [[1, 1], [1024, 1024], [65535, 3]]) add("bytes", [w, h], textureBytes(w!, h!));

type File = [string, string, number];
const f = (path: string, b: Buffer, size = b.length): File => [path, b.toString("hex"), size];
const projects: Array<{ name: string; files: File[] }> = [
  { name: "none", files: [f("a.png", png(4, 4))] },
  { name: "unity", files: [f("ProjectSettings/ProjectVersion.txt", Buffer.from("x")), f("Assets/big.PNG", png(4096, 4096, 24), 8650752), f("Assets/odd.jpg", jpeg(1023, 512)), f("Assets/npot.jpeg", jpeg(100, 200)), f("Assets/a.tga", tga(8, 8)), f("Assets/b.bmp", bmp(16, 16)), f("Assets/c.dds", dds(2048, 1024)), f("Assets/d.psd", psd(2048, 2048)), f("Assets/broken.png", Buffer.from("nope")), f("Assets/zero.png", png(0, 4)), f("Assets/huge.png", png(70000, 4)), f("Assets/half.png", png(4, 4), 8650752), f("Assets/Z.png", png(4, 4)), f("Assets/_x/y.png", png(4, 4)), f("Library/skip.png", png(4, 4)), f("Assets/.hidden/skip.png", png(4, 4)), f("Packages/skip.png", png(4, 4)), f("Assets/no.gif", png(4, 4))] },
  { name: "godot", files: [f("project.godot", Buffer.from("x")), f("art/npot.png", png(12, 20))] },
  { name: "unreal", files: [f("Game.UProject", Buffer.from("{}")), ...Array.from({ length: 14 }, (_, i) => f(`Content/t${String(i).padStart(2, "0")}.png`, png(4096, 4096)))] },
  { name: "empty", files: [f("project.godot", Buffer.from("x"))] },
  { name: "deep", files: [f("project.godot", Buffer.from("x")), f(`${"d/".repeat(14)}in.png`, png(4, 4)), f(`${"d/".repeat(15)}out.png`, png(4, 4))] },
];
const root = mkdtempSync(join(tmpdir(), "tex-"));
for (const p of projects) {
  const dir = join(root, p.name);
  for (const [path, hex, size] of p.files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    const b = Buffer.alloc(size);
    Buffer.from(hex, "hex").copy(b);
    writeFileSync(join(dir, path), b);
  }
  const targets: unknown[] = ["low", "mid", "desktop", "nonsense", undefined];
  const runs: unknown[] = [];
  for (const target of targets) {
    const r = await gameTextureAuditTool(() => dir).run(target === undefined ? { project: "  " } : { target }, {} as never);
    runs.push({ target: target ?? null, output: r.output, error: !!r.isError });
  }
  let audit: unknown = null;
  try {
    audit = await auditTextures(dir, "high");
  } catch {
    // not a project
  }
  add("project", { name: p.name, files: p.files }, { engine: (await engineOf(dir)) ?? null, runs, audit, words: audit ? describeAudit(audit as never) : null });
}
rmSync(root, { recursive: true, force: true });
const tool = gameTextureAuditTool(() => undefined);
add("nowhere", null, (await tool.run({}, {} as never)).output);
add("spec", null, { risk: tool.risk, spec: tool.spec });
writeGolden("game-texture-audit", cases);
