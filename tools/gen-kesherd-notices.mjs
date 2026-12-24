#!/usr/bin/env node
/**
 * Writes apps/desktop/kesherd/THIRD_PARTY_NOTICES.txt: the licences of the Rust crates that are built into the kesherd
 * program the installers ship, read from `cargo metadata` and each crate's own licence files.
 *
 *   node tools/gen-kesherd-notices.mjs           write the file
 *   node tools/gen-kesherd-notices.mjs --check   fail when the file is out of date (kesherd.yml)
 *
 * It needs cargo, and downloads the locked crates when they are not there yet.
 */
/* global process, console, URL */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = join(root, "apps/desktop/kesherd/THIRD_PARTY_NOTICES.txt");
/** The targets release.yml builds kesherd for. */
const TARGETS = ["x86_64-pc-windows-msvc", "x86_64-unknown-linux-musl"];
/**
 * An author's own mailbox next to their name in a copyright line. The name and years stay; the address is left out,
 * because `pnpm release:check` allows no address on a public mail service in a tracked file.
 */
const PRIVATE_MAILBOX = /\s*<?\b[A-Za-z0-9._%+-]+@(?:gmail|googlemail|outlook|hotmail|yahoo|icloud|live|walla)\.[A-Za-z.]+\b>?/g;
const LICENCE_FILE = /^(licen[cs]e|notice|copying|copyright|unlicense)/i;

/** The crates linked into kesherd on one target: its normal dependencies, without build and test ones. */
function shipped(target) {
  const json = execFileSync(
    "cargo",
    ["metadata", "--format-version", "1", "--locked", "--filter-platform", target, "--manifest-path", join(root, "apps/kesherd/Cargo.toml")],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const meta = JSON.parse(json);
  const packages = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const todo = meta.workspace_members.filter((id) => packages.get(id).name === "kesherd");
  const seen = new Set();
  while (todo.length) {
    const id = todo.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const dep of nodes.get(id).deps) if (dep.dep_kinds.some((k) => k.kind === null)) todo.push(dep.pkg);
  }
  // A crate of this repository has no source.
  return [...seen].map((id) => packages.get(id)).filter((p) => p.source !== null);
}

/** The licence files of a crate. aws-lc-sys also carries the licences of the C code inside it, in subfolders. */
function licenceFiles(dir, deep) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return deep ? licenceFiles(path, deep) : [];
    return LICENCE_FILE.test(entry.name) && !/\.(rs|c|h|py|go|pl)$/i.test(entry.name) ? [path] : [];
  });
}

const crates = new Map();
for (const target of TARGETS) for (const p of shipped(target)) crates.set(`${p.name} ${p.version}`, p);
const names = [...crates.keys()].sort();

/** Licence text -> the files that carry it, so that each text is printed once. */
const texts = new Map();
for (const name of names) {
  const dir = dirname(crates.get(name).manifest_path);
  for (const file of licenceFiles(dir, crates.get(name).name === "aws-lc-sys")) {
    const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n").replace(PRIVATE_MAILBOX, "").replace(/[ \t]+$/gm, "").trim();
    const users = texts.get(text) ?? [];
    users.push(`${name}: ${relative(dir, file).split(sep).join("/")}`);
    texts.set(text, users);
  }
}

const rule = "=".repeat(100);
const list = names.map((name) => {
  const p = crates.get(name);
  const own = licenceFiles(dirname(p.manifest_path), false).length > 0;
  const authors = own || !p.authors.length ? "" : ` (by ${p.authors.map((a) => a.replace(/\s*<[^>]*>/g, "")).join(", ")})`;
  return `  ${name}  -  ${p.license ?? "see its licence file"}${authors}`;
});
const notices = [
  "Third-party notices for kesherd, KesherAI's background service.",
  "Made by tools/gen-kesherd-notices.mjs from the locked Rust crates; do not edit by hand.",
  "",
  "The kesherd program contains the crates below. Their licence, copyright and notice files follow the list. A crate that",
  "publishes no such file is offered under the licence named next to it.",
  "",
  "It also contains SQLite (public domain, https://sqlite.org/copyright.html), through libsqlite3-sys; the Rust standard",
  "library (MIT or Apache-2.0, https://github.com/rust-lang/rust/blob/master/COPYRIGHT); and, on Linux, musl libc (MIT,",
  "Copyright (c) 2005-2020 Rich Felker, et al., https://git.musl-libc.org/cgit/musl/tree/COPYRIGHT).",
  "",
  ...list,
  ...[...texts].flatMap(([text, users]) => ["", rule, ...users, rule, "", text]),
  "",
].join("\n");

if (process.argv.includes("--check")) {
  const now = existsSync(out) ? readFileSync(out, "utf8").replace(/\r\n/g, "\n") : "";
  if (now !== notices) {
    console.error("apps/desktop/kesherd/THIRD_PARTY_NOTICES.txt is out of date: run node tools/gen-kesherd-notices.mjs");
    process.exit(1);
  }
} else {
  writeFileSync(out, notices);
  console.log(`${names.length} crates, ${texts.size} licence texts, ${notices.length} characters -> ${relative(root, out)}`);
}
