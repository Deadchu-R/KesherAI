/**
 * Pre-release checks that need no network and no device (board: "Automated test system per version"): every part of
 * the app carries the same version, and the browser extension's manifest is ready for the Chrome, Edge and Firefox
 * stores. Pure functions over already-read JSON, so they are easy to test; `scripts/release-check.ts` reads the files.
 */

/** One finding of a check. */
export interface ReleaseFinding {
  /** Which check found it, e.g. `versions` or `extension`. */
  check: string;
  /** What is wrong, in English (it is shown in a terminal and in CI). */
  message: string;
}

/** A semantic version such as `0.6.574`. */
const VERSION = /^\d+\.\d+\.\d+$/;

/**
 * Checks that every named package carries the same version.
 *
 * @param versions - The `version` field of each package, by name (a missing one is `undefined`).
 * @returns One finding per problem; empty when all agree.
 */
export function checkVersions(versions: Record<string, string | undefined>): ReleaseFinding[] {
  const out: ReleaseFinding[] = [];
  const entries = Object.entries(versions);
  for (const [name, v] of entries) {
    if (!v || !VERSION.test(v)) out.push({ check: "versions", message: `${name}: "${v ?? ""}" is not a version like 0.6.574` });
  }
  const first = entries.find(([, v]) => v && VERSION.test(v));
  if (first) {
    for (const [name, v] of entries) {
      if (v && VERSION.test(v) && v !== first[1]) out.push({ check: "versions", message: `${name} is ${v} but ${first[0]} is ${first[1]}` });
    }
  }
  return out;
}

/** The parts of a browser-extension manifest the store check reads. */
export interface ExtensionManifest {
  manifest_version?: number;
  name?: string;
  version?: string;
  description?: string;
  permissions?: string[];
  host_permissions?: string[];
  optional_permissions?: string[];
  icons?: Record<string, string>;
  background?: { service_worker?: string; scripts?: string[] };
  browser_specific_settings?: { gecko?: { id?: string; strict_min_version?: string; data_collection_permissions?: unknown } };
}

/**
 * Checks an extension manifest for what the Chrome/Edge/Firefox stores refuse or warn about.
 *
 * @param m - The parsed `manifest.json`.
 * @param files - The file names in the extension folder (to find files the manifest points to that do not exist).
 * @returns One finding per problem; empty when ready.
 */
export function checkExtensionManifest(m: ExtensionManifest, files: string[]): ReleaseFinding[] {
  const out: ReleaseFinding[] = [];
  const bad = (message: string) => out.push({ check: "extension", message });
  if (m.manifest_version !== 3) bad("manifest_version must be 3 (the stores no longer take new version 2 extensions)");
  if (!m.name || m.name.length > 45) bad("name is missing or longer than 45 characters (Chrome store limit)");
  if (!m.description || m.description.length > 132) bad("description is missing or longer than 132 characters (Chrome store limit)");
  if (!m.version || !/^\d+(\.\d+){0,3}$/.test(m.version)) bad(`version "${m.version ?? ""}" must be 1 to 4 dot-separated numbers`);
  // A store reviews broad access harder: it must be asked for at run time (optional), never at install.
  const broad = (p: string) => p === "<all_urls>" || /^\*?:\/\/\*\/\*$/.test(p) || p === "*://*/*";
  if ((m.host_permissions ?? []).some(broad)) bad("host_permissions asks for every site at install; move it to optional_host_permissions");
  if ((m.permissions ?? []).includes("debugger")) bad("the debugger permission must be optional, not required");
  for (const size of ["16", "48", "128"]) {
    const icon = m.icons?.[size];
    if (!icon) bad(`icons.${size} is missing`);
    else if (!files.includes(icon)) bad(`icons.${size} points to ${icon}, which is not in the folder`);
  }
  for (const f of [m.background?.service_worker, ...(m.background?.scripts ?? [])]) {
    if (f && !files.includes(f)) bad(`background file ${f} is not in the folder`);
  }
  // Chrome and Edge read service_worker, Firefox reads scripts: both must be there for one folder to serve all three.
  if (!m.background?.service_worker || !m.background.scripts?.length) bad("background needs both service_worker (Chrome, Edge) and scripts (Firefox)");
  const gecko = m.browser_specific_settings?.gecko;
  if (!gecko?.id) bad("browser_specific_settings.gecko.id is missing (Firefox needs it to sign and update)");
  if (!gecko?.data_collection_permissions) bad("browser_specific_settings.gecko.data_collection_permissions is missing (Firefox's store asks every new extension to declare it)");
  return out;
}

/** A tracked file as the privacy check reads it. */
export interface TrackedFile {
  /** Path from the repo root, with `/`. */
  path: string;
  /** The file's text. */
  text: string;
}

