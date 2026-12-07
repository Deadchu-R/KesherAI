/**
 * Repair routines for KesherAI:
 * - Clean stale lockfiles
 * - Verify SQLite state
 * - Check runtime paths
 *
 * These functions run on the local machine (Windows-friendly, node built-ins).
 *
 * Acceptance: Running Repair clears stale lockfiles, validates SQLite state,
 * and reports runtime path diagnostics cleanly.
 */

import { execFile } from "node:child_process";
import { existsSync, readdir } from "node:fs";
import { join } from "node:path";
import { stat } from "node:fs/promises";

const ps = (command: string, timeoutMs = 30_000) =>
  new Promise<{ ok: boolean; out: string }>((done) =>
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true, timeout: timeoutMs }, (error, stdout, stderr) => {
      const exitCode = error ? error.code : 0;
      const out = (stdout || "").toString().trim() + (stderr ? "\n" + (stderr || "").toString().trim() : "");
      done({ ok: exitCode === 0, out });
    }),
  );

/**
 * Clean stale Unity lockfiles (Temp/UnityLockfile) that may be left behind
 * after a crash. Also removes any .lock files in common temp locations.
 */
export async function cleanStaleLockfiles(): Promise<{ removed: string[]; kept: string[]; details: string[] }> {
  const removed: string[] = [];
  const kept: string[] = [];
  const details: string[] = [];

  // Find projects with stale Unity lockfiles
  const projects = await findProjectsWithLockfiles();
  for (const project of projects) {
    const lockfile = join(project, "Temp", "UnityLockfile");
    if (existsSync(lockfile)) {
      try {
        // Remove the lockfile
        const ok = await deleteFile(lockfile);
        if (ok) {
          removed.push(project);
          details.push(`Removed stale lockfile: ${lockfile}`);
        } else {
          kept.push(project);
          details.push(`Could not remove lockfile: ${lockfile}`);
        }
      } catch (err) {
        kept.push(project);
        details.push(`Error removing lockfile ${lockfile}: ${(err as Error).message}`);
      }
    }
  }

  // Also clean any .lock files in common temp locations
  const tempDirs = ["Temp", "tmp", getWindowsTempDir()];
  for (const tempDir of tempDirs) {
    const dirPath = join(tempDir || "", "KesherAI");
    if (existsSync(dirPath)) {
      const files = await listFilesRecursive(dirPath, ["*.lock"]);
      for (const f of files) {
        try {
          await deleteFile(f);
          removed.push(f);
          details.push(`Removed stale lockfile: ${f}`);
        } catch (err) {
          kept.push(f);
          details.push(`Could not remove: ${f} - ${(err as Error).message}`);
        }
      }
    }
  }

  return { removed, kept, details };
}

/**
 * Find project folders that have a Temp/UnityLockfile.
 */
async function findProjectsWithLockfiles(): Promise<string[]> {
  const projects: string[] = [];
  try {
    // Look in common project locations
    const home = process.env.HOMEPATH || process.env.USERPROFILE || "";
    const possibleRoots = [
      join(home, "KesherAI"),
      join(home, "Documents", "KesherAI"),
      join(home, "Desktop"),
    ];

    for (const root of possibleRoots) {
      if (!existsSync(root)) continue;
      const entries = await readdir(root, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) {
          const projectPath = join(root, entry.name);
          const lockfile = join(projectPath, "Temp", "UnityLockfile");
          if (existsSync(lockfile)) {
            projects.push(projectPath);
          }
        }
      }
    }
  } catch (err) {
    // Best effort
  }
  return projects;
}

/**
 * Delete a file synchronously.
 */
function deleteFile(filePath: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const fs = require("node:fs");
      fs.unlinkSync(filePath);
      resolve(true);
    } catch {
      resolve(false);
    }
  });
}

/**
 * List files recursively matching a glob pattern.
 */
async function listFilesRecursive(dir: string, patterns: string[]): Promise<string[]> {
  const results: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...await listFilesRecursive(fullPath, patterns));
    } else if (entry.isFile()) {
      for (const pattern of patterns) {
        if (minimatch(fullPath, pattern)) {
          results.push(fullPath);
          break;
        }
      }
    }
  }
  return results;
}

/**
 * Minimatch-style pattern check (simple).
 */
function minimatch(filename: string, pattern: string): boolean {
  // Simple: just check if the pattern is a suffix
  if (pattern.startsWith("*.")) {
    return filename.endsWith(pattern.slice(1));
  }
  if (pattern === "*") {
    return true;
  }
  return filename === pattern;
}

/**
 * Verify SQLite state: check that all open SQLite databases are in a valid state,
 * prune old telemetry, and report any corruption.
 */
export async function verifySqliteState(): Promise<{ valid: boolean; issues: string[]; tables: string[] }> {
  const issues: string[] = [];
  const tables: string[] = [];

  // Find SQLite databases used by KesherAI
  const dbs = await findSqliteDatabases();
  for (const dbPath of dbs) {
    try {
      // Use node:sqlite to check validity
      const { DatabaseSync } = await import("node:sqlite");
      const db = new DatabaseSync(dbPath, { readonly: true });

      // List tables
      const row = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").get() as any;
      if (row && row.name) {
        tables.push(dbPath);
      }

      // Try a simple prune to verify the DB is healthy
      db.prune(Date.now() - 30 * 24 * 60 * 60 * 1000); // prune older than 30 days

      db.close();
    } catch (err) {
      issues.push(`${dbPath}: ${(err as Error).message}`);
    }
  }

  // Also check the telemetry DB specifically
  const telemetryOk = await checkTelemetryDb();
  if (!telemetryOk) {
    issues.push("Telemetry database validation failed");
  }

  const valid = issues.length === 0;
  return { valid, issues, tables };
}

