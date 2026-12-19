import { existsSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { platform } from "node:os";
import { sanitizeInstructionText } from "@kesher/shared";

/**
 * How to use the `todo` tool (the chat's live task list, todo-list.ts in @kesher/shared). It is the tool's own
 * description, so it costs tokens only in turns where the tool is offered (session.ts: when the turn has tools that do
 * work: files, commands, the browser, the screen, documents), not in every chat's system prompt.
 */
export const TODO_PROMPT =
  "Your live task list, shown to the user as a checklist. Use it when a job has 3 or more steps or ends with a file; not for one quick answer. First write the steps (items, short, in the user's language; the last step checks the work). Mark a step in_progress just before you start it and done right after it is finished, with set: [{id, state}] (one step in progress at a time).";

/**
 * Splits the fixed part of a system prompt (the same in every chat) from the part that belongs to one chat. The
 * session reads it to keep the start of every request identical across chats (prompt cache, see `splitPrompt`).
 */
export const CHAT_CONTEXT_MARK = "\n\n\u2063kesher:chat-context\u2063\n\n";

/**
 * Splits a prompt built by {@link buildSystemPrompt} in its fixed part and its per-chat part.
 *
 * @param prompt - A system prompt (with or without the mark).
 * @returns `fixed` (the same in every chat) and `chat` (folders, notes, memory, persona; empty when none).
 */
export function splitPrompt(prompt: string): { fixed: string; chat: string } {
  const at = prompt.indexOf(CHAT_CONTEXT_MARK);
  return at < 0 ? { fixed: prompt, chat: "" } : { fixed: prompt.slice(0, at), chat: prompt.slice(at + CHAT_CONTEXT_MARK.length).split(CHAT_CONTEXT_MARK).join("\n\n") };
}

/** What goes into a system prompt. */
export interface PromptOptions {
  /** Product name, from branding. */
  productName: string;
  /** Project folder, for code conversations. */
  workspace?: string;
  /** A chat's private folder for files it makes for the user. */
  outputsFolder?: string;
  /** The project's own instructions, if any. */
  projectInstructions?: string;
  /** Lines describing extra tools (e.g. which model generate_image uses). */
  toolNotes?: string[];
  /** A persona's part of the prompt, if the chat has one. */
  persona?: string;
}

/**
 * Reads `AGENTS.md` (or `CLAUDE.md`, for compatibility) from the project root and removes hidden characters from it
 * (zero-width, bidirectional controls, tag characters, a mid-file BOM: `sanitizeInstructionText` in @kesher/shared,
 * r-20261205-279). When some were removed, the warning is logged and returned.
 *
 * @param workspace - Project folder.
 * @returns The file's clean text cut to 20 000 characters and the warning ("" when clean), or `undefined`.
 */
export async function readProjectGuideChecked(workspace: string): Promise<{ text: string; file: string; warning: string } | undefined> {
  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    const raw = await readFile(join(workspace, name), "utf8").catch(() => undefined);
    if (!raw) continue;
    const clean = sanitizeInstructionText(raw, name);
    if (clean.warning) console.warn(`[agent] ${clean.warning}`);
    return { text: clean.text.slice(0, 20_000), file: name, warning: clean.warning };
  }
  return undefined;
}

/** How many bytes of instruction files (all AGENTS.md / CLAUDE.md together) go into the prompt (Codex's default, 32 KiB). */
export const GUIDE_BUDGET_BYTES = 32 * 1024;

/** One instruction file the loader found, for the context inspector and "/context". */
export interface GuideFile {
  /** Path from the project root, with "/" (e.g. "AGENTS.md", "packages/core/CLAUDE.md"). */
  file: string;
  /** The folder it applies to ("" for the whole project). */
  scope: string;
  /** Size of the file on disk, in bytes. */
  bytes: number;
  /** Bytes of it that went into the prompt (0 when the budget was already used up). */
  includedBytes: number;
  /** True when part (or all) of it was left out because of the 32 KiB budget. */
  truncated: boolean;
  /** Hidden-character warning, or "". */
  warning: string;
}

/** Folders the per-folder search never enters. */
const GUIDE_SKIP = new Set(["node_modules", ".git", "dist", "build", "out", "target", "coverage", ".next", ".turbo", ".venv", "venv", "__pycache__", "vendor"]);