/** Folder names that are placeholders in docs and examples, never a real person's. */
const PLACEHOLDER_USERS = new Set(["me", "you", "user", "users", "username", "name", "someone", "x", "u", "a", "runner", "claude", "public", "default", "all", "shared"]);

/** A mailbox on a public mail service: a person's own address (placeholders such as `name@gmail.com` are allowed). */
const PERSONAL_EMAIL = /\b([A-Za-z0-9._%+-]+)@(?:gmail|googlemail|outlook|hotmail|yahoo|icloud|live|walla)\.[A-Za-z.]+/g;

/** A home folder with a user name in it: `C:\Users\x`, `C:\\Users\\x`, `/Users/x`, `/home/x`. */
const HOME_PATH = /(?:[A-Za-z]:\\{1,2}Users\\{1,2}|\/Users\/|\/home\/)([A-Za-z0-9._-]+)/g;

/** Placeholder mailbox names (`name@gmail.com`, `you@gmail.com`). */
const PLACEHOLDER_MAILBOX = new Set(["name", "you", "me", "user", "someone", "example", "your", "yourname", "email", "x", "a"]);

/**
 * Checks that no tracked file shows a personal email address or a real user name inside a home path (the standing rule:
 * nothing in git may show the owner's email, Windows user name or personal paths). Test files and vendored code are
 * skipped: tests need fake data and vendored code is not ours. Only the kind and the place are reported, never the
 * value, so a CI log does not repeat what it found.
 *
 * @param files - The tracked files (path and text).
 * @returns One finding per file and kind; empty when clean.
 */
export function checkPersonalData(files: readonly TrackedFile[]): ReleaseFinding[] {
  const out: ReleaseFinding[] = [];
  for (const f of files) {
    if (/(^|\/)(vendor|node_modules)\//.test(f.path) || /\.test\.[cm]?[jt]sx?$/.test(f.path) || f.path.endsWith("pnpm-lock.yaml")) continue;
    const lines = f.text.split("\n");
    let email = 0;
    let home = 0;
    lines.forEach((line, i) => {
      for (const m of line.matchAll(PERSONAL_EMAIL)) {
        if (!PLACEHOLDER_MAILBOX.has((m[1] ?? "").toLowerCase())) email = email || i + 1;
      }
      for (const m of line.matchAll(HOME_PATH)) {
        if (!PLACEHOLDER_USERS.has((m[1] ?? "").toLowerCase())) home = home || i + 1;
      }
    });
    if (email) out.push({ check: "personal", message: `${f.path}:${email} has an email address on a public mail service` });
    if (home) out.push({ check: "personal", message: `${f.path}:${home} has a home path with a real user name` });
  }
  return out;
}

/**
 * Checks the git author and committer addresses: only no-reply addresses may appear in the history, so no commit shows
 * a personal email.
 *
 * @param addresses - Every `%ae` and `%ce` of the commits (duplicates are fine).
 * @returns One finding per distinct address that is not a no-reply one (the address itself is not repeated).
 */
export function checkCommitIdentities(addresses: readonly string[]): ReleaseFinding[] {
  const bad = new Set(addresses.map((a) => a.trim()).filter((a) => a && !/^[^@\s]*noreply[^@\s]*@|@[^@\s]*noreply[^@\s]*$|@[^@\s]+\.invalid$/i.test(a)));
  return bad.size ? [{ check: "identity", message: `${bad.size} commit address(es) are not no-reply addresses (run: git log --format=%ae%n%ce | sort -u)` }] : [];
}

/** A release commit's subject starts with its version, e.g. `0.6.588: …`. */
const RELEASE_SUBJECT = /^\d+\.\d+\.\d+:/;
/** A security scan commit, e.g. `Security scan 07.12: …` or `Security & performance scan …`. */
const SCAN_SUBJECT = /\bsecurity (?:(?:&|and) performance )?scan\b/i;

/**
 * Counts the releases since the last security scan (Roee's rule: a security and performance scan after every 5
 * builds), so `pnpm release:check` can say when the next one is due instead of someone counting by hand.
 *
 * @param subjects - Commit subjects, newest first (`git log --format=%s`). A release whose subject names the scan
 *   (`0.6.587: Security scan fixes`) counts as the scan.
 * @param every - How many releases may ship between scans (default 5).
 * @returns How many releases shipped since the last scan (all of them when none was found), and whether one is due.
 */
export function scanDue(subjects: readonly string[], every = 5): { releases: number; found: boolean; due: boolean } {
  let releases = 0;
  let found = false;
  for (const s of subjects) {
    if (SCAN_SUBJECT.test(s)) {
      found = true;
      break;
    }
    if (RELEASE_SUBJECT.test(s)) releases++;
  }
  return { releases, found, due: releases >= every };
}