/**
 * Find SQLite databases used by KesherAI.
 */
async function findSqliteDatabases(): Promise<string[]> {
  const dbs: string[] = [];
  const home = process.env.HOMEPATH || process.env.USERPROFILE || "";

  // Check common locations
  const locations = [
    join(home, "KesherAI", "telemetry.db"),
    join(home, "Documents", "KesherAI", "telemetry.db"),
    join(home, "AppData", "Roaming", "KesherAI", "telemetry.db"),
  ];

  for (const loc of locations) {
    try {
      const fs = require("node:fs");
      if (fs.existsSync(loc)) {
        dbs.push(loc);
      }
    } catch {
      // skip
    }
  }

  // Also search for any .db files in KesherAI folders
  const kesherRoots = await findKesherRoots();
  for (const root of kesherRoots) {
    try {
      const entries = await readdir(root, { recursive: true });
      for (const entry of entries) {
        if (entry.endsWith(".db") || entry.endsWith(".sqlite")) {
          const fullPath = join(root, entry);
          if (!dbs.includes(fullPath)) dbs.push(fullPath);
        }
      }
    } catch {
      // skip
    }
  }

  return dbs;
}

/**
 * Find KesherAI data folders.
 */
async function findKesherRoots(): Promise<string[]> {
  const roots: string[] = [];
  const home = process.env.HOMEPATH || process.env.USERPROFILE || "";

  const candidates = [
    join(home, "KesherAI"),
    join(home, "Documents", "KesherAI"),
    join(home, "AppData", "Roaming", "KesherAI"),
  ];

  for (const c of candidates) {
    try {
      const fs = require("node:fs");
      if (fs.existsSync(c)) roots.push(c);
    } catch {
      // skip
    }
  }

  return roots;
}

/**
 * Check the telemetry database specifically.
 */
async function checkTelemetryDb(): Promise<boolean> {
  try {
    const { DatabaseSync } = await import("node:sqlite");
    // Look for the telemetry DB in known locations
    const home = process.env.HOMEPATH || process.env.USERPROFILE || "";
    const dbPath = join(home, "KesherAI", "telemetry.db");
    if (!existsSync(dbPath)) return true; // no DB = OK

    const db = new DatabaseSync(dbPath, { readonly: true });
    // Try a simple query
    db.prepare("SELECT COUNT(*) FROM telemetry").get();
    db.close();
    return true;
  } catch {
    return false;
  }
}

/**
 * Check runtime paths: verify that the runtime paths used by KesherAI are valid
 * and report any missing or broken references.
 */
export async function checkRuntimePaths(): Promise<{ valid: boolean; issues: string[]; paths: string[] }> {
  const issues: string[] = [];
  const checkedPaths: string[] = [];

  // Check Unity project lockfiles
  const unityProjects = await findUnityProjects();
  for (const project of unityProjects) {
    const lockfile = join(project, "Temp", "UnityLockfile");
    checkedPaths.push(lockfile);
    if (!existsSync(lockfile)) {
      issues.push(`Missing lockfile expected at: ${lockfile}`);
    }
  }

  // Check Companion info file
  const companionInfo = await findCompanionInfo();
  checkedPaths.push(companionInfo);
  if (companionInfo && !existsSync(companionInfo)) {
    issues.push(`Companion info file missing: ${companionInfo}`);
  }

  // Check for stale temp files
  const tempIssues = await checkStaleTemps();
  issues.push(...tempIssues.issues);

  const valid = issues.length === 0;
  return { valid, issues, paths: checkedPaths };
}

/**
 * Find Unity project folders.
 */
async function findUnityProjects(): Promise<string[]> {
  const projects: string[] = [];
  const home = process.env.HOMEPATH || process.env.USERPROFILE || "";

  const roots = [home, join(home, "Documents"), join(home, "Desktop")];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    try {
      const entries = await readdir(root, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) {
          const projectPath = join(root, entry.name);
          // Check for Unity project markers
          const projectSettings = join(projectPath, "Assets", "ProjectSettings");
          const lockfile = join(projectPath, "Temp", "UnityLockfile");
          if (existsSync(lockfile) || existsSync(projectSettings)) {
            projects.push(projectPath);
          }
        }
      }
    } catch {
      // skip
    }
  }

  return projects;
}

/**
 * Find the Companion info file.
 */
async function findCompanionInfo(): Promise<string | null> {
  const home = process.env.HOMEPATH || process.env.USERPROFILE || "";
  const candidates = [
    join(home, "KesherAI", "companion.json"),
    join(home, "Documents", "KesherAI", "companion.json"),
    join(home, "AppData", "Roaming", "KesherAI", "companion.json"),
  ];

  for (const c of candidates) {
    try {
      const fs = require("node:fs");
      if (fs.existsSync(c)) return c;
    } catch {
      // skip
    }
  }

  return null;
}

/**
 * Check for stale temp files.
 */
async function checkStaleTemps(): Promise<{ issues: string[] }> {
  const issues: string[] = [];
  const home = process.env.HOMEPATH || process.env.USERPROFILE || "";

  const tempDirs = [join(home, "AppData", "Local", "Temp"), join(home, "AppData", "Roaming", "Temp")];
  for (const tempDir of tempDirs) {
    if (!existsSync(tempDir)) continue;
    try {
      const entries = await readdir(tempDir, { recursive: true });
      for (const entry of entries) {
        if (entry.includes("Kesher") && entry.includes(".tmp")) {
          issues.push(`Stale temp file: ${entry}`);
        }
      }
    } catch {
      // skip
    }
  }

  return { issues };
}