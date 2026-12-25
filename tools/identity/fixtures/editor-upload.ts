/** Golden fixtures of editor-upload.ts for port/editor_upload.rs (K43). Made up. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkEditorUpload, cleanUploadName, saveUploadPiece, UploadRefused } from "../../../packages/core/src/editor-upload.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });

const names = ["", ".", "..", "a.png", "../../etc/x.PNG", "c:\\dir\\שלום (1).Glb", ".hidden.mp4", "...x.wav", 'a<>:"|?*.obj', "tab\tx\n.stl", "😀.jpg", "n".repeat(130) + ".png", "dir/", "x.exe", "png", "x.", "a b_-.mtl", ".png"];
for (const name of names) add("name", { name }, cleanUploadName(name));
for (const [name, size] of [...names.map((n) => [n, 10] as [string, number]), ["a.png", 0], ["a.png", -1], ["a.png", 1024 ** 3], ["a.png", 1024 ** 3 + 1]] as Array<[string, number]>) {
  const r = checkEditorUpload(name, size);
  add("check", { name, size }, r.ok ? [r.name, r.kind] : r.error);
}

const folder = mkdtempSync(join(tmpdir(), "upload-"));
const send = async (id: string, index: number, total: number, name: string, size: number, bytes: string) => {
  let out: unknown;
  try {
    const r = await saveUploadPiece({ folder, id, index, total, name, size, bytes: Buffer.from(bytes) });
    out = r.done ? [r.name, readFileSync(r.path, "utf8")] : r.received;
  } catch (e) {
    if (!(e instanceof UploadRefused)) throw e;
    out = [e.status, e.message];
  }
  add("piece", { id, index, total, name, size, bytes }, out);
};
try {
  await send("upload-01", 1, 2, "a.png", 6, "def");
  await send("upload-01", 1, 2, "a.png", 6, "def");
  await send("upload-01", 0, 2, "a.png", 6, "abc");
  for (const id of ["upload-02", "upload-03"]) await send(id, 0, 1, "a.png", 3, "new");
  await send("upload-04", 0, 1, "a.png", 9, "short");
  await send("upload-05", 0, 1, "a.exe", 1, "x");
  await send("short", 0, 1, "a.png", 1, "x");
  await send("upload/06", 0, 1, "a.png", 1, "x");
  for (const total of [0, 257, 1.5]) await send("upload-07", 0, total, "a.png", 1, "x");
  for (const index of [-1, 2, 0.5]) await send("upload-07", index, 2, "a.png", 1, "x");
  await send("upload-07", 0, 1, "a.png", 1, "");
} finally {
  rmSync(folder, { recursive: true, force: true });
}
writeGolden("editor-upload", cases);