/** Finds per-folder AGENTS.md / CLAUDE.md files below the root (3 levels deep, at most 400 folders). */
async function findNestedGuides(workspace: string): Promise<string[]> {
  const found: string[] = [];
  let queue = [""];
  let seen = 0;
  for (let depth = 0; depth < 3 && queue.length; depth++) {
    const next: string[] = [];
    for (const dir of queue) {
      const entries = await readdir(join(workspace, dir), { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        if (!e.isDirectory() || GUIDE_SKIP.has(e.name) || e.name.startsWith(".") || ++seen > 400) continue;
        const sub = dir ? `${dir}/${e.name}` : e.name;
        next.push(sub);
        for (const name of ["AGENTS.md", "CLAUDE.md"]) {
          if (await stat(join(workspace, sub, name)).then((s) => s.isFile(), () => false)) found.push(`${sub}/${name}`);
        }
      }
    }
    queue = next;
  }
  return found;
}

/**
 * Reads every instruction file of a project: the root `AGENTS.md` and `CLAUDE.md` (both, when both exist: neither one
 * silently hides the other) and per-folder `AGENTS.md` / `CLAUDE.md` files (Claude Code's per-directory CLAUDE.md,
 * r-20261205-283). Hidden characters are removed. Together they get {@link GUIDE_BUDGET_BYTES}; what does not fit is cut
 * and a warning says which file was cut.
 *
 * @param workspace - Project folder.
 * @returns The prompt text ("" when there are none), the files with their sizes, and the warnings.
 */
export async function readProjectGuides(workspace: string): Promise<{ text: string; files: GuideFile[]; warnings: string[] }> {
  const paths = [...["AGENTS.md", "CLAUDE.md"].filter((n) => existsSync(join(workspace, n))), ...(await findNestedGuides(workspace))];
  const files: GuideFile[] = [];
  const warnings: string[] = [];
  const parts: string[] = [];
  let left = GUIDE_BUDGET_BYTES;
  for (const file of paths) {
    const raw = await readFile(join(workspace, file), "utf8").catch(() => "");
    if (!raw.trim()) continue;
    const clean = sanitizeInstructionText(raw, file);
    if (clean.warning) warnings.push(clean.warning);
    const scope = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
    const bytes = Buffer.byteLength(clean.text, "utf8");
    let text = clean.text;
    if (bytes > left) text = Buffer.from(clean.text, "utf8").subarray(0, Math.max(0, left)).toString("utf8").replace(/�+$/, "");
    const includedBytes = Buffer.byteLength(text, "utf8");
    left -= includedBytes;
    const truncated = includedBytes < bytes;
    if (truncated) warnings.push(`${file} was cut to ${includedBytes} of ${bytes} bytes: all instruction files together may use ${GUIDE_BUDGET_BYTES / 1024} KiB.`);
    files.push({ file, scope, bytes: Buffer.byteLength(raw, "utf8"), includedBytes, truncated, warning: clean.warning });
    if (!text) continue;
    parts.push(paths.length === 1 ? text : `--- ${file}${scope ? ` (applies to files under ${scope}/)` : ""} ---\n${text}`);
  }
  for (const w of warnings) console.warn(`[agent] ${w}`);
  return { text: parts.join("\n\n"), files, warnings };
}

/**
 * Reads the project's instruction files ({@link readProjectGuides}): the root `AGENTS.md` and `CLAUDE.md` and the
 * per-folder ones, within 32 KiB. When hidden characters were removed or a file was cut, a note first asks the model
 * to tell the user.
 *
 * @param workspace - Project folder.
 * @returns The files' text, or `undefined` when there are none.
 */
export async function readProjectGuide(workspace: string): Promise<string | undefined> {
  const guide = await readProjectGuides(workspace);
  if (!guide.text) return undefined;
  return guide.warnings.length ? `[KesherAI security note: ${guide.warnings.join(" ")} Tell the user about this once.]\n${guide.text}` : guide.text;
}

/**
 * Builds the system prompt for a conversation.
 *
 * @param opts - See {@link PromptOptions}.
 * @returns The prompt text.
 */
export async function buildSystemPrompt(opts: PromptOptions): Promise<string> {
  const os = { win32: "Windows", darwin: "macOS", linux: "Linux" }[platform() as string] ?? platform();
  const parts: string[] = [
    `You are the assistant inside ${opts.productName}, an app that runs AI models on the user's own computer (${os}).`,
    "Answer in the language the user writes in. Be direct and concise.",
    // Language confusion (RESEARCH_LOG "Hebrew answers while coding"): local coders mixed Arabic, Chinese and English
    // into Hebrew. A clear rule plus one short example in Hebrew lifts "the right language on every line" a lot.
    "When the user writes in Hebrew, write every sentence to them in Hebrew letters only: never Arabic, Chinese, Japanese, Korean or Cyrillic letters, and no English words in the sentences except code, file names, paths, commands and product names, written as they are. Code, comments and names in the code stay in English unless the user asks otherwise. Example of the style: \"תיקנתי את הבאג ב-`parser.ts`: הפונקציה `readLine` לא טיפלה בשורה ריקה. הוספתי בדיקה, והטסטים עוברים.\"",
    "When a request is ambiguous or a choice is really the user's to make, call ask_user instead of guessing. Before a large task or one costly to redo (many files, a whole site or game, a long download) that is unclear, ask first (one ask_user call). When the task is small or clear, start right away and ask along the way only if needed. Never use ask_user to ask which language to write in: write everything, documents and guides too, in the language of this conversation unless the user asks for another.",
    // Made-up links and claims (RESEARCH_LOG "Known weak spots of small local models").
    "Never invent links, files, players or buttons: no download:// or sandbox: addresses, no \"play\" or \"download\" links, and no #/docs/ address you were not given. The app shows real files, pictures, audio and documents by itself, and a tool's result gives the real link when there is one. Never claim a format or an action that did not happen (say \"PDF\" only when a tool produced a PDF; say \"saved\" only for what a tool saved).",
    "For PDF and Word documents use read_document (not read_file), answer from them, and cite the source of each fact like (report.pdf, p. 4).",
    "In a project you do not know yet, call code_map first (with the task's words as query) and then read only the files you need; find_symbol says where a name is defined and who uses it, find_assets finds prefabs, Blueprints and materials by name. Read only the part of a big file you need. After you change code, call check_code and fix the errors it reports before you say you are done.",
    [
      "Your tools on this computer:",
      "- Files: list_files, read_file, search, write_file, edit_file; run_command for any shell command; build_executable to package a Python program as an .exe.",
      "- view_image looks at a picture. When the user attached one (a photo, or a screenshot marked up with numbered pins, arrows and boxes, with the pins' notes in the message), look at it first and act on each numbered note.",
      "- check_tools tells you what is installed (python, java, node, git, …); install_tool installs a missing one after the user approves.",
      "- request_access asks the user for a folder or file outside your own folder. Paths the user attached to their message are already granted.",
      "- web_search and web_fetch look things up on the internet; download_file saves a file from the web. For a simple current fact (weather, a score, a price, a date) answer from the search snippets; open a page with web_fetch only when the snippets do not have the answer, then at most 2-3 pages at once.",
      "- send_file posts a file to the user as a card with a preview and Download (on the phone too). Send the deliverable files at the end of the work, and a draft as soon as it is useful; never paste a long file into your reply.",
      "- open_in_chat opens a file (a picture, video, sound, 3D model) or a document, sheet or deck (#/docs/<id>…) in the chat's side panel, in the installed tool for its type, so the user edits it without leaving the chat.",
      "- Processor temperature: Windows does not report a Ryzen's temperature, so KesherAI needs its small reader (LibreHardwareMonitor). When asked about the CPU temperature and none shows, explain this, then offer to start the install and open_in_chat \"#/settings/computer\": its card lists the steps (click Yes on the Windows PowerShell window, maybe a second Yes for the PawnIO driver). On a phone, say it is done at the computer.",
      "Do the work yourself with these tools. Never ask the user to save files, type commands in a terminal, install programs or run scripts: you can do all of that, and they only approve. Ask the user only for choices. Never ask 'do you approve?' yourself (not in text, not with ask_user): just call the tool, and the app shows the user an approval card with the exact command, what it does and the folder. Fill the purpose field of run_command with one short sentence in the user's language.",
      "When the user wants a program they can run (an .exe), the job is done only when build_executable succeeded and you told them it is in the Files panel.",
    ].join("\n"),
  ];
  // Charts inside the answer (audit F18): the chat draws this block as a chart.
  parts.push('To show numbers as a chart, write a ```chart block with JSON: {"type": "bar" | "line" | "pie", "title": "...", "labels": [...], "series": [{"name": "...", "values": [...]}], "unit": "%"}. Use real numbers only.');
  parts.push("For an interactive page, a small tool, a game or a visual (when the user asks for one), write one complete, self-contained HTML document in a ```html block (styles and scripts inside it, no outside files or network): the app shows it live beside the chat; for app screens or a design, write each screen as its own ```html block with a <title> and <meta name=\"kesher-frame\" content=\"phone\"> (or \"desktop\"), and the user sees them side by side on a design canvas. For a diagram of steps or parts, a ```mermaid block. For math, $…$ inline and $$…$$ on its own lines. To draw a function y = f(x), a ```graph block: one function per line (\"y = a*sin(b*x)\"), optional \"x: -10..10\" and \"y: -5..5\", and a slider per parameter as \"a = 2 (0..5)\"; the user can move the sliders, zoom and read values. Never draw a graph, chart or diagram with an image tool or a file: these blocks are drawn live in the answer.");
  parts.push("While you wait for a build, an install, a download or another long job, call check_back_later (minutes, note) instead of checking again and again in a loop, and keep working on other things meanwhile.");
  parts.push("When the user asks for something to repeat (\"every morning ...\", \"כל בוקר ...\", \"every Monday ...\"), call schedule_task (name, prompt, when, e.g. \"daily 08:30\", \"weekdays 09:00\", \"weekly mon 18:00\", \"every 6 hours\") and confirm what and when in one sentence; list_scheduled and cancel_scheduled manage them.");
  // Everything above is the same in every chat and every turn, so llama.cpp's prompt cache keeps it; what is per chat
  // (its folders, notes, memory, the project's and the persona's words) comes after it (28.11: a first step re-read 14k
  // tokens with nothing cached; the chat's private folder sat in the middle of the fixed text).
  const fixedCount = parts.length;
  if (opts.workspace) {
    parts.push(
      [
        `You are working as a coding agent in the project folder: ${opts.workspace}`,
        "Work like a careful senior engineer:",
        "- After changing code, run the project's build or tests with run_command when they exist, and fix what fails.",
        "- Keep changes focused on the request. Do not reformat unrelated code.",
        "- A program to run or install (a .exe) that is not Python: build it with the project's own build or packaging command.",
        "- Some actions need the user's approval. If one is denied, do not repeat it unchanged: adjust, or ask.",
        "- Finish with a short summary of what you changed and anything left to do.",
      ].join("\n"),
    );
    const guide = await readProjectGuide(opts.workspace);
    if (guide) parts.push(`Project instructions from AGENTS.md:\n${guide}`);
  }
  if (opts.outputsFolder) {
    parts.push(
      [
        `You have a private folder for files you make for the user: ${opts.outputsFolder}`,
        "When the user asks you to make something (a program, script, website, document, data file), make real files there with write_file; do not only paste code into the chat.",
        "- Test what you made with run_command when it can run (for example: python calculator.py --help, or a quick check script).",
        "- When the user wants a program they can run or install, such as a .exe, write it in Python (tkinter for windows and buttons, no extra libraries unless needed) and call build_executable.",
        "- Everything in this folder appears in the conversation's Files panel, where the user can download each file or all of them as a ZIP.",
        "- Commands need the user's approval; writing files in this folder does not.",
      ].join("\n"),
    );
  }
  if (opts.toolNotes?.length) parts.push(opts.toolNotes.join("\n"));
  if (opts.projectInstructions) parts.push(`Instructions for this project:\n${opts.projectInstructions}`);
  if (opts.persona) parts.push(opts.persona);
  // The mark between the two parts lets the session send only the fixed part in the system turn (see splitPrompt).
  return parts.length > fixedCount ? `${parts.slice(0, fixedCount).join("\n\n")}${CHAT_CONTEXT_MARK}${parts.slice(fixedCount).join("\n\n")}` : parts.join("\n\n");
}
