import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { readAttachments } from "./attachments.js";

test("attachment_read identity", async (t) => {
  const scratch = ".kesher-tmp";
  await mkdir(scratch, { recursive: true });
  const dir = await mkdtemp(join(scratch, "attachment-read-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "chat");
  const open = join(dir, "open");
  await mkdir(join(root, "game", "src"), { recursive: true });
  await mkdir(join(root, "game", "node_modules"), { recursive: true });
  await mkdir(open);
  const files = {
    "cat.png": Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    "notes.md": "# תכנית\nBuy milk.",
    "Move.cs": "float speed = 3f;",
    "talk.mp3": "",
    "clip.webm": "",
    "error.wav": "",
    "empty.txt": "\t \n",
    "broken.docx": "not a document",
    "binary.rs": "a\0b",
    "game/README.md": "# Space game\nA shooter.",
    "game/src/main.ts": "export {};",
    "game/node_modules/skip.js": "skip me",
    "pack.zip": zipSync({ "docs/README.md": strToU8("# Inside the zip"), "a/b.txt": strToU8("b") }, { level: 0 }),
    "bad.zip": Buffer.alloc(22),
    "model.blend": Buffer.from([0, 1, 2]),
    "small.7z": Buffer.from([0, 1]),
    "large.png": Buffer.alloc(8 * 1024 * 1024 + 1),
    "large.cs": Buffer.alloc(2 * 1024 * 1024 + 1),
    "long.cs": "א".repeat(24_001),
    "paged.txt": `${"מילה ".repeat(400)}\n\n`.repeat(14),
    "sentences.md": "A short sentence. ".repeat(500),
    "solid.log": "x".repeat(7000),
    Makefile: "all:\n",
  };
  await Promise.all(Object.entries(files).map(([name, data]) => writeFile(join(root, name), data)));
  await writeFile(join(dir, "outside.txt"), "outside");
  await writeFile(join(open, "allowed.txt"), "also allowed");

  const media = async (path: string) => {
    if (path.endsWith("error.wav")) throw new Error("cannot decode");
    if (path.endsWith("clip.webm")) {
      return { transcript: "קטע", engine: "fake", frames: [Buffer.from([1]), Buffer.from([2]), Buffer.from([3]), Buffer.from([4]), Buffer.from([5])] };
    }
    return { transcript: "שלום עולם", frames: [] };
  };
  const inputs = [
    { text: "" },
    { text: "[Attached: missing.txt] [Attached: ] [Attached: notes.md\n]" },
    { text: "[attached : cat.png] [מצורף: notes.md] [קובץ מצורף: ./notes.md] [Attached: ../outside.txt] [Attached: ../open/allowed.txt]" },
    { text: "[Attached: Move.cs] [Attached: talk.mp3] [Attached: binary.rs]", media: true },
    { text: "[Attached: talk.mp3]" },
    { text: "[Attached: cat.png] [Attached: clip.webm] [Attached: error.wav] [Attached: large.png]", media: true },
    { text: "[Attached: game] [Attached: pack.zip] [Attached: model.blend] [Attached: small.7z] [Attached: bad.zip]" },
    { text: "[Attached: empty.txt] [Attached: broken.docx] [Attached: large.cs]" },
    { text: "[Attached: long.cs] [Attached: notes.md] [Attached: Move.cs] [Attached: talk.mp3]", media: true },
    { text: "[Attached: notes.md]", noRoots: true },
    { text: "[Attached: sentences.md] [Attached: solid.log] [Attached: Makefile]" },
    { text: "[Attached: paged.txt] [Attached: sentences.md]" },
  ];
  const cases = [];
  const absoluteRoot = resolve(root);
  for (const input of inputs) {
    const result = await readAttachments(input.text, input.noRoots ? [] : [root, open], input.media ? media : undefined);
    if (result.context !== undefined) {
      result.context = result.context.replaceAll(absoluteRoot + sep, "$ROOT/").replaceAll(absoluteRoot, "$ROOT");
    }
    cases.push({ input, result });
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") {
    writeGolden("attachment_read", cases);
  }
  assert.deepEqual(readGolden("attachment_read").map((item: unknown) => JSON.stringify(item)),
    cases.map((item) => JSON.stringify(item)));
});
