import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { pinnedScannerCommand, pinnedScannerScript, programDigest, readScannerPin, writeScannerPin } from "./disk-scan-pin.js";

/** A minimal PE32+ header, then some code. */
function program(code = "code"): Buffer {
  const b = Buffer.alloc(400);
  b.writeUInt16LE(0x5a4d, 0);
  b.writeUInt32LE(64, 60);
  b.writeUInt32LE(0x4550, 64);
  b.writeUInt16LE(0x20b, 88);
  return Buffer.concat([b, Buffer.from(code)]);
}

test("programDigest: signing does not change it, other code does", () => {
  const plain = program();
  const signed = Buffer.concat([plain, Buffer.alloc(4), Buffer.from("signature")]);
  signed.writeUInt32LE(1234, 88 + 64);
  signed.writeUInt32LE(plain.length + 4, 88 + 144);
  signed.writeUInt32LE(9, 88 + 148);
  assert.equal(programDigest(signed), programDigest(plain));
  assert.notEqual(programDigest(program("evil")), programDigest(plain));
  assert.throws(() => programDigest(Buffer.from("text")));
});

test("the pin is written for a built scanner, read back, and removed without one", async () => {
  const res = await mkdtemp(join(tmpdir(), "pin-"));
  const exe = join(res, "scan.exe");
  await writeFile(exe, program());
  writeScannerPin(exe, join(res, "app", "dist"));
  assert.equal(readScannerPin(res), programDigest(program()));
  writeScannerPin(join(res, "missing.exe"), join(res, "app", "dist"));
  assert.equal(readScannerPin(res), undefined);
});

test("the elevated script checks the admin copy before it starts it, and quotes the path", () => {
  const s = pinnedScannerScript("C:\\Users\\O'Neil\\x.exe", "a".repeat(64), ["index", "--root", "C:"]);
  assert.match(s, /'C:\\Users\\O''Neil\\x\.exe'/);
  assert.ok(s.indexOf("exit 3") < s.indexOf("Start-Process -FilePath $to"));
  assert.throws(() => pinnedScannerScript("x", "zz", []));
  assert.doesNotMatch(pinnedScannerCommand(s).args.at(-1)!, /-Wait\b/);
});
