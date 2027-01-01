import { mkdir, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";

/** What {@link buildFullDataFolder} makes. */
export interface FullFolderSize {
  /** Chat files in `library/conversations`. */
  chats: number;
  /** Tasks in `task-inbox.json`. */
  tasks: number;
  /** Projects in `library/projects`. */
  projects: number;
}

/** The size the route-limit test uses: a heavy owner's folder. */
export const FULL_FOLDER: FullFolderSize = { chats: 3000, tasks: 300, projects: 200 };

/** Names of the outside programs the fake bin folder stands in for. */
export const FAKE_PROGRAMS = ["nvidia-smi", "wmic", "ollama", "adb"] as const;

/** Writes files in batches, so thousands of small files do not open at once. */
async function writeMany(files: Array<[string, string]>): Promise<void> {
  for (let i = 0; i < files.length; i += 100) {
    await Promise.all(files.slice(i, i + 100).map(([path, text]) => writeFile(path, text)));
  }
}

/**
 * Builds a full made-up data folder by hand (no server involved): chats with a few messages each, a task queue,
 * projects. Nothing here is a real person's data.
 *
 * @param root - The (temporary) data folder.
 * @param size - How much to make.
 */
export async function buildFullDataFolder(root: string, size: FullFolderSize = FULL_FOLDER): Promise<void> {
  const conversations = join(root, "library", "conversations");
  const projects = join(root, "library", "projects");
  await mkdir(conversations, { recursive: true });
  await mkdir(projects, { recursive: true });
  const base = Date.UTC(2026, 0, 1);
  const stamp = (i: number) => new Date(base + i * 60_000).toISOString();

  const chats: Array<[string, string]> = [];
  for (let i = 0; i < size.chats; i++) {
    const id = `fx-chat-${String(i).padStart(5, "0")}`;
    const messages = Array.from({ length: 6 }, (_, m) => ({ role: m % 2 === 0 ? "user" : "assistant", content: `made-up message ${m} of chat ${i}. ${"lorem ipsum ".repeat(20)}` }));
    const chat = {
      id,
      projectId: i % 5 === 0 ? `fx-project-${i % Math.max(1, size.projects)}` : null,
      title: `Made-up chat ${i}`,
      kind: i % 7 === 0 ? "code" : "chat",
      modelId: "fixture/m",
      mode: "ask",
      messages,
      events: [],
      createdAt: stamp(i),
      updatedAt: stamp(i + 1),
    };
    chats.push([join(conversations, `${id}.json`), JSON.stringify(chat)]);
  }
  await writeMany(chats);

  const projectFiles: Array<[string, string]> = [];
  for (let i = 0; i < size.projects; i++) {
    const id = `fx-project-${i}`;
    projectFiles.push([join(projects, `${id}.json`), JSON.stringify({ id, name: `Made-up project ${i}`, instructions: "", createdAt: stamp(i), updatedAt: stamp(i) })]);
  }
  await writeMany(projectFiles);

  const tasks = Array.from({ length: size.tasks }, (_, i) => ({
    id: `fx-20260101-${String(i).padStart(3, "0")}`,
    title: `Made-up task ${i}`,
    runBy: "local",
    status: i % 3 === 0 ? "done" : i % 3 === 1 ? "waiting" : "failed",
    startedAt: base + i * 1000,
    endedAt: base + i * 1000 + 500,
    summary: "made up ".repeat(30),
    checks: [{ name: "tests", ok: i % 2 === 0 }],
  }));
  await writeFile(join(root, "task-inbox.json"), JSON.stringify({ tasks }));
}

/**
 * Makes a folder of fake outside programs (each a tiny node script that sleeps, then prints nothing useful) and
 * returns a PATH that puts it first. The scripts are never real programs, models or games.
 *
 * @param binDir - An empty folder.
 * @param sleepMs - How long each fake program takes.
 * @returns The PATH value to give the server's process.
 */
export async function buildFakePrograms(binDir: string, sleepMs: number): Promise<string> {
  await mkdir(binDir, { recursive: true });
  const script = join(binDir, "sleeper.cjs");
  await writeFile(script, `setTimeout(() => process.exit(0), ${sleepMs});\n`);
  for (const name of FAKE_PROGRAMS) {
    await writeFile(join(binDir, `${name}.cmd`), `@echo off\r\n"${process.execPath}" "${script}"\r\n`);
    await writeFile(join(binDir, name), `#!/bin/sh\nexec "${process.execPath}" "${script}"\n`, { mode: 0o755 });
  }
  return `${binDir}${delimiter}${process.env.PATH ?? ""}`;
}
