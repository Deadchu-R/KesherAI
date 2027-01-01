import { looksLikeGarbage, trimLoops } from "./lang-detect.js";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { OwnedFile } from "./owned-file.js";
import { audioUntil, type AudioPolicy, type IdeaAudio } from "./ideas-audio.js";
import { dirname, join } from "node:path";
import { CHALLENGE_PROMPT, CREATIVE_PROMPT, IDEAS_PROMPT, SUMMARY_PROMPT, TRIED_PROMPT, fallbackDirections, splitTranscript, cleanIdeas, editIdea, ideaNote, ideaQuery, ideaTask, jsonIn, mergeIdeas, mostlyHebrew, researchPrompt, sessionMatches, splitIdea, peekIdeas, isKept, type Idea, type IdeaFound, type IdeaProgress, type IdeaSession } from "@kesher/shared";

/** What the ideas need from the rest of KesherAI (fakes in the tests). */
export interface IdeasDeps {
  /** The chat model: a system and a user message in, its text out (`onText` gets each piece as it is written; `strong` asks for a stronger model when there is one). */
  ask: (system: string, user: string, signal?: AbortSignal, onText?: (delta: string) => void, strong?: boolean) => Promise<string>;
  /** A recording's speech as text. */
  /**
   * Speech to text. `lang` is the recording app's language (he, en), used when the speech language is auto;
   * `language` is a language she chose for "Transcribe again as …" (a code, or `auto` to detect from "my languages"),
   * which is used instead of the speech setting.
   */
  transcribe: (file: string, lang?: string, language?: string) => Promise<string | { text: string; language?: string }>;
  /** Where recordings are kept for "Transcribe again" (left out: they are deleted once read, as before). */
  audio?: IdeaAudio;
  /** The retention settings (read each time, so a change in Settings applies at once). */
  audioPolicy?: () => AudioPolicy;
  /**
   * The sessions of `dir` read by kesherd (no transcripts; ideas with only their title and verdict), only those that
   * match `q` when it is given, or undefined to read them here.
   */
  rows?: (dir: string, q: string) => Promise<IdeaSession[] | undefined>;
  /** Her project names. */
  projects: () => string[];
  /** Her past chats that match some words (incognito ones left out). */
  search: (query: string) => Promise<Array<{ id: string; title: string; snippet: string; score: number }>>;
  /** Starts a research chat (web on) with a first message; its id. */
  startResearch: (title: string, text: string) => Promise<string>;
  /** Waits until that chat is done (or a while); "done" or "error". */
  settle: (conversationId: string) => Promise<"done" | "error">;
  /** Saves a Markdown note where Knowledge reads it; the note's file name. */
  saveNote: (title: string, markdown: string) => Promise<string>;
  /** Adds a task to the task inbox; its id. */
  addTask: (task: { title: string; goal: string; acceptance?: string }) => Promise<string>;
}

/** Ideas, tasks and questions in a finished list (the same counts `peekIdeas` gives while it is written). */
function countIdeas(ideas: Idea[]): IdeaFound {
  const n = (k: string) => ideas.filter((i) => (i.kind ?? "idea") === k).length;
  const last = ideas[ideas.length - 1]?.title;
  return { ideas: n("idea"), tasks: n("task"), questions: n("question"), ...(last ? { last } : {}) };
}

const SID = /^[\w-]{1,64}$/;

/**
 * "Open mind" sessions (design IdeaSession), one JSON file each in `dir`. A recording is turned into ideas in the
 * background: transcribed, the ideas pulled out and sorted by the chat model, then each checked against her past
 * chats ("tried before"). Research runs as ordinary chats with the web, one at a time when she asks for all.
 */
export class Ideas {
  private running = new Set<string>();
  /** Live progress of the analyses under way (memory only: a restart ends them anyway). */
  private live = new Map<string, IdeaProgress>();
  /** How many seconds reading one second of speech took last time (a guess for the first time: 0.25). */
  private speed = 0.25;
  private kesherd?: () => KesherdPortOptions | undefined;
  /** Saves and deletes, in the order they were asked. */
  private writes: Promise<unknown> = Promise.resolve();

  /**
   * @param dir - Where sessions are kept.
   * @param deps - Model, speech, projects, chat search and research chats.
   */
  constructor(
    private readonly dir: string,
    private readonly deps: IdeasDeps,
  ) {}

