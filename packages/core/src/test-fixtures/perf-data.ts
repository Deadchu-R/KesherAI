import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** How big the made-up data folder is. */
export interface PerfDataSize {
  chats: number;
  tasks: number;
  libraries: number;
}

/** The size the screen-route limit test uses: thousands of chats, 300 tasks, a large library. */
export const FULL_SIZE: PerfDataSize = { chats: 3000, tasks: 300, libraries: 200 };

/**
 * Writes a full made-up data folder (no real user data): chat files, the task inbox file and the installed libraries.
 *
 * @param root - An empty temp folder (the server's data folder).
 * @param size - How much to write.
 */
export async function writePerfData(root: string, size: PerfDataSize = FULL_SIZE): Promise<void> {
  const chats = join(root, "library", "conversations");
  await mkdir(chats, { recursive: true });
  const day = Date.parse("2026-06-01T00:00:00Z");
  for (let start = 0; start < size.chats; start += 200) {
    const batch: Array<Promise<void>> = [];
    for (let i = start; i < Math.min(size.chats, start + 200); i++) {
      const at = new Date(day + i * 60_000).toISOString();
      const messages = Array.from({ length: 6 }, (_, m) => ({ id: `m${i}-${m}`, role: m % 2 ? "assistant" : "user", content: `Made-up message ${m} of chat ${i}. `.repeat(8), createdAt: at }));
      const chat = { id: `c${i}`, projectId: null, title: `Made-up chat ${i}`, kind: "chat", modelId: "fake/model", mode: "ask", createdAt: at, updatedAt: at, messages, events: [] };
      batch.push(writeFile(join(chats, `c${i}.json`), JSON.stringify(chat)));
    }
    await Promise.all(batch);
  }
  const tasks = Array.from({ length: size.tasks }, (_, i) => ({ id: `t${i}`, title: `Made-up task ${i}`, status: i % 3 ? "waiting" : "done", runBy: "claude", goal: `Goal ${i}. `.repeat(20), category: "code" }));
  await writeFile(join(root, "task-inbox.json"), JSON.stringify({ tasks, today: { date: "", used: 0 } }));
  const libs = Array.from({ length: size.libraries }, (_, i) => ({ id: `custom-${i}`, name: `Made-up library ${i}`, version: "1", folders: [join(root, "libraries", `custom-${i}`)], files: 5000, bytes: 50_000_000, baseId: `kb-${i}`, installedAt: "2026-06-01T00:00:00Z" }));
  await mkdir(join(root, "libraries"), { recursive: true });
  await writeFile(join(root, "libraries", "installed.json"), JSON.stringify(libs));
}

/**
 * Writes fake outside programs: scripts that only sleep (a real program, model or game is never started), and returns
 * a PATH value that finds them first.
 *
 * @param dir - An empty temp folder for the scripts.
 * @param sleepMs - How long each one sleeps before it exits.
 * @param names - The program names to fake.
 * @returns The PATH to give the server's process.
 */
export async function writeSlowPrograms(dir: string, sleepMs: number, names = ["git", "gh", "claude", "codex", "gemini", "nvidia-smi", "ollama"]): Promise<string> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "sleep.mjs"), `setTimeout(() => process.exit(0), ${sleepMs});\n`);
  for (const name of names) {
    if (process.platform === "win32") await writeFile(join(dir, `${name}.cmd`), `@echo off\r\nnode "%~dp0sleep.mjs"\r\n`);
    else {
      await writeFile(join(dir, name), `#!/bin/sh\nexec node "$(dirname "$0")/sleep.mjs"\n`);
      await chmod(join(dir, name), 0o755);
    }
  }
  return `${dir}${process.platform === "win32" ? ";" : ":"}${process.env.PATH ?? ""}`;
}
