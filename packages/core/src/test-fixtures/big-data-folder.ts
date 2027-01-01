import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** How big the made-up data folder is. */
export interface BigFolderSize {
  chats: number;
  tasks: number;
  projects: number;
  /** Messages and events in each chat (a chat file is read whole when it is opened, so this sets its size). */
  chatLength: number;
}

/** A full made-up data folder, as a user with a year of use would have. */
export const BIG_FOLDER: BigFolderSize = { chats: 4000, tasks: 300, projects: 60, chatLength: 40 };

/**
 * Builds a data folder of hand-made files in a new temp folder: chats and projects under `library/`, the task inbox
 * in `task-inbox.json`. Only writes inside the new folder.
 *
 * @param size - How many of each (default {@link BIG_FOLDER}).
 * @returns The folder's path.
 */
export async function makeBigDataFolder(size: BigFolderSize = BIG_FOLDER): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "kesher-big-"));
  const library = join(root, "library");
  await mkdir(join(library, "conversations"), { recursive: true });
  await mkdir(join(library, "projects"), { recursive: true });
  const now = Date.now();
  const iso = (ago: number) => new Date(now - ago).toISOString();
  const projectIds = Array.from({ length: size.projects }, (_, i) => `p-${String(i).padStart(4, "0")}`);
  await Promise.all(
    projectIds.map((id, i) =>
      writeFile(join(library, "projects", `${id}.json`), JSON.stringify({ id, name: `פרויקט ${i}`, instructions: "x".repeat(400), createdAt: iso(i * 1000), updatedAt: iso(i * 1000) })),
    ),
  );
  for (let from = 0; from < size.chats; from += 200) {
    await Promise.all(
      Array.from({ length: Math.min(200, size.chats - from) }, (_, k) => {
        const i = from + k;
        const id = `c-${String(i).padStart(6, "0")}`;
        const messages = Array.from({ length: size.chatLength }, (_, m) => ({ role: m % 2 ? "assistant" : "user", content: `הודעה ${m} / message ${m} `.repeat(20) }));
        const events = Array.from({ length: size.chatLength }, (_, m) => ({ seq: m, type: m % 2 ? "text" : "user", text: `event ${m} `.repeat(20) }));
        const chat = {
          id,
          projectId: i % 3 === 0 ? projectIds[i % projectIds.length]! : null,
          title: `שיחה ${i} chat ${i}`,
          kind: i % 5 === 0 ? "code" : "chat",
          modelId: "fake-model",
          mode: "ask",
          ...(i % 50 === 0 ? { run: { at: iso(i * 1000) } } : {}),
          ...(i % 40 === 0 ? { archived: true } : {}),
          messages,
          events,
          createdAt: iso(i * 60_000 + 5000),
          updatedAt: iso(i * 60_000),
        };
        return writeFile(join(library, "conversations", `${id}.json`), JSON.stringify(chat));
      }),
    );
  }
  const statuses = ["done", "done", "failed", "waiting", "skipped", "running"];
  const tasks = Array.from({ length: size.tasks }, (_, i) => ({
    id: `c-20261201-${String(i).padStart(3, "0")}`,
    title: `משימה ${i} task ${i}`,
    goal: "goal text ".repeat(60),
    runBy: i % 2 ? "local" : "ghostcli",
    status: statuses[i % statuses.length],
    startedAt: now - (size.tasks - i) * 3_600_000,
    endedAt: now - (size.tasks - i) * 3_600_000 + 600_000,
    summary: "summary ".repeat(40),
    diff: "+line\n-line\n".repeat(200),
    checks: [{ name: "tests", ok: i % 7 !== 0 }, { name: "lint", ok: true }],
  }));
  await writeFile(join(root, "task-inbox.json"), JSON.stringify({ tasks, today: { date: "2026-12-01", used: 3 } }));
  return root;
}

/**
 * Makes slow fake outside programs: small scripts that only sleep, then exit with nothing. Put the folder first on
 * `PATH` (see {@link withFakePrograms}); no real program, model or game is ever started.
 *
 * @param seconds - How long each fake sleeps.
 * @returns The folder with the fakes.
 */
export async function makeFakePrograms(seconds = 2): Promise<string> {
  const bin = await mkdtemp(join(tmpdir(), "kesher-fakebin-"));
  const names = ["git", "nvidia-smi", "ollama", "claude", "codex", "wsl", "powershell", "pwsh"];
  for (const name of names) {
    if (process.platform === "win32") await writeFile(join(bin, `${name}.cmd`), `@echo off\r\nping -n ${seconds + 1} 127.0.0.1 >nul\r\nexit /b 1\r\n`);
    else await writeFile(join(bin, name), `#!/bin/sh\nsleep ${seconds}\nexit 1\n`, { mode: 0o755 });
  }
  return bin;
}

/**
 * Runs `run` with the fake programs first on `PATH`, then puts `PATH` back.
 *
 * @param bin - The folder from {@link makeFakePrograms}.
 * @param run - The work to do meanwhile.
 * @returns What `run` returns.
 */
export async function withFakePrograms<T>(bin: string, run: () => Promise<T>): Promise<T> {
  const key = Object.keys(process.env).find((k) => k.toLowerCase() === "path") ?? "PATH";
  const before = process.env[key];
  process.env[key] = `${bin}${process.platform === "win32" ? ";" : ":"}${before ?? ""}`;
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env[key];
    else process.env[key] = before;
  }
}