  /**
   * With `kesherd.enabled` on and kesherd running, kesherd writes the session files (docs/KESHERD.md, "D2").
   *
   * @param kesherd - Whether and where kesherd runs, asked at each write. Only for the data folder's `ideas`.
   */
  useKesherd(kesherd: () => KesherdPortOptions | undefined): void {
    this.kesherd = kesherd;
  }

  /** One session's file as a store kesherd can own. */
  private owned(id: string): OwnedFile {
    return new OwnedFile(this.file(id), `idea/${id}`, this.kesherd, dirname(this.dir));
  }

  private inTurn(run: () => Promise<void>): Promise<void> {
    const next = this.writes.then(run);
    this.writes = next.catch(() => undefined);
    return next;
  }

  private file(id: string): string {
    if (!SID.test(id)) throw Object.assign(new Error("No such session."), { statusCode: 404 });
    return join(this.dir, `${id}.json`);
  }

  /**
   * Her sessions, newest first, without transcripts; each with its first idea titles for the list.
   *
   * @param q - Only sessions whose transcript or ideas have every word of this (empty: all).
   */
  async list(q = ""): Promise<Array<Omit<IdeaSession, "transcript" | "ideas"> & { count: number; good: number; titles: string[] }>> {
    await mkdir(this.dir, { recursive: true });
    const out = [];
    // Rows of kesherd have no transcripts: it has already searched them.
    const rows = await this.deps.rows?.(this.dir, q);
    const names = rows ? [] : (await readdir(this.dir)).filter((n) => n.endsWith(".json"));
    for (const row of rows ?? names) {
      const s = await (typeof row === "string" ? this.get(row.slice(0, -5)) : this.current(row)).catch(() => undefined);
      if (!s || (!rows && !sessionMatches(s, q))) continue;
      const { transcript: _t, ideas, ...rest } = s;
      out.push({ ...rest, count: ideas.length, good: ideas.filter((i) => i.verdict === "good").length, titles: ideas.slice(0, 3).map((i) => i.title) });
    }
    return out.sort((a, b) => b.t - a.t);
  }

  /** One session, with its ideas. */
  async get(id: string): Promise<IdeaSession> {
    const raw = await readFile(this.file(id), "utf8").catch(() => {
      throw Object.assign(new Error("No such session."), { statusCode: 404 });
    });
    return this.current(JSON.parse(raw) as IdeaSession, id);
  }

  /** A saved session with what only memory and the recordings know. */
  private async current(s: IdeaSession, id = s.id): Promise<IdeaSession> {
    const progress = this.live.get(id);
    if (progress && (s.status === "transcribing" || s.status === "sorting")) s.progress = { ...progress, now: Date.now() };
    const kept = await this.deps.audio?.find(id);
    if (kept) {
      const until = this.deps.audioPolicy ? audioUntil(this.deps.audioPolicy(), kept.t) : undefined;
      s.recording = { bytes: kept.bytes, ...(until ? { until } : {}) };
    }
    return s;
  }

  /** Changes the live progress of a session (and starts a new stage's clock when the stage changes). */
  private mark(id: string, p: Partial<IdeaProgress> & { stage: IdeaProgress["stage"] }): void {
    const old = this.live.get(id);
    const now = Date.now();
    this.live.set(id, { startedAt: old?.startedAt ?? now, ...old, ...p, stageAt: old?.stage === p.stage ? old.stageAt : now });
  }

  private async save(s: IdeaSession): Promise<void> {
    const { progress: _live, recording: _rec, ...onDisk } = s;
    // The text is taken now: the caller may change `s` while an earlier save is still writing.
    const text = JSON.stringify(onDisk, null, 1);
    await this.inTurn(() => this.owned(s.id).update(() => ({ text, result: undefined })));
  }

  /** Deletes a session (its research chats stay). */
  async remove(id: string): Promise<void> {
    await this.inTurn(() => this.owned(id).remove());
    await this.deps.audio?.remove(id);
  }

  /**
   * "Delete recording": the audio kept for "Transcribe again" goes; the transcript and ideas stay.
   *
   * @param id - The session.
   */
  async removeRecording(id: string): Promise<IdeaSession> {
    const s = await this.get(id);
    if (s.status === "transcribing") throw Object.assign(new Error("It is being transcribed now."), { statusCode: 409 });
    await this.deps.audio?.remove(id);
    return this.get(id);
  }

  /**
   * Deletes the recordings the retention settings no longer allow (older than the days, over the size cap, of
   * deleted sessions, or all of them when not kept). Called at start and when the settings change.
   */
  async cleanupAudio(): Promise<void> {
    if (!this.deps.audio || !this.deps.audioPolicy) return;
    await mkdir(this.dir, { recursive: true });
    const ids = new Set((await readdir(this.dir)).filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -5)));
    // A session that is being transcribed still needs its file.
    for (const id of this.live.keys()) ids.add(id);
    await this.deps.audio.cleanup(this.deps.audioPolicy(), ids);
  }

  /**
   * A new session from a recording (the file is deleted once read) or from text she typed; sorted in the background.
   *
   * @param p - The recording's path, or text; and how long it was.
   */
  async start(p: { file?: string; text?: string; seconds?: number; lang?: string; incognito?: boolean }): Promise<IdeaSession> {
    const s: IdeaSession = { id: randomUUID(), t: Date.now(), seconds: Math.max(0, Math.round(Number(p.seconds) || 0)), status: p.file ? "transcribing" : "sorting", ideas: [], ...(p.text ? { transcript: p.text.slice(0, 400_000) } : {}), ...(p.incognito ? { incognito: true } : {}) };
    await this.save(s);
    // The recording is kept for "Transcribe again" unless she turned that off or this was incognito (never kept).
    const keep = !!p.file && !p.incognito && !!this.deps.audio && (this.deps.audioPolicy?.().mode ?? "off") !== "off";
    const file = keep && p.file ? await this.deps.audio!.adopt(s.id, p.file).catch(() => p.file) : p.file;
    void this.process(s.id, file, undefined, p.lang, { keepAudio: keep && file !== p.file }).catch(() => undefined);
    return s;
  }

  /**
   * "Analyse again": one level deeper than the last time (2 creative, 3 small parts with a stronger model, 4+ the
   * model challenges the earlier result). The ideas found before are kept; only new ones are added. Runs in the
   * background like the first pass, with the same live progress.
   *
   * @param id - The session.
   * @returns The session, now being analysed.
   */
  async deeper(id: string): Promise<IdeaSession> {
    const s = await this.get(id);
    if (s.status === "transcribing" || s.status === "sorting") throw Object.assign(new Error("It is still being analysed."), { statusCode: 409 });
    if (!s.transcript?.trim()) throw Object.assign(new Error("There is no transcript to read again."), { statusCode: 400 });
    const level = (s.depth ?? 1) + 1;
    const next: IdeaSession = { ...s, status: "sorting" };
    delete next.error;
    delete next.deeperError;
    await this.save(next);
    void this.process(id, undefined, level).catch(() => undefined);
    return { ...next, progress: { stage: "splitting", startedAt: Date.now(), stageAt: Date.now(), now: Date.now(), level } };
  }

  /**
   * "Transcribe again as …": the kept recording is read again in the language she chose, the transcript is replaced and
   * the analysis runs again. Ideas she edited or sent onward stay; the others are replaced by the new ones. When it
   * fails, the earlier transcript and ideas are put back. Runs in the background with the same live progress.
   *
   * @param id - The session.
   * @param language - A language code (`he`, `en`, …) or `auto` (detect from "my languages").
   * @returns The session, now being transcribed.
   */
  async retranscribe(id: string, language: string): Promise<IdeaSession> {
    if (!/^(auto|[a-z]{2,3})$/.test(language)) throw Object.assign(new Error("Unknown language."), { statusCode: 400 });
    const s = await this.get(id);
    if (s.status === "transcribing" || s.status === "sorting") throw Object.assign(new Error("It is still being analysed."), { statusCode: 409 });
    const kept = s.incognito ? undefined : await this.deps.audio?.find(id);
    if (!kept) throw Object.assign(new Error("The recording is no longer on this computer, so it cannot be transcribed again."), { statusCode: 404 });
    const { recording: _r, progress: _p, ...snapshot } = s;
    const next: IdeaSession = { ...snapshot, status: "transcribing" };
    delete next.error;
    delete next.deeperError;
    delete next.redoError;
    await this.save(next);
    void this.process(id, kept.path, 1, undefined, { keepAudio: true, redo: { language, snapshot, keep: s.ideas.filter(isKept) } }).catch(() => undefined);
    return { ...next, progress: { stage: "transcribing", startedAt: Date.now(), stageAt: Date.now(), now: Date.now(), level: 1, ...(s.seconds ? { audioSeconds: s.seconds, expectedSeconds: Math.max(5, Math.round(s.seconds * this.speed)) } : {}) } };
  }

  /**
   * "Start over": the ideas found so far are dropped and the transcript is read again from level 1, in the
   * transcript's own language (Hebrew when it is mostly Hebrew).
   *
   * @param id - The session.
   * @returns The session, now being analysed.
   */
  async reset(id: string): Promise<IdeaSession> {
    const s = await this.get(id);
    if (s.status === "transcribing" || s.status === "sorting") throw Object.assign(new Error("It is still being analysed."), { statusCode: 409 });
    if (!s.transcript?.trim()) throw Object.assign(new Error("There is no transcript to read again."), { statusCode: 400 });
    const cleaned = trimLoops(s.transcript);
    const looped = cleaned !== s.transcript;
    if (looped) s.transcript = cleaned;
    if ((looped && cleaned.split(" ").length < 8) || looksLikeGarbage(cleaned)) {
      // A looping transcript ("Gracias. Gracias. …") was silence or noise: nothing to analyse.
      const empty: IdeaSession = { ...s, status: "error", ideas: [], error: "No speech was found in the recording." };
      for (const k of ["deeperError", "depth", "summary"] as const) delete (empty as Partial<IdeaSession>)[k];
      await this.save(empty);
      return empty;
    }
    const next: IdeaSession = { ...s, status: "sorting", ideas: [] };
    for (const k of ["error", "deeperError", "depth", "summary"] as const) delete (next as Partial<IdeaSession>)[k];
    await this.save(next);
    void this.process(id).catch(() => undefined);
    return { ...next, progress: { stage: "splitting", startedAt: Date.now(), stageAt: Date.now(), now: Date.now(), level: 1 } };
  }

  /**
   * Runs a session: transcribe, pull out and sort, check "tried before". Errors are kept on the session.
   *
   * @param id - The session.
   * @param file - The recording to transcribe (unless `opts.keepAudio`: deleted when transcription fails or once the
   *   transcript is saved; a failed save leaves it).
   * @param level - The depth of the analysis (1 the first pass).
   * @param lang - The recording app's language.
   * @param opts - `keepAudio`: leave the file in the store; `redo`: a new transcription of a finished session, with
   *   the language chosen (`language`) and the session as it was (`snapshot`, put back when this fails) and the
   *   ideas she worked on (`keep`, which stay).
   */
  async process(id: string, file?: string, level = 1, lang?: string, opts: { keepAudio?: boolean; redo?: { language: string; snapshot: IdeaSession; keep: Idea[] } } = {}): Promise<IdeaSession> {
    let s = await this.get(id);
    const before = opts.redo ? opts.redo.keep : level > 1 ? s.ideas : [];
    this.live.set(id, { stage: file ? "transcribing" : "splitting", startedAt: Date.now(), stageAt: Date.now(), level });
    try {
      if (file) {
        const audio = s.seconds;
        this.mark(id, { stage: "transcribing", ...(audio ? { audioSeconds: audio, expectedSeconds: Math.max(5, Math.round(audio * this.speed)) } : {}) });
        const began = Date.now();
        // A recording that is not kept goes when there is nothing to save, or once its transcript is saved: never before.
        const drop = async () => (opts.keepAudio ? undefined : rm(file, { force: true }));
        const dropAndThrow = async (e: unknown): Promise<never> => {
          await drop();
          throw e;
        };
        const heard = await this.deps.transcribe(file, lang, opts.redo?.language).catch(dropAndThrow);
        const text = typeof heard === "string" ? heard : heard.text;
        // Remember how fast this computer reads speech, for the next guess.
        if (audio >= 30) this.speed = Math.min(2, Math.max(0.02, (Date.now() - began) / 1000 / audio));
        // The session may have been deleted meanwhile: its recording goes too.
        const now = await this.get(id).catch(dropAndThrow);
        s = { ...now, transcript: text.slice(0, 400_000), status: "sorting", ...(typeof heard === "object" && heard.language ? { language: heard.language } : {}) };
        await this.save(s);
        await drop();
      }
      this.mark(id, { stage: "splitting", found: { ideas: 0, tasks: 0, questions: 0 } });
      // Silence or noise comes back from whisper as one phrase looping ("Gracias. Gracias. …"): no speech, no ideas from it.
      let looped = false;
      if (file && s.transcript) {
        const cleaned = trimLoops(s.transcript);
        if (cleaned !== s.transcript) {
          looped = true;
          s = { ...s, transcript: cleaned };
          await this.save(s);
        }
      }
      // What is left of a looped transcript must still be real speech, not a few stray words.
      if (!s.transcript?.trim() || (file && ((looped && s.transcript.split(" ").length < 8) || looksLikeGarbage(s.transcript)))) throw new Error("No speech was found in the recording.");
      const projects = this.deps.projects().slice(0, 80);
      const extracted = await this.extract(id, s.transcript, projects, level, before);
      const summary = extracted.summary;
      let found = extracted.ideas;
      // After a new transcription the ideas she worked on stay; a new one with the same title is not added twice.
      if (opts.redo) {
        const titles = new Set(before.map((i) => i.title.trim().toLowerCase()));
        found = found.filter((i) => !titles.has(i.title.trim().toLowerCase()));
      }
      this.mark(id, { stage: "writing", found: countIdeas([...before, ...found]), checked: { done: 0, of: found.length } });
      await this.markTried(found, (done) => this.mark(id, { stage: "writing", checked: { done, of: found.length } }));
      this.live.delete(id);
      // Earlier ideas stay (she may have edited them); the new ones come after.
      s = { ...(await this.get(id)), ideas: [...before, ...found], status: "done", depth: opts.redo ? 1 : Math.max(level, s.depth ?? 1) };
      if (summary && !before.length) s.summary = summary;
      else delete s.summary;
      delete s.error;
      delete s.deeperError;
      delete s.redoError;
      await this.save(s);
      return s;
    } catch (e) {
      this.live.delete(id);
      const msg = (e as Error).message.slice(0, 300);
      // A new transcription that fails puts the earlier transcript and ideas back, with the reason beside them.
      if (opts.redo) {
        s = { ...opts.redo.snapshot, redoError: plainError(msg) };
        await this.save(s);
        return s;
      }
      // A deeper pass that fails leaves what was found before: the session stays "done" with the reason beside it.
      s = before.length ? { ...(await this.get(id)), ideas: before, status: "done", deeperError: plainError(msg) } : { ...(await this.get(id)), status: "error", error: msg };
      await this.save(s);
      return s;
    }
  }

  /**
   * Pulls the ideas out of a transcript, working harder when it finds little: the transcript is read in parts (so
   * nothing is skipped), a second, more creative pass runs when the first found fewer than three, and when there is
   * still nothing a summary with possible directions is asked for, then made locally. Never returns an empty list.
   *
   * @param id - The session (its live progress is updated).
   * @param transcript - What was said.
   * @param projects - Her project names.
   * @returns The ideas, and a summary when they are only possible directions.
   */
  private async extract(id: string, transcript: string, projects: string[], level = 1, existing: Idea[] = []): Promise<{ ideas: Idea[]; summary?: string }> {
    // Depth 3 reads smaller parts so every sentence gets attention.
    const parts = splitTranscript(transcript.slice(0, 400_000), level === 3 ? 2500 : 12_000);
    const all: Idea[] = [];
    const seen = new Set(existing.map((i) => i.title.toLowerCase()));
    const add = (more: Idea[], inferred = false) => {
      for (const i of more) {
        const key = i.title.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        all.push(inferred ? { ...i, inferred: true } : i);
      }
    };
    const pass = async (prompt: string, forced: boolean, strong = false, withFound = false) => {
      for (const [n, part] of parts.entries()) {
        const base = countIdeas(all);
        this.mark(id, { stage: "splitting", part: { done: n, of: parts.length }, found: base });
        let written = "";
        // The challenge pass is told what is already found, so it adds instead of repeating.
        const extra = withFound ? `\n\nALREADY FOUND:\n${[...existing, ...all].map((i) => `- ${i.title}`).join("\n")}` : "";
        const found = await this.pull(prompt, part, projects, transcript, extra, strong, (d) => {
          written += d;
          const now = peekIdeas(written);
          this.mark(id, { stage: "splitting", found: { ideas: base.ideas + now.ideas, tasks: base.tasks + now.tasks, questions: base.questions + now.questions, ...(now.last ?? base.last ? { last: now.last ?? base.last } : {}) } });
        });
        add(found, forced);
      }
    };
    if (level === 1) {
      await pass(IDEAS_PROMPT, false);
      if (all.length < 3) await pass(CREATIVE_PROMPT, true);
    } else if (level === 2) await pass(CREATIVE_PROMPT, true);
    else if (level === 3) {
      await pass(IDEAS_PROMPT, false, true);
      await pass(CREATIVE_PROMPT, true, true);
    } else await pass(CHALLENGE_PROMPT, false, true, true);
    if (all.length || existing.length) return { ideas: all };
    // Still nothing: a summary with possible directions from the model, then from the text itself.
    this.mark(id, { stage: "splitting", found: { ideas: 0, tasks: 0, questions: 0 } });
    const raw = jsonIn(await this.deps.ask(SUMMARY_PROMPT, `TRANSCRIPT:\n<<<\n${transcript.slice(0, 12_000)}\n>>>`).catch(() => "")) as { summary?: unknown; directions?: unknown } | null;
    const directions = cleanIdeas(raw && typeof raw === "object" ? raw.directions : [], projects, () => randomUUID(), transcript).map((i) => ({ ...i, inferred: true }));
    const text = raw && typeof raw === "object" && typeof raw.summary === "string" ? raw.summary.trim().slice(0, 600) : "";
    if (directions.length) return { ideas: directions, summary: text || transcript.replace(/\s+/g, " ").trim().slice(0, 300) };
    const local = fallbackDirections(transcript, () => randomUUID());
    if (!local.ideas.length) throw new Error("No speech was found in the recording.");
    return { ideas: local.ideas, summary: text || local.summary };
  }

  /** One model call over one part of the transcript: its ideas, asked again in Hebrew when they spoke Hebrew and it drifted. */
  private async pull(prompt: string, part: string, projects: string[], transcript: string, extra: string, strong: boolean, onText: (d: string) => void): Promise<Idea[]> {
    // They spoke Hebrew: everything is written in Hebrew (small local models drift to English), checked and asked again once.
    const he = mostlyHebrew(part);
    const lang = he ? "\nLANGUAGE: they spoke Hebrew. Write title, prompt, why, audience and category IN HEBREW." : "";
    const user = `THEIR PROJECTS: ${projects.length ? projects.join(" | ") : "(none)"}${lang}\n\nTRANSCRIPT:\n<<<\n${part}\n>>>${extra}`;
    let ideas = cleanIdeas(jsonIn(await this.deps.ask(prompt, user, undefined, onText, strong)), projects, () => randomUUID(), transcript);
    if (he && ideas.length && ideas.filter((i) => !mostlyHebrew(`${i.title} ${i.prompt}`)).length > ideas.length / 2) {
      const again = cleanIdeas(jsonIn(await this.deps.ask(prompt, `${user}\n\nYour last answer was in English. Answer again with every text field in Hebrew.`, undefined, undefined, strong).catch(() => "")), projects, () => randomUUID(), transcript);
      if (again.length) ideas = again;
    }
    return ideas;
  }

  /** "Tried before": her past chats that match each idea, judged by the model in one go. */
  private async markTried(ideas: Idea[], onChecked: (done: number) => void = () => undefined): Promise<void> {
    const found: Array<{ i: number; hits: Array<{ id: string; title: string; snippet: string }> }> = [];
    for (const [i, idea] of ideas.entries()) {
      // Only strong matches go to the model (a few shared words match almost any chat).
      const all = await this.deps.search(ideaQuery(idea)).catch(() => []);
      const top = all[0]?.score ?? 0;
      const hits = all.filter((h) => h.score > 0 && h.score >= top * 0.6).slice(0, 3);
      if (hits.length) found.push({ i, hits });
      onChecked(i + 1);
    }
    if (!found.length) return;
    const user = found.map(({ i, hits }) => `IDEA ${i}: ${ideas[i]!.title} — ${ideas[i]!.prompt.slice(0, 300)}\n${hits.map((h) => `  [chat "${h.title}"] ${h.snippet.slice(0, 400)}`).join("\n")}`).join("\n\n");
    const verdicts = jsonIn(await this.deps.ask(TRIED_PROMPT, user).catch(() => "[]"));
    if (!Array.isArray(verdicts)) return;
    for (const v of verdicts as Array<{ i?: unknown; tried?: unknown; note?: unknown }>) {
      const f = found.find((x) => x.i === Number(v.i));
      if (!f || v.tried !== true) continue;
      const idea = ideas[f.i]!;
      idea.tried = "yes";
      if (typeof v.note === "string" && v.note.trim()) idea.triedNote = v.note.trim().slice(0, 300);
      idea.triedIn = f.hits.map((h) => ({ conversationId: h.id, title: h.title.slice(0, 120) }));
    }
  }

  /** The session and one of its ideas (404 when either is missing). */
  private async idea(id: string, ideaId: string): Promise<{ s: IdeaSession; idea: Idea }> {
    const s = await this.get(id);
    const idea = s.ideas.find((i) => i.id === ideaId);
    if (!idea) throw Object.assign(new Error("No such idea."), { statusCode: 404 });
    return { s, idea };
  }

  /**
   * Her edit to one idea (title, prompt, kind, quote, next step, verdict).
   *
   * @param id - The session.
   * @param ideaId - The idea.
   * @param e - The changes (any shape; cleaned by editIdea).
   */
  async edit(id: string, ideaId: string, e: unknown): Promise<IdeaSession> {
    const { s, idea } = await this.idea(id, ideaId);
    s.ideas = s.ideas.map((i) => (i === idea ? editIdea(i, e) : i));
    await this.save(s);
    return s;
  }

  /** Deletes one idea from a session (its research chat, note and task stay). */
  async removeIdea(id: string, ideaId: string): Promise<IdeaSession> {
    const { s, idea } = await this.idea(id, ideaId);
    s.ideas = s.ideas.filter((i) => i !== idea);
    await this.save(s);
    return s;
  }

  /**
   * Joins two or more ideas into one, in the place of the first.
   *
   * @param id - The session.
   * @param ids - The ideas to join.
   */
  async merge(id: string, ids: string[]): Promise<IdeaSession> {
    const s = await this.get(id);
    const next = mergeIdeas(s.ideas, ids, randomUUID());
    if (!next) throw Object.assign(new Error("Choose at least two ideas to merge."), { statusCode: 400 });
    s.ideas = next;
    await this.save(s);
    return s;
  }

  /**
   * Splits one idea into separate ones: by the lines she wrote (two or more), else by the chat model reading the idea
   * again with the same instructions as the whole dump.
   *
   * @param id - The session.
   * @param ideaId - The idea.
   * @param lines - Her own parts, one per line (optional).
   */
  async split(id: string, ideaId: string, lines?: string[]): Promise<IdeaSession> {
    const { s, idea } = await this.idea(id, ideaId);
    const own = (lines ?? []).map((l) => String(l).replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 12);
    let parts: Idea[];
    if (own.length >= 2) {
      // Her own parts start fresh: no research, note, task or quote of the whole.
      const { research: _r, note: _n, task: _t, quote: _q, ...rest } = idea;
      parts = own.map((l) => ({ ...rest, id: randomUUID(), title: l.slice(0, 120), prompt: l.slice(0, 4000) }));
    } else {
      const text = [idea.quote, idea.title, idea.prompt].filter(Boolean).join("\n");
      const he = mostlyHebrew(`${idea.title} ${idea.prompt}`) ? "\nLANGUAGE: Hebrew. Write the text fields in Hebrew." : "";
      const user = `THEIR PROJECTS: ${idea.projects.join(" | ") || "(none)"}${he}\nThis is ONE item that holds several; split it into its separate ideas.\n\nTRANSCRIPT:\n<<<\n${text}\n>>>`;
      parts = cleanIdeas(jsonIn(await this.deps.ask(IDEAS_PROMPT, user)), idea.projects, () => randomUUID(), `${s.transcript ?? ""}\n${text}`);
    }
    const next = splitIdea(s.ideas, ideaId, parts);
    if (!next) throw Object.assign(new Error("It could not be split. Write each part on its own line."), { statusCode: 422 });
    s.ideas = next;
    await this.save(s);
    return s;
  }

  /**
   * Saves an idea as a note in Knowledge (once; again returns the same note).
   *
   * @param id - The session.
   * @param ideaId - The idea.
   * @param he - Write the note's labels in Hebrew.
   */
  async saveNote(id: string, ideaId: string, he: boolean): Promise<IdeaSession> {
    const { idea } = await this.idea(id, ideaId);
    if (idea.note) return this.get(id);
    const t = (await this.get(id)).t;
    const note = await this.deps.saveNote(idea.title, ideaNote(idea, t, he));
    const s = await this.get(id);
    const now = s.ideas.find((i) => i.id === ideaId);
    if (now) now.note = note;
    await this.save(s);
    return s;
  }

  /**
   * Adds an idea to the task inbox (once).
   *
   * @param id - The session.
   * @param ideaId - The idea.
   */
  async toTask(id: string, ideaId: string): Promise<IdeaSession> {
    const { idea } = await this.idea(id, ideaId);
    if (idea.task) return this.get(id);
    const task = await this.deps.addTask(ideaTask(idea));
    const s = await this.get(id);
    const now = s.ideas.find((i) => i.id === ideaId);
    if (now) now.task = task;
    await this.save(s);
    return s;
  }

  private async setResearch(id: string, ideaId: string, r: Idea["research"]): Promise<IdeaSession> {
    const s = await this.get(id);
    const idea = s.ideas.find((i) => i.id === ideaId);
    if (!idea) throw Object.assign(new Error("No such idea."), { statusCode: 404 });
    if (r) idea.research = r;
    else delete idea.research;
    await this.save(s);
    return s;
  }

  /**
   * Starts research on one idea: a chat with the web, named after the idea. Returns the chat's id (an existing one
   * when it was already researched).
   */
  async research(id: string, ideaId: string, he: boolean): Promise<string> {
    const s = await this.get(id);
    const idea = s.ideas.find((i) => i.id === ideaId);
    if (!idea) throw Object.assign(new Error("No such idea."), { statusCode: 404 });
    if (idea.research && idea.research.status !== "error" && idea.research.status !== "queued") return idea.research.conversationId;
    const conversationId = await this.deps.startResearch(`🔬 ${idea.title}`, researchPrompt(idea, he));
    await this.setResearch(id, ideaId, { conversationId, status: "running" });
    void this.deps.settle(conversationId).then((st) => this.setResearch(id, ideaId, { conversationId, status: st }).catch(() => undefined));
    return conversationId;
  }

  /** Research on every idea not researched yet, one after another (good ones first). */
  async researchAll(id: string, he: boolean): Promise<IdeaSession> {
    if (this.running.has(id)) return this.get(id);
    const s = await this.get(id);
    s.researchAll = true;
    await this.save(s);
    this.running.add(id);
    const order = { good: 0, maybe: 1, weak: 2 } as const;
    const todo = s.ideas.filter((i) => !i.research || i.research.status === "error").sort((a, b) => order[a.verdict] - order[b.verdict]).map((i) => i.id);
    void (async () => {
      try {
        for (const ideaId of todo) {
          if (!(await this.get(id).catch(() => undefined))?.researchAll) break;
          const cid = await this.research(id, ideaId, he).catch(() => undefined);
          if (cid) await this.setResearch(id, ideaId, { conversationId: cid, status: await this.deps.settle(cid) });
        }
      } finally {
        this.running.delete(id);
        const done = await this.get(id).catch(() => undefined);
        if (done) {
          delete done.researchAll;
          await this.save(done);
        }
      }
    })();
    return this.get(id);
  }

  /** Stops "research all" after the idea being researched now. */
  async stopAll(id: string): Promise<IdeaSession> {
    const s = await this.get(id);
    delete s.researchAll;
    await this.save(s);
    return s;
  }
}

/**
 * A model or network error in words for the page, without the raw request (the user saw "POST https://… 503 …").
 *
 * @param msg - The error's message.
 */
export function plainError(msg: string): string {
  if (/\b(500|502|503|504)\b|UNAVAILABLE|overloaded|high demand/i.test(msg)) return "The model is busy right now; try again in a few minutes.";
  if (/\b429\b|quota|rate.?limit|RESOURCE_EXHAUSTED/i.test(msg)) return "The model's limit was reached for now; try again later.";
  if (/ECONNREFUSED|fetch failed|ENOTFOUND|network/i.test(msg)) return "The model could not be reached (is it loaded?).";
  return msg.replace(/(POST|GET) https?:\/\/\S+/g, "").replace(/\[\{[\s\S]*$/, "").trim().slice(0, 200) || "The analysis failed.";
}
