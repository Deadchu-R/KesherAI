/**
 * Study (students): courses, their lectures (typed, pasted or transcribed), summaries and terms, flashcards on a
 * spaced-repetition schedule (FSRS), quizzes graded by code, and recall per study format ("what works for me").
 * One JSON file per course, on this computer.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { renderPdfPages } from "./pdf-pages.js";
import { mergePlan, planPdf } from "./pdf-router.js";
import { ocrText } from "./ocr.js";
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { OwnedFile } from "./owned-file.js";
import { replaceFile, uniqueTmp } from "./replace-file.js";
import { createEmptyCard, fsrs, generatorParameters, Rating, type Card, type Grade } from "./fsrs-lazy.js";
import { downloadPicture } from "./look-pictures.js";
import { clampRetention, courseRetention, exportDeck, parseDeck, mergeDeck, extractiveSummary, offlineCourseSummary, offlineTerms, clozeQuestions, QUESTION_CHECK_PROMPT, parseQuestionCheck, fixQuizQuestion, type QuestionCheck, backlogPlan, backlogOrder, type BacklogPlan, cleanStudyPrefs, type StudyPrefs, parseBibtex, parseRis, cleanProject, type StudyProject, ENGLISH_PROMPT, cleanEnglish, type EnglishPractice, speechStats, REHEARSE_PROMPT, LETTER_KINDS, letterPrompt, parseLetter, type LetterKind, TIMETABLE_PHOTO_PROMPT, cleanReadClasses, type ReadClass, noteCards, leechCards, LEECH_PROMPT, type LeechFix, PODCAST_PROMPT, parsePodcast, PALACE_PROMPT, cleanPalace, type StudyPalace, QUIZ_TALK_PROMPT, cleanSources, cleanDoi, parseOpenAlex, PAPERS_PROMPT, type StudySource, cleanGroupLinks, AUDIO_PROMPT, VIDEO_PROMPT, parseVideoSlides, CHAPTERS_PROMPT, parseChapters, lastStamp, TEACH_BACK_PROMPT, parseTeachBack, type TeachBackResult, cardsToReview, detectField, examPlan, findPassages, openSharedCourse, shareCourse, MISSED_PROMPT, tutorMessages, gradeMessages, gradeLine, cleanScript, explainMessages, TRANSLATE_PROMPT, type TutorMessage, type StudyPassage, type SharedCourse, jsonIn, mergeCourseData, STUDY_FIELDS, STUDY_FORMATS, topicMastery, weakLectures, type StudyCard, type StudyCourse, type StudyCourseData, type StudyFocus, type StudyPastExam, pastExamStyle, parseSyllabus, SYLLABUS_PROMPT, checkCalcQuestion, studyNext, type StudyNext, cardsFromTsv, dayKey, COURSE_SUMMARY_PROMPT, STUDY_FIELD_HINTS, RECORDING_DEFAULTS, recordingExpired, semesterEnd, type StudyRecordingSettings, pictureQueries, relevantPictures, commonsSearchUrl, parseCommonsPictures, type StudyPicture, type StudyMediaKind, STUDY_TOOLS, toolMaterial, LEVEL_RULE, OPEN_QUIZ_PROMPT, rubricMessages, parseRubric, rulesGrade, rubricLine, gradeMark, type OpenGrade, parseOpenQuestions, type StudyLevel, type StudyMock, cleanGrades, type Grades, cleanHighlights, type StudyHighlight, alignSlides, stampedChunks, type StudySlide, cleanBoxes, cleanTimetable, classRemindNow, attendanceAskNow, type Timetable, searchStudy, type StudyHit, courseSummaryInput, parseCourseSummary, type StudyCourseSummary, type StudySyllabus, studyStreak, studyDays, focusWeek, goalToday, goalRemindNow, GOAL_DEFAULTS, GOAL_KINDS, type StudyGoal, type StudyActivity, type GoalKind, type StudyEnergy, weekRecap, studyBadges, type StudyBadge, WRITING_PROMPT, parseWritingFeedback, type WritingFeedback, type WritingStage, type StudyDrug, type StudyFormat, type StudyLecture, type StudyQuestion, type StudyQuiz, type StudyReview, type StudyTerm, type AgentMessage } from "@kesher/shared";
import { documentText, type ModelTurn } from "@kesher/agent";
import { calculateTools } from "./calculate-tool.js";
import { hebrewOr } from "./ui-lang.js";

/** Everything kept for one course. */
export type CourseData = StudyCourseData;

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const arr = <T>(v: unknown, max: number): T[] => (Array.isArray(v) ? (v.slice(0, max) as T[]) : []);
const okId = (v: unknown) => typeof v === "string" && /^[\w-]{1,80}$/.test(v);

/**
 * A course sent by the phone, checked before it is merged: ids are short words, texts and lists have the same caps
 * as on the computer, and anything else is dropped.
 */
export function cleanCourseData(raw: unknown): CourseData | undefined {
  const d = raw as Partial<CourseData> | undefined;
  const c = d?.course;
  if (!c || typeof c.id !== "string" || !/^[a-z0-9-]{8,40}$/.test(c.id)) return undefined;
  const course: StudyCourse = { id: c.id, name: str(c.name, 120) || "Course", createdAt: Number(c.createdAt) || Date.now(), ...(STUDY_FIELDS.some((f) => f.id === c.field) ? { field: c.field } : {}), ...(c.fieldChosen ? { fieldChosen: true } : {}), ...(typeof c.examDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(c.examDate) ? { examDate: c.examDate } : {}), ...(cleanGroupLinks(c.groups).length ? { groups: cleanGroupLinks(c.groups) } : {}), ...(typeof c.retention === "number" ? { retention: clampRetention(c.retention) } : {}), ...(Number(c.retentionAt) > 0 ? { retentionAt: Number(c.retentionAt) } : {}) };
  const lectures = arr<StudyLecture>(d.lectures, 2000).filter((l) => okId(l?.id)).map((l) => ({
    id: l.id, title: str(l.title, 200), date: /^\d{4}-\d{2}-\d{2}$/.test(l.date) ? l.date : new Date().toISOString().slice(0, 10), text: str(l.text, 400_000),
    ...(l.summary ? { summary: str(l.summary, 100_000) } : {}),
    ...(Array.isArray(l.terms) ? { terms: arr<StudyTerm>(l.terms, 300).map((t) => ({ term: str(t?.term, 200), ...(t?.en ? { en: str(t.en, 200) } : {}), explain: str(t?.explain, 2000) })) } : {}),
    ...(l.diagram ? { diagram: str(l.diagram, 20_000) } : {}),
    ...(l.audio ? { audio: str(l.audio, 20_000) } : {}),
    ...(l.podcast ? { podcast: str(l.podcast, 20_000) } : {}),
    ...(Number.isInteger(l.readPos) && l.readPos! > 0 ? { readPos: l.readPos } : {}),
    ...(Array.isArray(l.video) ? { video: parseVideoSlides({ slides: l.video }) } : {}),
    ...(typeof l.youtube === "string" && /^[\w-]{11}$/.test(l.youtube) ? { youtube: l.youtube } : {}),
    ...(typeof l.web === "string" && /^https?:\/\//.test(l.web) ? { web: l.web.slice(0, 2000) } : {}),
    ...(l.videoFile && typeof l.videoFile === "object" ? { videoFile: { mime: str(l.videoFile.mime, 40) || "video/mp4", bytes: Number(l.videoFile.bytes) || 0, ...(l.videoFile.from ? { from: str(l.videoFile.from, 200) } : {}) } } : {}),
    ...(Array.isArray(l.chapters) ? { chapters: parseChapters({ chapters: l.chapters }, Number(l.chapters.at(-1)?.end) || 0) } : {}),
    ...(l.summaryOffline === true && l.summary ? { summaryOffline: true } : {}),
    ...(l.notes ? { notes: str(l.notes, 50_000), notesT: Number(l.notesT) || Date.now() } : {}),
    ...(Array.isArray(l.highlights) && l.highlights.length ? { highlights: cleanHighlights(l.highlights) } : {}),
    ...(Array.isArray(l.slides) && l.slides.length ? { slides: l.slides.slice(0, 300).map((x, i) => ({ n: Number(x?.n) || i + 1, text: str(x?.text, 2000), ...(Number.isFinite(Number(x?.sec)) && x?.sec !== undefined ? { sec: Math.max(0, Number(x.sec)) } : {}) })) } : {}),
  }));
  const cards = arr<StudyCard>(d.cards, 20_000).filter((k) => okId(k?.id)).map((k) => ({
    id: k.id, front: str(k.front, 4000), back: str(k.back, 8000), format: STUDY_FORMATS.includes(k.format) ? k.format : "text", ...(k.kind ? { kind: str(k.kind, 40) } : {}),
    ...(okId(k.lectureId) ? { lectureId: k.lectureId } : {}), createdAt: Number(k.createdAt) || Date.now(), due: str(k.due, 40), fsrs: k.fsrs && typeof k.fsrs === "object" ? JSON.parse(JSON.stringify(k.fsrs).slice(0, 2000)) as Record<string, unknown> : {},
    ...(k.occlusion && typeof k.occlusion.image === "string" && /^[\w-]{1,80}\.(png|jpg|webp)$/.test(k.occlusion.image) ? { occlusion: { image: k.occlusion.image, boxes: cleanBoxes(k.occlusion.boxes), i: Math.max(0, Math.round(Number(k.occlusion.i) || 0)) } } : {}),
  }));
  const reviews = arr<StudyReview>(d.reviews, 200_000).filter((r) => okId(r?.cardId) && Number.isFinite(r.t)).map((r) => ({ cardId: r.cardId, t: r.t, rating: Math.min(4, Math.max(1, Math.round(Number(r.rating) || 3))), format: STUDY_FORMATS.includes(r.format) ? r.format : "text", elapsedDays: Math.max(0, Number(r.elapsedDays) || 0), ...(r.kind ? { kind: str(r.kind, 40) } : {}), ...(typeof r.sure === "boolean" ? { sure: r.sure } : {}) }));
  const quizzes = arr<StudyQuiz>(d.quizzes, 500).filter((q) => okId(q?.id) && Array.isArray(q.questions)).map((q) => JSON.parse(JSON.stringify(q).slice(0, 200_000)) as StudyQuiz);
  const drugs = arr<StudyDrug>(d.drugs, 1000).filter((g) => okId(g?.id)).map((g) => JSON.parse(JSON.stringify(g).slice(0, 20_000)) as StudyDrug);
  const removed = arr<string>(d.removed, 5000).filter(okId);
  const focus = arr<StudyFocus>(d.focus, 5000).filter((f) => Number.isFinite(f?.t) && Number.isFinite(f?.minutes)).map((f) => ({ t: Number(f.t), minutes: Math.min(600, Math.max(1, Math.round(Number(f.minutes)))) }));
  const syllabus = d.syllabus ? parseSyllabus(d.syllabus, Number((d.syllabus as { t?: number }).t) || Date.now()) : undefined;
  const pastExams = arr<StudyPastExam>(d.pastExams, 50).filter((e) => okId(e?.id)).map((e) => ({ id: e.id, title: str(e.title, 200), text: str(e.text, 200_000), t: Number(e.t) || Date.now() }));
  const cs = d.courseSummary as StudyCourseSummary | undefined;
  const courseSummary = cs && typeof cs.text === "string" ? { text: str(cs.text, 120_000), lectureIds: arr<string>(cs.lectureIds, 5000).filter(okId), t: Number(cs.t) || Date.now(), ...(cs.offline === true ? { offline: true as const } : {}) } : undefined;
  return { course, lectures, cards, reviews, quizzes, ...(drugs.length ? { drugs } : {}), ...(removed.length ? { removed } : {}), ...(focus.length ? { focus } : {}), ...(pastExams.length ? { pastExams } : {}), ...(syllabus ? { syllabus } : {}), ...(courseSummary ? { courseSummary } : {}), ...(cleanSources(d.sources).length ? { sources: cleanSources(d.sources) } : {}), ...(cleanPalace(d.palace) ? { palace: cleanPalace(d.palace)! } : {}), ...(cleanProject(d.project) ? { project: cleanProject(d.project)! } : {}) };
}

type Model = { turn: ModelTurn; id: string } | undefined;

/** Added to the homework tutor's prompt when it is offered `calculate`. */
export const CALC_RULE =
  "You have the calculate tool (exact arithmetic and one-unknown equations). Before you state a number as a result, a final answer or whether her number is right, work it out with calculate and use its result; never rely on mental arithmetic for it. Do not mention the tool to her.";

const LANG = "Write in the same language as the material (usually Hebrew). Keep English medical and scientific terms in English, as written in the material.";
const ONLY_MATERIAL = "Use only what the material says; do not add facts that are not in it.";

const SUMMARY_PROMPT = `You summarise a university lecture for a student. ${LANG} ${ONLY_MATERIAL}
Answer with JSON only: {"summary": "a clear summary in short paragraphs and bullet lines (markdown), main ideas first", "terms": [{"term": "the term", "en": "English name if any", "explain": "one sentence"}], "diagram": "a Mermaid flowchart of the main process or mechanism, or an empty string when there is none", "picture": "2-4 English words to find a diagram of the lecture's topic on Wikimedia Commons, e.g. heart anatomy"}`;

const CARDS_PROMPT = `You write flashcards for a student from lecture material. ${LANG} ${ONLY_MATERIAL}
Each card tests one fact or idea; the front is a question, the back a short answer. Prefer questions that make the student recall, not recognise.
Give each card a kind: anatomy, drug, process, calculation, concept or other.
Answer with JSON only: [{"front": "...", "back": "...", "kind": "..."}]`;

/** Fill-in-the-blank cards (students part 27 #4, like RemNote and NotebookLM): a key sentence with its key term out. */
const CLOZE_PROMPT = `You write fill-in-the-blank flashcards for a student from lecture material. ${LANG} ${ONLY_MATERIAL}
Each card is one important sentence from the material (rewrite it short if needed) with its single most important term or number replaced by _____ (five underscores) on the front; the back is the missing term only.
Choose terms worth remembering (a mechanism, a name, a value, a cause or effect), not small words.
Give each card a kind: anatomy, drug, process, calculation, concept or other.
Answer with JSON only: [{"front": "sentence with _____", "back": "the missing term", "kind": "..."}]`;

const QUIZ_PROMPT = `You write a multiple-choice quiz for a student from lecture material. ${LANG} ${ONLY_MATERIAL}
Each question has 4 options, exactly one right; wrong options are plausible. Mix recall, understanding and short clinical cases where the material allows.
For a calculation, solve it first; the right option must equal your result exactly, and the other options are plausible mistakes. The explanation says why the right answer is right, from the material, in at most three sentences. Write everything in the material's language.
Answer with JSON only: [{"q": "...", "options": ["...", "...", "...", "..."], "answer": 0, "explain": "...", "lecture": 1}] where "lecture" is the number of the lecture the question comes from.`;

const DRUGS_PROMPT = `You make nursing drug cards from lecture material. ${LANG} ${ONLY_MATERIAL}
For every drug the material discusses, fill what the material says (leave a field out when it says nothing about it; never guess doses).
Answer with JSON only: [{"name": "generic name", "brands": "", "drugClass": "", "action": "how it works", "uses": "", "dose": "", "sideEffects": "", "contraindications": "", "nursing": "what the nurse checks and does", "teaching": "what to tell the patient"}]`;

const LICENSING = "Write the questions like the Israeli nursing licensing exam (בחינת רישוי): multiple choice with four options, mostly short patient cases that ask what the nurse should do first or what is most important, with plausible distractors.";

/** What each field's material needs from the model. */
const FIELD_HINT: Record<string, string> = STUDY_FIELD_HINTS;

const FORMAT_HINT: Record<StudyFormat, string> = {
  text: "",
  diagram: "Where it helps, the back includes a small Mermaid diagram in a ```mermaid block.",
  audio: "Write the back as a short spoken explanation (two or three sentences) that reads well aloud.",
  example: "The back gives a short worked example or a patient case that shows the idea.",
  explain: "The front asks the student to explain the idea in her own words; the back lists the points a good explanation covers.",
};

/** Long material is cut into pieces a small model can read. */
export function pieces(text: string, size = 12_000): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > size) {
    let cut = rest.lastIndexOf("\n", size);
    if (cut < size / 2) cut = rest.lastIndexOf(". ", size);
    if (cut < size / 2) cut = size;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

const isGrade = (n: number): n is Grade => n === Rating.Again || n === Rating.Hard || n === Rating.Good || n === Rating.Easy;
const toCard = (c: StudyCard): Card => {
  const f = c.fsrs as Record<string, unknown>;
  return { ...(f as unknown as Card), due: new Date(String(f.due)), ...(f.last_review ? { last_review: new Date(String(f.last_review)) } : {}) };
};
const fromCard = (c: Card): Record<string, unknown> => JSON.parse(JSON.stringify(c)) as Record<string, unknown>;

/** Whether a lecture is mostly in Hebrew (its overviews are then asked for in Hebrew outright). */
function hebrewLecture(text: string): boolean {
  const sample = text.slice(0, 4000);
  return (sample.match(/[\u0590-\u05ff]/g) ?? []).length > (sample.match(/[A-Za-z]/g) ?? []).length;
}

/** Whether a text meant to be Hebrew came out mostly in Latin letters. */
function latinMostly(text: string): boolean {
  return (text.match(/[A-Za-z]/g) ?? []).length > (text.match(/[\u0590-\u05ff]/g) ?? []).length * 1.5;
}

/** After the minute reminder finds today's goal reached, how long it skips the full read of every course (10 min). */
export const GOAL_DONE_RECHECK_MS = 10 * 60_000;

const noCourse = () => Object.assign(new Error("No such course."), { statusCode: 404 });

/** A course file's text; undefined when it is damaged. */
function readCourse(text: string): CourseData | undefined {
  try {
    const d = JSON.parse(text) as CourseData;
    d.lectures ??= [];
    d.cards ??= [];
    d.reviews ??= [];
    d.quizzes ??= [];
    return d;
  } catch {
    return undefined;
  }
}

/** @throws a 404 when there is no file or it is damaged. */
function parseCourse(text: string | undefined): CourseData {
  const d = text === undefined ? undefined : readCourse(text);
  if (!d) throw noCourse();
  return d;
}

/** The study store. */
export class Study {
  /** One scheduler per target retention (0.80 to 0.95), made when first used. */
  private readonly schedulers = new Map<number, ReturnType<typeof fsrs>>();
  /** Courses as last read, each with what its file was then (see `get`). Never changed in place: see `change`. */
  private readonly cache = new Map<string, { sig: string; d: CourseData }>();
  private readonly courseFiles = new Map<string, OwnedFile>();

  /**
   * @param dir - Where the courses are kept.
   * @param model - The chat model to use (the active one when no id is given).
   */
  constructor(
    private readonly dir: string,
    private readonly model: (modelId?: string) => Model,
  ) {}

  /** Called when the computer finished summarizing a lecture by itself (the phone gets "the lecture is ready"). */
  onLectureReady?: (course: StudyCourse, lecture: StudyLecture) => void;
  /** The course models' state (set by the server): a course waiting for its model, and the models to choose from. */
  modelState?: () => Promise<{ waiting?: { want: string; now?: string; why: string; since: number }; switched: boolean; hebrew?: string; models: string[] }>;
  /** A model that sees pictures, for photos (set by the server); undefined → the chat model. */
  visionModel?: () => Model | undefined;
  /** "Switch now": load the waiting course's model at once (set by the server). */
  switchNow?: () => void;
  private later: Promise<void> = Promise.resolve();

  /** Summarizes a lecture in the background, one at a time, when a chat model is chosen; then tells the phone. */
  private summarizeLater(id: string, lectureId: string): void {
    this.later = this.later.then(async () => {
      if (!this.model()) return;
      const d = await this.get(id).catch(() => undefined);
      const l = d?.lectures.find((x) => x.id === lectureId);
      if (!d || !l || l.summary) return;
      const done = await this.summarize(id, lectureId);
      this.onLectureReady?.(d.course, done);
    }).catch(() => undefined);
  }

  /** Waits for the background summaries (tests). */
  async idle(): Promise<void> {
    await this.later;
  }

  private file(id: string) {
    if (!/^[a-z0-9-]{8,40}$/.test(id)) throw Object.assign(new Error("No such course."), { statusCode: 404 });
    return join(this.dir, `${id}.json`);
  }

  /** @returns Every course with its counts, newest first. */
  async list(): Promise<Array<StudyCourse & { lectures: number; cards: number; due: number; daysLeft?: number; perDay?: number; backlog?: { steady: BacklogPlan; gentle: BacklogPlan } }>> {
    await mkdir(this.dir, { recursive: true });
    const names = (await readdir(this.dir)).filter((n) => n.endsWith(".json"));
    const out = [];
    const now = Date.now();
    for (const n of names) {
      const d = await this.get(n.slice(0, -5)).catch(() => undefined);
      if (d) {
        const plan = examPlan(d, now);
        // A pile of due cards after days off (design BackOnTrack): both paces, so the page can offer them.
        const steady = backlogPlan(d, now, "steady");
        const gentle = steady && backlogPlan(d, now, "gentle");
        out.push({ ...d.course, lectures: d.lectures.length, cards: d.cards.length, due: d.cards.filter((c) => Date.parse(c.due) <= now).length, ...(plan ? { daysLeft: plan.daysLeft, perDay: plan.perDay } : {}), ...(steady && gentle ? { backlog: { steady, gentle } } : {}) });
      }
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }

  /** "What to study now": the one most urgent step across her courses. */
  async next(now = Date.now()): Promise<StudyNext | null> {
    await mkdir(this.dir, { recursive: true });
    const all: CourseData[] = [];
    for (const n of (await readdir(this.dir)).filter((x) => x.endsWith(".json"))) {
      const d = await this.get(n.slice(0, -5)).catch(() => undefined);
      if (d) all.push(d);
    }
    return studyNext(all, now) ?? null;
  }

  /** Whether and where kesherd runs: it then owns the course and plan files (docs/KESHERD.md, "D2"). */
  kesherd?: () => KesherdPortOptions;
  private files = new Map<string, OwnedFile>();

  /** `_<name>.json`, one of the plan files. Grades and the timetable are for her eyes only. */
  private owned(name: "goal" | "prefs" | "grades" | "timetable" | "energy" | "activity" | "recordings" | "removed"): OwnedFile {
    let f = this.files.get(name);
    if (!f) this.files.set(name, (f = new OwnedFile(join(this.dir, `_${name}.json`), `study-${name}`, () => this.kesherd?.(), dirname(this.dir), name === "grades" || name === "timetable" ? 0o600 : undefined)));
    return f;
  }

  /** Her daily goal (design DailyGoal): off until she turns it on. */
  async goal(): Promise<StudyGoal & { lastReminded?: string }> {
    return this.readGoal(await this.owned("goal").read());
  }

  private readGoal(text: string | undefined): StudyGoal & { lastReminded?: string } {
    const j = (text === undefined ? {} : JSON.parse(text)) as Partial<StudyGoal & { lastReminded: string }>;
    const targets: StudyGoal["targets"] = {};
    const src = j.targets && typeof j.targets === "object" ? j.targets : GOAL_DEFAULTS.targets;
    for (const k of GOAL_KINDS) {
      const v = Math.max(0, Math.min(k === "cards" ? 2000 : k === "minutes" ? 600 : 50, Math.round(Number((src as Record<string, unknown>)[k]) || 0)));
      if (v) targets[k] = v;
    }
    return {
      on: j.on === true,
      targets,
      ...(typeof j.remind === "string" && /^\d{1,2}:\d{2}$/.test(j.remind) ? { remind: j.remind } : {}),
      ...(j.phone === true ? { phone: true } : {}),
      ...(typeof j.lastReminded === "string" ? { lastReminded: j.lastReminded } : {}),
    };
  }

  /** Changes the goal (any part); a reminder time of "" turns the reminder off. */
  async setGoal(change: Partial<{ on: boolean; targets: Partial<Record<GoalKind, number>>; remind: string; phone: boolean }>, lastReminded?: string): Promise<StudyGoal> {
    // A changed goal is judged again at the next minute.
    if (lastReminded === undefined) this.goalDoneUntil = 0;
    await this.owned("goal").update((text) => {
      const cur = this.readGoal(text);
      const remind = change.remind !== undefined ? (/^\d{1,2}:\d{2}$/.test(change.remind) ? change.remind : undefined) : cur.remind;
      const next = {
        on: typeof change.on === "boolean" ? change.on : cur.on,
        targets: change.targets && typeof change.targets === "object" ? { ...cur.targets, ...change.targets } : cur.targets,
        ...(remind ? { remind } : {}),
        ...((typeof change.phone === "boolean" ? change.phone : cur.phone) ? { phone: true } : {}),
        ...(lastReminded ?? cur.lastReminded ? { lastReminded: lastReminded ?? cur.lastReminded } : {}),
      };
      return { text: JSON.stringify(next), result: undefined };
    });
    const { lastReminded: _l, ...goal } = await this.goal();
    return goal;
  }

  /** How Study looks for her (design StudySimple): simple mode, and whether she went through the first visit. */
  async prefs(): Promise<StudyPrefs> {
    // The course path (design CoursePath) is on until she turns it off (Roee: optional, 2026-11-17).
    return this.readPrefs(await this.owned("prefs").read());
  }

  /** Changes them (only the keys given; each checked). */
  async setPrefs(change: Partial<StudyPrefs>): Promise<StudyPrefs> {
    return this.owned("prefs").update((text) => {
      const next = cleanStudyPrefs({ ...this.readPrefs(text), ...change });
      return { text: JSON.stringify(next), result: next };
    });
  }

  private readPrefs(text: string | undefined): StudyPrefs {
    return cleanStudyPrefs((text === undefined ? {} : JSON.parse(text)) as Record<string, unknown>);
  }

  /** Her grades and weighted average (design Grades, students part 27 #2). */
  async grades(): Promise<Grades> {
    const text = await this.owned("grades").read();
    return cleanGrades(text === undefined ? {} : (JSON.parse(text) as unknown));
  }

  /** Saves her grades (the whole list, checked). */
  async setGrades(raw: unknown, at = Date.now()): Promise<Grades> {
    const g = { ...cleanGrades(raw), t: at };
    return this.owned("grades").update(() => ({ text: JSON.stringify(g), result: g }));
  }

  /** Her weekly timetable (design Timetable, students part 27 #3). */
  async timetable(): Promise<Timetable> {
    return this.readTimetable(await this.owned("timetable").read());
  }

  /** Saves her timetable (classes of courses she has; the reminder state is kept). */
  async setTimetable(raw: unknown, lastReminded?: string, at = Date.now()): Promise<Timetable> {
    const ids = new Set((await this.list()).map((c) => c.id));
    return this.owned("timetable").update((text) => {
      const cur = this.readTimetable(text);
      const t = cleanTimetable({ ...(raw && typeof raw === "object" ? raw : {}), lastReminded: lastReminded ?? cur.lastReminded, t: at });
      t.slots = t.slots.filter((s) => ids.has(s.courseId));
      return { text: JSON.stringify(t), result: t };
    });
  }

  private readTimetable(text: string | undefined): Timetable {
    return cleanTimetable(text === undefined ? {} : (JSON.parse(text) as unknown));
  }

  /** A note when a class starts (once per class a day), to record it into its course. */
  async remindClassIfDue(send: (title: string, body: string, path: string, phone: boolean) => Promise<unknown>, now = new Date()): Promise<boolean> {
    const t = await this.timetable();
    const due = classRemindNow(t, now);
    if (!due) return false;
    await this.setTimetable(t, due.key, t.t);
    const course = (await this.list()).find((c) => c.id === due.slot.courseId);
    if (!course) return false;
    const he = /[\u0590-\u05FF]/.test(course.name);
    const room = due.slot.room ? (he ? ` · חדר ${due.slot.room}` : ` · room ${due.slot.room}`) : "";
    await send(he ? `🎙 ${course.name} מתחיל ב-${due.slot.start}${room}` : `🎙 ${course.name} starts at ${due.slot.start}${room}`, he ? "להקליט את השיעור? ההקלטה תישמר בקורס." : "Record the class? It is saved in the course.", `#/study/${course.id}?record=1`, t.phone === true);
    return true;
  }

  /** The classes already asked about in this run (so each "were you there?" note comes once). */
  private asked = new Set<string>();

  /** "Were you there?" a few minutes after a class of a course with an attendance rule (design Attendance). */
  async askAttendanceIfDue(send: (title: string, body: string, path: string) => Promise<unknown>, now = new Date()): Promise<boolean> {
    const t = await this.timetable();
    const due = attendanceAskNow(t, now);
    if (!due || this.asked.has(due.key)) return false;
    this.asked.add(due.key);
    const course = (await this.list()).find((c) => c.id === due.slot.courseId);
    if (!course) return false;
    const he = /[\u0590-\u05FF]/.test(course.name);
    await send(he ? `✋ היית ב${course.name}?` : `✋ Were you at ${course.name}?`, he ? "לסמן בלימודים, כדי לדעת כמה חיסורים נשארו." : "Mark it in Study, to know how many absences are left.", "#/study");
    return true;
  }

  /** How she felt each day (dayKey → level), the last 400 days. */
  async energy(): Promise<Record<string, StudyEnergy>> {
    return this.readEnergy(await this.owned("energy").read());
  }

  private readEnergy(text: string | undefined): Record<string, StudyEnergy> {
    const j = (text === undefined ? {} : JSON.parse(text)) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(j).filter(([k, v]) => /^\d{4}-\d{2}-\d{2}$/.test(k) && (v === "high" || v === "ok" || v === "low"))) as Record<string, StudyEnergy>;
  }

  /** Today's "how am I today". */
  async setEnergy(level: StudyEnergy, now = Date.now()): Promise<void> {
    this.goalDoneUntil = 0; // energy changes today's targets
    await this.owned("energy").update((text) => {
      const all: Record<string, StudyEnergy> = { ...this.readEnergy(text), [dayKey(now)]: level };
      const keep = Object.keys(all).sort().slice(-400);
      return { text: JSON.stringify(Object.fromEntries(keep.map((k) => [k, all[k]]))), result: undefined };
    });
  }

  /** What she did that a goal counts (a lecture added, a video watched, a quiz done, a summary), newest last. */
  async activity(): Promise<StudyActivity[]> {
    return this.readActivity(await this.owned("activity").read());
  }

  private readActivity(text: string | undefined): StudyActivity[] {
    const j = (text === undefined ? [] : JSON.parse(text)) as unknown;
    return Array.isArray(j) ? (j as StudyActivity[]).filter((a) => a && typeof a.t === "number" && ["lectures", "videos", "quizzes", "summaries"].includes(a.kind)) : [];
  }

  /** Notes one thing she did (the last 20,000 are kept: years of study). */
  async logActivity(kind: StudyActivity["kind"], t = Date.now()): Promise<void> {
    // The file takes one change at a time, so two at once never lose one.
    await this.owned("activity").update((text) => ({ text: JSON.stringify([...this.readActivity(text), { t, kind }].slice(-20_000)), result: undefined }));
  }

  /** Until when (ms) the minute reminder skips the full read, after it found today's goal reached (memory only). */
  private goalDoneUntil = 0;

  /** All her courses' data (for the streak, the goal and the reminder). */
  private async allData(): Promise<CourseData[]> {
    const all: CourseData[] = [];
    for (const c of await this.list()) {
      const d = await this.get(c.id).catch(() => undefined);
      if (d) all.push(d);
    }
    return all;
  }

  /**
   * The daily reminder (called every minute): when it is time and today's goal is not reached, a note with how much is
   * left and the one next thing to study. At most once a day.
   *
   * @param send - Sends the note.
   * @param now - Now.
   */
  async remindIfDue(send: (title: string, body: string, path: string, phone: boolean) => Promise<unknown>, now = new Date()): Promise<boolean> {
    const goal = await this.goal();
    // Cheap checks first (only the small goal file): before the reminder time, once it was sent today, or within a
    // while of finding the goal reached, every course file and the activity log are not read (this runs every minute).
    if (!goalRemindNow(goal, false, goal.lastReminded, now)) return false;
    if (this.goalDoneUntil > now.getTime()) return false;
    const all = await this.allData();
    const t = goalToday(all, await this.activity(), goal, now.getTime(), await this.energy());
    // Reached today: look again only after a pause (a changed target or energy can still make it due later).
    if (t.done) this.goalDoneUntil = now.getTime() + GOAL_DONE_RECHECK_MS;
    if (!goalRemindNow(goal, t.done, goal.lastReminded, now)) return false;
    await this.setGoal({}, dayKey(now.getTime()));
    const he = hebrewOr(all.length === 0 || all.some((d) => /[\u0590-\u05FF]/.test(d.course.name)));
    const names: Record<GoalKind, [string, string]> = { minutes: ["דקות", "min"], cards: ["כרטיסיות", "cards"], lectures: ["הרצאות", "lectures"], videos: ["סרטונים", "videos"], quizzes: ["בחנים", "quizzes"], summaries: ["סיכומים", "summaries"] };
    const left = GOAL_KINDS.filter((k) => (t.targets[k] ?? 0) > t.counts[k]).map((k) => `${t.targets[k]! - t.counts[k]} ${names[k][he ? 0 : 1]}`).join(", ");
    const next = studyNext(all, now.getTime());
    const streak = t.streak ? (he ? ` · רצף של ${t.streak} ימים` : ` · ${t.streak}-day streak`) : "";
    const title = he ? `🎯 עוד ${left} ליעד של היום${streak}` : `🎯 ${left} left for today's goal${streak}`;
    const body = next ? (he ? `הבא: ${next.what ?? next.course} (${next.course})` : `Next: ${next.what ?? next.course} (${next.course})`) : he ? "פתחי את הלימודים" : "Open Study";
    await send(title, body, next ? `#/study/${next.courseId}${next.lectureId ? `/l/${next.lectureId}` : ""}` : "#/study", goal.phone === true);
    return true;
  }

  /** The last 7 days in one card (students part 25 #6). */
  async week(now = Date.now()): Promise<ReturnType<typeof weekRecap> & { streak: number; badges: StudyBadge[] }> {
    const all = await this.allData();
    const activity = await this.activity();
    const streak = studyStreak(studyDays(all), now).days;
    return { ...weekRecap(all, activity, now), streak, badges: studyBadges(all, activity, streak, now) };
  }

  /** Her study streak and this week's focus minutes, across all her courses. */
  async progress(now = Date.now()): Promise<{ streak: { days: number; today: boolean; shield: boolean }; week: Array<{ day: string; minutes: number }>; goal: StudyGoal; today: ReturnType<typeof goalToday> }> {
    await mkdir(this.dir, { recursive: true });
    const all: CourseData[] = [];
    for (const n of (await readdir(this.dir)).filter((x) => x.endsWith(".json"))) {
      const d = await this.get(n.slice(0, -5)).catch(() => undefined);
      if (d) all.push(d);
    }
    const { lastReminded: _l, ...goal } = await this.goal();
    return { streak: studyStreak(studyDays(all), now), week: focusWeek(all, now), goal, today: goalToday(all, await this.activity(), goal, now, await this.energy()) };
  }

  /**
   * Keeps a finished focus-timer session.
   *
   * @param id - The course she focused on.
   * @param minutes - Minutes actually focused (1–600).
   */
  async addFocus(id: string, minutes: number): Promise<StudyFocus> {
    const f = { t: Date.now(), minutes: Math.min(600, Math.max(1, Math.round(Number(minutes) || 0))) };
    return this.change(id, (d) => {
      (d.focus ??= []).push(f);
      if (d.focus.length > 5000) d.focus.splice(0, d.focus.length - 5000);
      return f;
    });
  }

  /**
   * @returns One course's data (throws 404 when there is none). The same object until the file changes, so it is only
   * read: every change goes through `change`, over the file as it is then.
   */
  async get(id: string): Promise<CourseData> {
    const file = this.file(id);
    const at = await stat(file, { bigint: true }).catch(() => undefined);
    const sig = at ? `${at.ino}:${at.size}:${at.mtimeNs}` : "";
    const hit = this.cache.get(id);
    if (at && hit?.sig === sig) return hit.d;
    this.cache.delete(id);
    const d = parseCourse(at ? await readFile(file, "utf8").catch(() => undefined) : undefined);
    this.cache.set(id, { sig, d });
    return d;
  }

  /** A course's file, which kesherd writes while it runs (docs/KESHERD.md, "D2"). */
  private courseFile(id: string): OwnedFile {
    let f = this.courseFiles.get(id);
    if (!f) this.courseFiles.set(id, (f = new OwnedFile(this.file(id), `course/${id}`, () => this.kesherd?.(), dirname(this.dir), undefined, true)));
    return f;
  }

  /**
   * The one way a course changes: over the file as it is now, one change at a time, so nothing saved during a long model
   * call is lost, and a removed course or lecture stays removed.
   *
   * @param apply - Changes the course it gets. It may run again, so it changes nothing outside it; it calls
   * `unchanged` when there is nothing to save.
   * @returns What `apply` returns.
   */
  private async change<T>(id: string, apply: (d: CourseData, unchanged: () => void) => T): Promise<T> {
    try {
      return await this.courseFile(id).update((text) => {
        const d = parseCourse(text);
        let save = true;
        const result = apply(d, () => (save = false));
        return { ...(save ? { text: JSON.stringify(d) } : {}), result };
      });
    } finally {
      this.cache.delete(id);
    }
  }

  /** Writes a whole new course. */
  private async create(d: CourseData): Promise<void> {
    await this.courseFile(d.course.id).update(() => ({ text: JSON.stringify(d), result: undefined }));
  }

  /** Adds a course. */
  async addCourse(name: string): Promise<StudyCourse> {
    const n = name.trim().slice(0, 120) || "Course";
    // Her field from the first setup when the name does not tell (design StudySetupWizard).
    const field = detectField(n, "") || (await this.prefs()).field;
    const course: StudyCourse = { id: randomUUID(), name: n, createdAt: Date.now(), ...(field ? { field } : {}) };
    await this.create({ course, lectures: [], cards: [], reviews: [], quizzes: [] });
    return course;
  }

  /** Renames a course. */
  async renameCourse(id: string, name: string): Promise<StudyCourse> {
    return this.change(id, (d) => {
      d.course.name = name.trim().slice(0, 120) || d.course.name;
      return d.course;
    });
  }

  /** Recordings are kept in their own folder (audio, not JSON): one file per lecture. */
  private recDir(id: string): string {
    if (!/^[\w-]{1,80}$/.test(id)) throw Object.assign(new Error("No such course."), { statusCode: 404 });
    return join(this.dir, "recordings", id);
  }

  /** @returns The lecture's kept recording file and type, if it has one. */
  async recordingFile(id: string, lectureId: string): Promise<{ path: string; mime: string; bytes: number } | undefined> {
    const d = await this.get(id);
    const l = this.lecture(d, lectureId);
    if (!l.recording) return undefined;
    const path = join(this.recDir(id), `${lectureId.replace(/[^\w-]/g, "")}.audio`);
    return { path, mime: l.recording.mime, bytes: l.recording.bytes };
  }

  /**
   * Keeps a lecture's recording (from the computer's recorder or the phone's, on sync).
   *
   * @param data - The audio (WebM/Ogg/MP4/WAV), at most 400 MB.
   * @param mime - Its type.
   */
  async saveRecording(id: string, lectureId: string, data: Buffer, mime: string): Promise<StudyLecture> {
    if (!/^audio\/(webm|ogg|mp4|wav|x-wav|mpeg)$/.test(mime)) throw Object.assign(new Error("Send the recording as audio (WebM, Ogg, MP4 or WAV)."), { statusCode: 415 });
    if (data.length < 1000 || data.length > 400 * 1024 * 1024) throw Object.assign(new Error("The recording is empty or larger than 400 MB."), { statusCode: 400 });
    this.lecture(await this.get(id), lectureId);
    await mkdir(this.recDir(id), { recursive: true });
    const path = join(this.recDir(id), `${lectureId.replace(/[^\w-]/g, "")}.audio`);
    const tmp = uniqueTmp(path);
    await writeFile(tmp, data);
    await replaceFile(tmp, path);
    const recording = { t: Date.now(), bytes: data.length, mime };
    return this.change(id, (d) => Object.assign(this.lecture(d, lectureId), { recording }));
  }

  /** Deletes a lecture's kept recording (its transcript stays). */
  async removeRecording(id: string, lectureId: string): Promise<void> {
    this.lecture(await this.get(id), lectureId);
    // The course first: a save that is refused leaves the recording where it is.
    await this.change(id, (d) => void delete this.lecture(d, lectureId).recording);
    await rm(join(this.recDir(id), `${lectureId.replace(/[^\w-]/g, "")}.audio`), { force: true });
  }

  /** What happens to kept recordings (Settings → Study). */
  async recordingSettings(): Promise<StudyRecordingSettings> {
    return this.readRecordingSettings(await this.owned("recordings").read());
  }

  private readRecordingSettings(text: string | undefined): StudyRecordingSettings {
    const j = (text === undefined ? {} : JSON.parse(text)) as Partial<StudyRecordingSettings>;
    const after = ["never", "30", "90", "semester"].includes(String(j.deleteAfter)) ? (j.deleteAfter as StudyRecordingSettings["deleteAfter"]) : RECORDING_DEFAULTS.deleteAfter;
    return { keep: typeof j.keep === "boolean" ? j.keep : RECORDING_DEFAULTS.keep, deleteAfter: after, ...(j.asked ? { asked: true } : {}) };
  }

  /** Changes them (and deletes what the new choice says is due). */
  async setRecordingSettings(change: Partial<StudyRecordingSettings>): Promise<StudyRecordingSettings> {
    const next = await this.owned("recordings").update((text) => {
      const cur = this.readRecordingSettings(text);
      const made: StudyRecordingSettings = {
        keep: typeof change.keep === "boolean" ? change.keep : cur.keep,
        deleteAfter: change.deleteAfter && ["never", "30", "90", "semester"].includes(change.deleteAfter) ? change.deleteAfter : cur.deleteAfter,
        ...(change.asked || cur.asked ? { asked: true } : {}),
      };
      return { text: JSON.stringify(made), result: made };
    });
    await this.cleanRecordings().catch(() => undefined);
    return next;
  }

  /** Sets when her semester ends (YYYY-MM-DD), for "delete after the semester"; "" clears it. */
  async setSemesterEnd(id: string, date: string): Promise<StudyCourse> {
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Object.assign(new Error("The date is YYYY-MM-DD."), { statusCode: 400 });
    return this.change(id, (d) => {
      if (date) d.course.semesterEnd = date;
      else delete d.course.semesterEnd;
      return d.course;
    });
  }

  /**
   * Builds her memory palace (design MemoryPalace): each of her spots gets one of the terms (in order) and a vivid
   * scene from the chat model that encodes its meaning; kept with the course.
   */
  async buildPalace(id: string, place: string, spots: string[], terms: Array<{ term: string; explain: string }>, signal?: AbortSignal): Promise<StudyPalace> {
    const d = await this.get(id);
    const pairs = spots.map((s) => String(s).replace(/\s+/g, " ").trim().slice(0, 60)).filter(Boolean).slice(0, 12).flatMap((spot, i) => (terms[i]?.term ? [{ spot, term: String(terms[i].term).slice(0, 120), explain: String(terms[i].explain ?? "").slice(0, 600) }] : []));
    if (pairs.length < 2) throw Object.assign(new Error("A palace needs at least two spots and two terms."), { statusCode: 400 });
    const raw = await this.ask(PALACE_PROMPT, pairs.map((p, i) => `${i + 1}. Spot: ${p.spot}\n   Term: ${p.term}\n   Meaning: ${p.explain}`).join("\n"), signal, d.course);
    const scenes = jsonIn(raw);
    const list = Array.isArray(scenes) ? scenes : [];
    const palace = cleanPalace({ place, items: pairs.map((p, i) => ({ ...p, scene: (list[i] as { scene?: unknown } | undefined)?.scene })), t: Date.now() });
    if (!palace || palace.items.length < pairs.length) throw Object.assign(new Error("The model did not write a scene for every spot. Try again."), { statusCode: 502 });
    await this.change(id, (now) => void (now.palace = palace));
    return palace;
  }

  /** Her sources library for a course (design Papers). */
  async sources(id: string): Promise<StudySource[]> {
    return (await this.get(id)).sources ?? [];
  }

  /**
   * Sources from a BibTeX or RIS file (exported from Zotero, Mendeley, EndNote or Google Scholar): each new one is
   * added, the ones she has already (same DOI or title) are skipped.
   *
   * @returns The list and how many were added.
   */
  async importSources(id: string, text: string): Promise<{ sources: StudySource[]; added: number; found: number }> {
    const t = String(text ?? "");
    const found = /^\s*TY {2}- /m.test(t) ? parseRis(t) : parseBibtex(t);
    if (!found.length) throw Object.assign(new Error("No sources were found in the file (send a BibTeX .bib or an RIS .ris file)."), { statusCode: 400 });
    return this.change(id, (d, unchanged) => {
      const list = [...(d.sources ?? [])];
      let added = 0;
      for (const s of found) {
        if (list.length >= 500) break;
        if (list.some((x) => (s.doi && x.doi?.toLowerCase() === s.doi.toLowerCase()) || x.title.toLowerCase() === s.title.toLowerCase())) continue;
        list.push({ ...s, id: `s${randomUUID().slice(0, 8)}`, t: Date.now() });
        added++;
      }
      if (added) d.sources = list;
      else unchanged();
      return { sources: list, added, found: found.length };
    });
  }

  /** Saves a paper to the course's sources (once: the same DOI or title is not added twice). */
  async addSource(id: string, raw: unknown): Promise<StudySource[]> {
    const [s] = cleanSources([raw]);
    return this.change(id, (d, unchanged) => {
      if (!s) throw Object.assign(new Error("A source needs a title."), { statusCode: 400 });
      const list = d.sources ?? [];
      const same = (x: StudySource) => (s.doi && x.doi?.toLowerCase() === s.doi.toLowerCase()) || x.title.toLowerCase() === s.title.toLowerCase();
      if (list.some(same)) unchanged();
      else {
        if (list.length >= 500) throw Object.assign(new Error("The library is full (500 sources)."), { statusCode: 409 });
        d.sources = [...list, { ...s, id: `s${randomUUID().slice(0, 8)}`, t: Date.now() }];
      }
      return d.sources ?? list;
    });
  }

  /** Removes a source. */
  async removeSource(id: string, sourceId: string): Promise<StudySource[]> {
    return this.change(id, (d) => {
      d.sources = (d.sources ?? []).filter((s) => s.id !== sourceId);
      if (!d.sources.length) delete d.sources;
      d.removed = [...(d.removed ?? []), sourceId].slice(-5000);
      return d.sources ?? [];
    });
  }

  /**
   * Real papers on a topic, or one by its DOI, from OpenAlex (open scholarly data, no key; only the words she typed
   * leave the computer).
   */
  async findPapers(q: string, signal?: AbortSignal): Promise<StudySource[]> {
    const doi = cleanDoi(q);
    const words = q.replace(/\s+/g, " ").trim().slice(0, 300);
    if (!doi && words.length < 2) return [];
    const select = "id,doi,title,display_name,publication_year,authorships,primary_location,biblio,open_access,best_oa_location,abstract_inverted_index,cited_by_count";
    const url = doi ? `https://api.openalex.org/works/doi:${encodeURIComponent(doi)}?select=${select}` : `https://api.openalex.org/works?search=${encodeURIComponent(words)}&per-page=12&select=${select}`;
    const r = await fetch(url, { headers: { "user-agent": "KesherAI (study sources)" }, redirect: "error", signal: signal ?? AbortSignal.timeout(20_000) }).catch(() => undefined);
    if (r?.status === 404) return [];
    if (!r?.ok) throw Object.assign(new Error("The paper search did not answer. Try again in a minute."), { statusCode: 502 });
    const text = await r.text();
    if (text.length > 6_000_000) throw Object.assign(new Error("The answer was too large."), { statusCode: 502 });
    return parseOpenAlex(JSON.parse(text) as unknown);
  }

  /** "What do the studies say": a short answer from these papers' abstracts only, each claim with its [n]. */
  async papersSay(id: string, question: string, papers: StudySource[], signal?: AbortSignal): Promise<string> {
    const d = await this.get(id);
    const list = cleanSources(papers).filter((p) => p.abstract).slice(0, 10);
    if (!list.length) throw Object.assign(new Error("None of these papers has an abstract to read."), { statusCode: 400 });
    const material = list.map((p, i) => `[${i + 1}] ${p.title} (${p.authors.slice(0, 3).join(", ")}${p.authors.length > 3 ? " et al." : ""}, ${p.year ?? "n.d."})\n${p.abstract}`).join("\n\n");
    // The abstracts are mostly English; a Hebrew question gets a Hebrew answer (found on the PC: it answered in English).
    const he = /[\u0590-\u05ff]/.test(question) || (!question.trim() && hebrewLecture(d.lectures[0]?.text ?? ""));
    return (await this.ask(`${PAPERS_PROMPT}${he ? " Write the whole answer in Hebrew (עברית), keeping technical terms in English in brackets." : ""}`, `Question: ${question.slice(0, 500)}\n\nPapers:\n${material}`, signal, d.course)).trim().slice(0, 6000);
  }

  /** Her study groups' links for a course (design StudyTogether): the whole list, checked. */
  async setGroups(id: string, raw: unknown): Promise<StudyCourse> {
    const g = cleanGroupLinks(raw);
    return this.change(id, (d) => {
      if (g.length) d.course.groups = g;
      else delete d.course.groups;
      return d.course;
    });
  }

  /** Deletes kept recordings whose time has come (on start, daily, and when the choice changes). */
  async cleanRecordings(now = Date.now()): Promise<number> {
    const settings = await this.recordingSettings();
    if (settings.deleteAfter === "never") return 0;
    let n = 0;
    for (const c of await this.list()) {
      const d = await this.get(c.id).catch(() => undefined);
      if (!d) continue;
      const end = semesterEnd(d);
      for (const l of d.lectures) {
        if (!l.recording || !recordingExpired(l.recording, settings, end, now)) continue;
        await this.removeRecording(d.course.id, l.id).catch(() => undefined);
        n++;
      }
    }
    return n;
  }

  /** Sets the course's exam date (YYYY-MM-DD), or clears it with "". */
  async setExam(id: string, date: string): Promise<StudyCourse> {
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Object.assign(new Error("The date is YYYY-MM-DD."), { statusCode: 400 });
    return this.change(id, (d) => {
      if (date) d.course.examDate = date;
      else delete d.course.examDate;
      return d.course;
    });
  }

  /**
   * Which model writes for this course: "auto" (the best Hebrew model on this computer, else the active chat model),
   * or a model id. Empty goes back to auto.
   */
  async setModel(id: string, model: string): Promise<StudyCourse> {
    const m = model.trim().slice(0, 300);
    return this.change(id, (d) => {
      if (m && m !== "auto" && !/^[\w.-]+\/[^\s]+$/.test(m)) throw Object.assign(new Error("No such model."), { statusCode: 400 });
      if (!m || m === "auto") delete d.course.model;
      else d.course.model = m;
      return d.course;
    });
  }

  /** Sets a course's field (the student's choice; "" lets KesherAI guess again). */
  async setField(id: string, field: string): Promise<StudyCourse> {
    return this.change(id, (d) => {
      if (field && !STUDY_FIELDS.some((f) => f.id === field)) throw Object.assign(new Error("No such field."), { statusCode: 400 });
      if (field) {
        d.course.field = field;
        d.course.fieldChosen = true;
      } else {
        delete d.course.fieldChosen;
        const guess = detectField(d.course.name, d.lectures.map((x) => `${x.title} ${x.text.slice(0, 3000)}`).join(" "));
        if (guess) d.course.field = guess;
        else delete d.course.field;
      }
      return d.course;
    });
  }

  /** Removes a course and everything in it. */
  async removeCourse(id: string): Promise<void> {
    await this.courseFile(id).remove();
    await rm(this.recDir(id), { recursive: true, force: true }).catch(() => undefined);
    await rm(this.imgDir(id), { recursive: true, force: true }).catch(() => undefined);
    this.cache.delete(id);
    await this.owned("removed").update((text) => {
      const gone = this.readRemoved(text);
      return { ...(gone.includes(id) ? {} : { text: JSON.stringify([...gone, id].slice(-2000)) }), result: undefined };
    });
  }

  /** Courses deleted on this computer (a sync from the phone does not bring them back). */
  private async removedCourses(): Promise<string[]> {
    return this.readRemoved(await this.owned("removed").read());
  }

  private readRemoved(text: string | undefined): string[] {
    return arr<string>(text === undefined ? [] : (JSON.parse(text) as unknown), 2000);
  }

  /**
   * Two-way sync with the phone: each course it sends is merged with this computer's copy (both kept, minus what
   * either deleted), and every course here comes back to it.
   *
   * @param courses - The phone's courses (checked by cleanCourseData).
   * @param removedCourses - Courses deleted on the phone.
   * @returns All courses here after the merge, and the courses deleted on either side.
   */
  async sync(courses: unknown[], removedCourses: unknown[], timetable?: unknown, grades?: unknown): Promise<{ courses: CourseData[]; removedCourses: string[]; timetable: Timetable; grades: Grades }> {
    for (const id of arr<string>(removedCourses, 2000)) if (typeof id === "string" && /^[a-z0-9-]{8,40}$/.test(id)) await this.removeCourse(id);
    const gone = new Set(await this.removedCourses());
    for (const raw of arr<unknown>(courses, 500)) {
      const theirs = cleanCourseData(raw);
      if (!theirs || gone.has(theirs.course.id)) continue;
      let made: { merged: CourseData; had: Set<string> } | undefined;
      await this.courseFile(theirs.course.id).update((text) => {
        // A damaged file stays as it is: the phone keeps its copy.
        const mine = text === undefined ? undefined : readCourse(text);
        made = undefined;
        if (text !== undefined && !mine) return { result: undefined };
        made = { merged: mine ? mergeCourseData(mine, theirs) : theirs, had: new Set(mine?.lectures.map((l) => l.id) ?? []) };
        return { text: JSON.stringify(made.merged), result: undefined };
      });
      this.cache.delete(theirs.course.id);
      if (!made) continue;
      const { merged, had } = made;
      // Lectures recorded on the phone and not summarized there: the computer does the heavy work by itself.
      for (const l of merged.lectures) if (!had.has(l.id) && !l.summary && l.text.length > 200) this.summarizeLater(merged.course.id, l.id);
    }
    const all = [];
    for (const c of await this.list()) all.push(await this.get(c.id));
    // The timetable: the copy changed later wins (the phone's own, or this computer's).
    let table = await this.timetable();
    const theirs = timetable === undefined ? undefined : cleanTimetable(timetable);
    if (theirs?.t && theirs.t > (table.t ?? 0)) table = await this.setTimetable({ ...theirs, remind: table.remind, phone: table.phone }, undefined, theirs.t);
    // Her grades: the same rule (the phone keeps its own copy, for the phone alone).
    let marks = await this.grades();
    const theirMarks = grades === undefined ? undefined : cleanGrades(grades);
    if (theirMarks?.t && theirMarks.t > (marks.t ?? 0)) marks = await this.setGrades(theirMarks, theirMarks.t);
    return { courses: all, removedCourses: [...gone], timetable: table, grades: marks };
  }

  /** Adds a lecture's text (typed, pasted, or a transcript). */
  async addLecture(id: string, p: { title?: string; text: string; date?: string; youtube?: string }): Promise<StudyLecture> {
    const text = String(p.text ?? "").slice(0, 400_000);
    const lecture = await this.change(id, (d) => {
      if (!text.trim()) throw Object.assign(new Error("The lecture has no text."), { statusCode: 400 });
      const made: StudyLecture = { id: randomUUID(), title: (p.title ?? "").trim().slice(0, 200) || `${d.lectures.length + 1}`, date: /^\d{4}-\d{2}-\d{2}$/.test(p.date ?? "") ? p.date! : new Date().toISOString().slice(0, 10), text, ...(p.youtube && /^[\w-]{11}$/.test(p.youtube) ? { youtube: p.youtube } : {}) };
      d.lectures.push(made);
      if (!d.course.fieldChosen) {
        const guess = detectField(d.course.name, d.lectures.map((x) => `${x.title} ${x.text.slice(0, 3000)}`).join(" "));
        if (guess) d.course.field = guess;
      }
      return made;
    });
    await this.logActivity("lectures").catch(() => undefined);
    return lecture;
  }

  /**
   * Saves a web page (or the part she selected) to a course (design SaveToCourse): as a new lecture that keeps the
   * page's address, or added to the end of a lecture she picked, under a line naming the page.
   */
  async clipToCourse(id: string, p: { title?: string; url?: string; text: string; lectureId?: string }): Promise<StudyLecture> {
    const url = /^https?:\/\//.test(p.url ?? "") ? String(p.url).slice(0, 2000) : undefined;
    const text = String(p.text ?? "").trim().slice(0, 200_000);
    if (!text) throw Object.assign(new Error("Nothing to save: the page has no text."), { statusCode: 400 });
    if (p.lectureId) {
      return this.change(id, (d) => {
        const l = this.lecture(d, p.lectureId!);
        l.text = `${l.text.trimEnd()}\n\n--- ${(p.title ?? "").trim().slice(0, 200) || url || "Web"}${url && p.title ? ` (${url})` : ""} ---\n${text}`.slice(0, 400_000);
        return l;
      });
    }
    const lecture = await this.addLecture(id, { title: p.title, text });
    if (!url) return lecture;
    return this.change(id, (d) => Object.assign(this.lecture(d, lecture.id), { web: url }));
  }

  /** Changes a lecture's title, date or text. */
  async updateLecture(id: string, lectureId: string, p: Partial<Pick<StudyLecture, "title" | "date" | "text" | "summary" | "notes" | "readPos">>): Promise<StudyLecture> {
    return this.change(id, (d) => {
      const l = this.lecture(d, lectureId);
      if (typeof p.title === "string") l.title = p.title.trim().slice(0, 200) || l.title;
      if (typeof p.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(p.date)) l.date = p.date;
      if (typeof p.text === "string" && p.text.trim()) l.text = p.text.slice(0, 400_000);
      if (typeof p.summary === "string") l.summary = p.summary.slice(0, 100_000);
      if (typeof p.readPos === "number" && Number.isInteger(p.readPos) && p.readPos >= 0) l.readPos = Math.min(p.readPos, l.text.length);
      if (typeof p.notes === "string") {
        if (p.notes.trim()) l.notes = p.notes.slice(0, 50_000);
        else delete l.notes;
        l.notesT = Date.now();
      }
      return l;
    });
  }

  /** Removes a lecture (its cards stay, without the link). */
  async removeLecture(id: string, lectureId: string): Promise<void> {
    await this.get(id);
    // The course first: a save that is refused leaves the recording and the video where they are.
    await this.change(id, (d) => {
      d.lectures = d.lectures.filter((l) => l.id !== lectureId);
      d.removed = [...(d.removed ?? []), lectureId].slice(-5000);
      for (const c of d.cards) if (c.lectureId === lectureId) delete c.lectureId;
    });
    await rm(join(this.recDir(id), `${lectureId.replace(/[^\w-]/g, "")}.audio`), { force: true }).catch(() => undefined);
    await rm(this.videoPath(id, lectureId), { force: true }).catch(() => undefined);
  }

  private lecture(d: CourseData, lectureId: string): StudyLecture {
    const l = d.lectures.find((x) => x.id === lectureId);
    if (!l) throw Object.assign(new Error("No such lecture."), { statusCode: 404 });
    return l;
  }

  /**
   * The text of a file for a new lecture: slides (PowerPoint), a PDF, a Word file or a text file are read here; a
   * photo (the whiteboard, a notebook page, a slide on screen) is read by the chat model, which must see pictures.
   *
   * @param name - The file's name (its type comes from the extension).
   * @param data - Its bytes (at most 50 MB).
   * @returns The text, with page or slide marks, and a title from the file name.
   */
  async extract(name: string, data: Buffer, signal?: AbortSignal): Promise<{ title: string; text: string }> {
    const ext = (/\.[a-z0-9]+$/i.exec(name)?.[0] ?? "").toLowerCase();
    const title = name.replace(/\.[^.]+$/, "").slice(0, 200);
    const bad = (msg: string) => Object.assign(new Error(msg), { statusCode: 400 });
    if (data.length > 50 * 1024 * 1024) throw bad("The file is larger than 50 MB.");
    const pictures: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };
    if (pictures[ext]) {
      const m = this.visionModel?.() ?? this.model();
      if (!m) throw Object.assign(new Error("Choose a chat model first (Models page)."), { statusCode: 409 });
      const r = await m.turn(
        {
          messages: [
            { role: "system", content: "You read photos of study material (a whiteboard, a notebook page, a slide, a book page). Write out every word exactly, in its own language, keeping the order, headings, lists and numbers. Describe each drawing, diagram, graph or table in words, inside [square brackets]. Add nothing that is not in the photo. If you cannot see a picture, answer only: NO-IMAGE." },
            { role: "user", content: `The photo: ${name}`, images: [{ mimeType: pictures[ext]!, data: data.toString("base64") }] },
          ],
          tools: [],
        },
        signal ?? AbortSignal.timeout(300_000),
        () => undefined,
      );
      const text = r.text.trim();
      if (!text || /^NO-IMAGE/.test(text)) throw bad("The chosen chat model cannot see pictures. Choose a model with vision (for example Gemma 3 or Qwen-VL), or send the slides as a PDF.");
      return { title, text: text.slice(0, 400_000) };
    }
    if (![".pdf", ".pptx", ".docx", ".epub", ".odt", ".odp", ".txt", ".md", ".srt", ".vtt"].includes(ext)) throw bad("This kind of file cannot be read: send a PDF, PowerPoint, Word, an EPUB book, a LibreOffice file, text or a photo.");
    const doc = await documentText(data, name);
    // A PDF with text on some pages and none on others: text as Markdown, pictures only where needed.
    if (ext === ".pdf") {
      const routed = await this.readRoutedPdf(data, doc.pages, signal);
      if (routed) return { title, text: routed };
    }
    // Each page or slide keeps its number (a lecture's "slide 12" can be found again).
    const text = doc.pages.map((p, i) => [i + 1, p.trim()] as const).filter(([, p]) => p).map(([n, p]) => (doc.pages.length > 1 ? `— ${n} —\n${p}` : p)).join("\n\n");
    if (!text.trim() && ext === ".pdf") return { title, text: await this.readScannedPdf(data, signal) };
    if (!text.trim()) throw bad("The file has no text.");
    return { title, text: text.slice(0, 400_000) };
  }

  /**
   * A scanned PDF (design ScannedPdf, students part 29 #8): Windows renders its pages; each is read by Windows' Hebrew
   * OCR when the language pack is there, else by the vision model (slower, so fewer pages). Pages keep their marks.
   */
  private async readScannedPdf(data: Buffer, signal?: AbortSignal): Promise<string> {
    const bad = (msg: string) => Object.assign(new Error(msg), { statusCode: 400 });
    const r = await renderPdfPages(data, 60);
    if (!r) throw bad("This PDF has no text in it (a scan), and it could not be opened as pictures here. Send photos of its pages instead.");
    const { read, vision } = await this.readPageImages(r.pages, r.numbers, signal);
    if (!read.size) throw bad("No text was found on the PDF's pages.");
    const out = [...read].map(([n, text]) => `— ${n} —\n${text}`);
    const count = vision ? Math.min(r.pages.length, 15) : r.pages.length;
    const note = r.total > count ? `\n\n(${count} of ${r.total} pages were read.)` : "";
    return `${out.join("\n\n")}${note}`.slice(0, 400_000);
  }

  /**
   * The PDF router (pdf-router.ts): a PDF with a text layer on some pages and none on others (a book with scanned
   * plates) keeps the text as Markdown and reads only the picture pages (OCR, or the vision model). Windows only, as
   * rendering is; elsewhere, or when nothing can be rendered, the text pages alone are returned.
   *
   * @param data - The PDF.
   * @param pages - Its pages' text layers.
   * @returns The text, or undefined when the router has nothing to add (every page has text, or none does).
   */
  private async readRoutedPdf(data: Buffer, pages: string[], signal?: AbortSignal): Promise<string | undefined> {
    const plan = planPdf(data, pages);
    if (!plan.imagePages.length || plan.imagePages.length + plan.skipped === plan.pages.length) return undefined;
    const r = await renderPdfPages(data, plan.imagePages.length, plan.imagePages).catch(() => undefined);
    const { read } = r ? await this.readPageImages(r.pages, r.numbers, signal) : { read: new Map<number, string>() };
    return mergePlan(plan, read).slice(0, 400_000);
  }

  /**
   * Reads page pictures: Windows' Hebrew OCR when its language pack is there, else the vision model (slower, so only
   * the first 15). Shared by the scanned-PDF path and the PDF router.
   *
   * @param pictures - The page pictures.
   * @param numbers - The page number of each picture.
   * @returns The text per page number (pages that gave none are left out) and whether the vision model was used.
   */
  private async readPageImages(pictures: Buffer[], numbers: number[], signal?: AbortSignal): Promise<{ read: Map<number, string>; vision: boolean }> {
    const read = new Map<number, string>();
    let vision = false;
    for (let i = 0; i < pictures.length; i++) {
      if (signal?.aborted) break;
      let text: string | undefined;
      if (!vision) {
        const o = await ocrText(pictures[i]!, true);
        if (o.why === "no-language") vision = true;
        else text = o.text;
      }
      if (vision) {
        if (i >= 15) break;
        text = (await this.extract(`page-${numbers[i]}.png`, pictures[i]!, signal).catch(() => undefined))?.text;
      }
      if (text?.trim()) read.set(numbers[i]!, text.trim());
    }
    return { read, vision };
  }

  /** Her group project board for a course (design GroupProject). */
  async project(id: string): Promise<StudyProject | null> {
    return (await this.get(id)).project ?? null;
  }

  /** Saves her board (title and tasks; the share key stays as it is). */
  async saveProject(id: string, raw: unknown): Promise<StudyProject | null> {
    const p = cleanProject(raw);
    return this.change(id, (d) => {
      if (!p) delete d.project;
      else d.project = { ...p, t: Date.now(), ...(d.project?.token ? { token: d.project.token } : {}) };
      if (!d.project?.token) delete d.project?.token;
      return d.project ?? null;
    });
  }

  /** Shares the board with teammates (a new key), or stops sharing it. */
  async shareProject(id: string, on: boolean): Promise<StudyProject> {
    const token = on ? randomBytes(16).toString("base64url") : undefined;
    return this.change(id, (d) => {
      const p = d.project ?? { title: d.course.name, tasks: [], t: Date.now() };
      if (token) p.token = token;
      else delete p.token;
      return (d.project = { ...p, t: Date.now() });
    });
  }

  /** The board a teammate's link opens (by its key), with its course's id. */
  async projectByToken(token: string): Promise<{ id: string; course: string; project: StudyProject } | undefined> {
    if (!/^[\w-]{16,40}$/.test(token)) return undefined;
    for (const d of await this.allData()) if (d.project?.token === token) return { id: d.course.id, course: d.course.name, project: d.project };
    return undefined;
  }

  /** A teammate adds a task, takes one, or marks one done (through the link). */
  async projectTeamChange(token: string, change: { action: string; id?: string; text?: string; who?: string }): Promise<StudyProject> {
    const found = await this.projectByToken(token);
    if (!found) throw Object.assign(new Error("This board is not shared."), { statusCode: 404 });
    return this.change(found.id, (d) => {
      // Sharing may have stopped since the key was looked up.
      const p = d.project;
      if (p?.token !== token) throw Object.assign(new Error("This board is not shared."), { statusCode: 404 });
      const tasks = [...p.tasks];
      const who = cleanProject({ tasks: [{ text: "x", who: change.who }] })?.tasks[0]?.who;
      const i = tasks.findIndex((x) => x.id === change.id);
      if (change.action === "add") {
        const t = cleanProject({ tasks: [{ text: change.text, ...(who ? { who } : {}) }] })?.tasks[0];
        if (!t || tasks.length >= 100) throw Object.assign(new Error("Write the task."), { statusCode: 400 });
        tasks.push({ ...t, id: `t${randomBytes(6).toString("hex")}` });
      } else if (change.action === "claim" && i >= 0) {
        if (who) tasks[i] = { ...tasks[i]!, who };
        else { const { who: _w, ...rest } = tasks[i]!; tasks[i] = rest; }
      } else if (change.action === "done" && i >= 0) {
        const { done: _d, ...rest } = tasks[i]!;
        tasks[i] = tasks[i]!.done ? rest : { ...rest, done: true };
      } else throw Object.assign(new Error("Unknown change."), { statusCode: 400 });
      return (d.project = { ...p, tasks, t: Date.now() });
    });
  }

  /** Academic English practice from her English text (design AcademicEnglish): questions and hard words. */
  async englishPractice(text: string, signal?: AbortSignal): Promise<EnglishPractice> {
    const t = text.replace(/\s+/g, " ").trim();
    if ((t.match(/[A-Za-z]/g) ?? []).length < 200) throw Object.assign(new Error("Paste an English text of at least a paragraph."), { statusCode: 400 });
    const r = cleanEnglish(jsonIn(await this.ask(ENGLISH_PROMPT, t.slice(0, 8000), signal, undefined, 12_000)));
    if (!r.questions.length) throw Object.assign(new Error("The model did not write questions. Try again."), { statusCode: 502 });
    return r;
  }

  /** A presentation rehearsal (design Rehearse): her numbers, and the model's feedback against her lectures. */
  async rehearse(id: string, text: string, seconds: number, target: number, signal?: AbortSignal): Promise<{ stats: ReturnType<typeof speechStats>; feedback: string }> {
    const d = await this.get(id);
    const said = text.replace(/\s+/g, " ").trim().slice(0, 30_000);
    if (said.length < 20) throw Object.assign(new Error("Say a little more first."), { statusCode: 400 });
    const stats = speechStats(said, Math.max(1, Math.round(seconds)));
    const passages = findPassages(d.lectures, said.slice(0, 2000), 6000).map((p) => `[${p.title}]\n${p.text}`).join("\n\n");
    const nums = `Seconds: ${Math.round(seconds)}${target ? ` (her time: ${target} minutes)` : ""}. Words: ${stats.words}. Words a minute: ${stats.wpm}. Filler words: ${stats.fillers.map((f) => `${f.word} ×${f.n}`).join(", ") || "none"} (${stats.fillerShare}% of the words).`;
    const feedback = (await this.ask(REHEARSE_PROMPT, `${nums}\n\nHer talk:\n${said}\n\nLecture passages:\n${passages || "(none match)"}`, signal, d.course, 8000)).trim();
    return { stats, feedback };
  }

  /** A letter to the lecturer or the secretariat (design Letters), drafted for her to check and send herself. */
  async letter(id: string, kind: LetterKind, p: { to?: string; details?: string; name?: string }, signal?: AbortSignal): Promise<{ subject: string; body: string }> {
    const d = await this.get(id);
    const k = LETTER_KINDS.includes(kind) ? kind : "other";
    const text = await this.ask(letterPrompt(k), `Course: ${d.course.name}\nTo: ${String(p.to ?? "").slice(0, 120) || "(the lecturer)"}\nHer name: ${String(p.name ?? "").slice(0, 80) || "(not given)"}\nHer details: ${String(p.details ?? "").slice(0, 2000) || "(none)"}`, signal, d.course, 8000);
    return parseLetter(text);
  }

  /** Her classes read from a photo or screenshot of her weekly schedule by the vision model (design TimetablePhoto). */
  async timetableFromPhoto(image: Buffer, mime: string, signal?: AbortSignal): Promise<ReadClass[]> {
    if (image.length > 12 * 1024 * 1024) throw Object.assign(new Error("The picture is too large."), { statusCode: 400 });
    const m = this.visionModel?.() ?? this.model();
    if (!m) throw Object.assign(new Error("Choose a chat model first (Models page)."), { statusCode: 409 });
    const r = await m.turn({ messages: [{ role: "system", content: TIMETABLE_PHOTO_PROMPT }, { role: "user", content: "The schedule:", images: [{ mimeType: /^image\/(png|jpeg|webp)$/.test(mime) ? mime : "image/jpeg", data: image.toString("base64") }] }], tools: [] }, signal ?? AbortSignal.timeout(300_000), () => undefined);
    if (/^NO-IMAGE/.test(r.text.trim())) throw Object.assign(new Error("The chosen chat model cannot see pictures. Choose a model with vision."), { statusCode: 400 });
    return cleanReadClasses(jsonIn(r.text));
  }

  /** Writes the lecture's spoken review (an audio overview) from its summary, or its text, and keeps it. */
  async audioOverview(id: string, lectureId: string, signal?: AbortSignal): Promise<StudyLecture> {
    const d = await this.get(id);
    const l = this.lecture(d, lectureId);
    const material = l.summary ? `Summary:\n${l.summary}\n\nThe lecture (start):\n${l.text.slice(0, 20_000)}` : l.text.slice(0, 40_000);
    const he = hebrewLecture(l.text);
    const say = async (extra: string) => (await this.ask(`${AUDIO_PROMPT}${extra}`, `Lecture: ${l.title}\n\n${material}`, signal, d.course)).replace(/[#*_`>|]/g, "").trim().slice(0, 20_000);
    let text = await say(he ? " Write it in Hebrew." : "");
    // Some local models answer in English whatever they are told (found on the PC): once more, Hebrew first.
    if (he && latinMostly(text)) text = await say(" Answer in Hebrew only (עברית), every sentence.");
    return this.change(id, (now) => Object.assign(this.lecture(now, lectureId), { audio: text }));
  }

  /** The lecture's review as a talk between two hosts (design Podcast), written once and kept. */
  async podcast(id: string, lectureId: string, signal?: AbortSignal): Promise<StudyLecture> {
    const d = await this.get(id);
    const l = this.lecture(d, lectureId);
    const material = l.summary ? `Summary:\n${l.summary}\n\nThe lecture (start):\n${l.text.slice(0, 20_000)}` : l.text.slice(0, 40_000);
    const he = hebrewLecture(l.text);
    // Hebrew: said in the system and the user turn, with a Hebrew first line to follow (found on the PC: Gemma wrote
    // the talk in English twice when told only in English).
    const heRule = " Write the whole talk in Hebrew (עברית), every line. The hosts are נועה (A) and איתי (B). The first line looks like: A: שלום! היום נדבר על …";
    const say = async (extra: string) => (await this.ask(`${PODCAST_PROMPT}${extra}`, `${he ? "כתבו את כל השיחה בעברית.\n\n" : ""}Lecture: ${l.title}\n\n${material}${he ? "\n\nהשיחה (בעברית):\nA:" : ""}`, signal, d.course)).trim().replace(/^(?![AB]\s*:)/, he ? "A: " : "").slice(0, 20_000);
    let text = await say(he ? heRule : "");
    if (he && latinMostly(text)) text = await say(`${heRule} Answer in Hebrew only; an English line is a mistake.`);
    if (parsePodcast(text).length < 4) throw Object.assign(new Error("The model did not write a talk between two hosts. Try again."), { statusCode: 502 });
    return this.change(id, (now) => Object.assign(this.lecture(now, lectureId), { podcast: text }));
  }

  /** A video overview of a lecture: narrated slides made once by the chat model and kept (design VideoOverview). */
  async videoOverview(id: string, lectureId: string, signal?: AbortSignal): Promise<StudyLecture> {
    const d = await this.get(id);
    const l = this.lecture(d, lectureId);
    const material = l.summary ? `Summary:\n${l.summary}\n\nThe lecture (start):\n${l.text.slice(0, 16_000)}` : l.text.slice(0, 30_000);
    const he = hebrewLecture(l.text);
    const make = async (extra: string) => parseVideoSlides(jsonIn(await this.ask(`${VIDEO_PROMPT}${extra}`, `Lecture: ${l.title}\n\n${material}`, signal, d.course)));
    let slides = await make(he ? " Write every title, bullet and narration in Hebrew." : "");
    if (he && latinMostly(slides.map((x) => `${x.title} ${x.bullets.join(" ")} ${x.say}`).join(" "))) slides = await make(" Answer in Hebrew only (עברית): every title, bullet and narration.");
    if (slides.length < 2) throw Object.assign(new Error("The model did not write the slides in the expected form; try again or pick another model."), { statusCode: 502 });
    return this.change(id, (now) => Object.assign(this.lecture(now, lectureId), { video: slides }));
  }

  /** The course as a file to share with classmates (its material, without her history). */
  async exportCourse(id: string): Promise<SharedCourse> {
    return shareCourse(await this.get(id));
  }

  /** A shared course file opened as a new course of her own (checked like a synced course). */
  async importCourse(file: unknown): Promise<StudyCourse> {
    const opened = openSharedCourse(file, () => randomUUID(), (now) => JSON.parse(JSON.stringify(createEmptyCard(now))) as Record<string, unknown>);
    const d = opened && cleanCourseData(opened);
    if (!d) throw Object.assign(new Error("This is not a shared KesherAI course file."), { statusCode: 400 });
    await this.create(d);
    return d.course;
  }

  /**
   * The course's tutor: answers a question from her own lectures only, naming the lecture of each fact.
   *
   * @param id - The course.
   * @param question - Her question.
   * @param history - The conversation so far (last few turns are kept).
   * @returns The answer and the lectures it drew on.
   */
  async askCourse(id: string, question: string, history: Array<{ role: "user" | "assistant"; content: string }> = [], signal?: AbortSignal, mode: "ask" | "study" | "homework" = "ask"): Promise<{ answer: string; sources: Array<{ lectureId: string; title: string }> }> {
    if (!question.trim() && mode !== "study") throw Object.assign(new Error("Ask a question."), { statusCode: 400 });
    const d = await this.get(id);
    const m = this.model(d.course.model);
    if (!m) throw Object.assign(new Error("Choose a chat model first (Models page)."), { statusCode: 409 });
    // The same messages as the phone's tutor (shared): answers from her lectures, or study mode asking her.
    const hint = d.course.field ? FIELD_HINT[d.course.field] : undefined;
    const he = /[\u0590-\u05ff]/.test(`${question} ${d.lectures[0]?.text.slice(0, 400) ?? ""}`);
    const say = async (messages: TutorMessage[]) => this.turnFit(m, messages, signal ?? AbortSignal.timeout(300_000));
    const sourcesOf = (passages: StudyPassage[]) => {
      const seen = new Set<string>();
      return passages.filter((p) => !seen.has(p.lectureId) && seen.add(p.lectureId)).map((p) => ({ lectureId: p.lectureId, title: p.title, ...(p.page ? { page: p.page } : {}) }));
    };
    // Study mode, her answer: graded first as a plain verdict (our words, by her lecture), then the next question.
    const asked = [...history].reverse().find((h) => h.role === "assistant")?.content;
    if (mode === "study" && question.trim() && asked) {
      const g = gradeMessages({ lectures: d.lectures, tutorQuestion: asked, answer: question });
      const line = gradeLine(await say(g.messages), he);
      if (line) {
        const next = tutorMessages({ lectures: d.lectures, question: "", history: [...history, { role: "user", content: question }, { role: "assistant", content: line }], mode, hint });
        return { answer: `${line}\n\n${cleanScript((await say(next.messages)).trim(), he)}`, sources: sourcesOf(g.passages) };
      }
    }
    const { messages, passages } = tutorMessages({ lectures: d.lectures, question, history, mode, hint });
    const text = mode === "homework" ? await this.turnWithCalculate(m, messages, signal ?? AbortSignal.timeout(300_000)) : await say(messages);
    return { answer: cleanScript(text.trim(), he), sources: sourcesOf(passages) };
  }

  /**
   * Reads a syllabus's text (from /api/study/extract) with the chat model: exams, assignments and weekly topics, for
   * her to confirm. Nothing is saved here.
   */
  async readSyllabus(text: string, signal?: AbortSignal): Promise<StudySyllabus> {
    const t = text.trim().slice(0, 60_000);
    if (!t) throw Object.assign(new Error("The syllabus has no text."), { statusCode: 400 });
    const raw = await this.ask(SYLLABUS_PROMPT(dayKey(Date.now())), t, signal ?? AbortSignal.timeout(300_000), undefined, 30_000);
    const s = parseSyllabus(raw);
    if (!s) throw Object.assign(new Error("No dates or topics were found in the syllabus."), { statusCode: 422 });
    return s;
  }

  /**
   * Keeps the syllabus she confirmed; the course's exam date becomes its next exam when none was set.
   */
  async setSyllabus(id: string, raw: unknown): Promise<StudySyllabus | null> {
    const s = raw === null ? undefined : parseSyllabus(raw);
    return this.change(id, (d) => {
      if (s) d.syllabus = s;
      else delete d.syllabus;
      const today = dayKey(Date.now());
      const next = s?.exams.find((e) => e.date >= today);
      if (next && (!d.course.examDate || d.course.examDate < today)) d.course.examDate = next.date;
      return s ?? null;
    });
  }

  /**
   * Keeps a past exam's text for practice tests like it.
   *
   * @param id - The course.
   * @param p - Its title and text (from a file or photo, read by extract).
   */
  async addPastExam(id: string, p: { title?: string; text?: string }): Promise<StudyPastExam> {
    const text = String(p.text ?? "").trim().slice(0, 200_000);
    if (!text) throw Object.assign(new Error("The past exam has no text."), { statusCode: 400 });
    const e = { id: randomUUID(), title: String(p.title ?? "").trim().slice(0, 200) || "Past exam", text, t: Date.now() };
    return this.change(id, (d) => {
      (d.pastExams ??= []).push(e);
      if (d.pastExams.length > 50) d.pastExams.splice(0, d.pastExams.length - 50);
      return e;
    });
  }

  /** Removes a past exam (and keeps it from coming back with a sync). */
  async removePastExam(id: string, examId: string): Promise<void> {
    await this.change(id, (d) => {
      d.pastExams = (d.pastExams ?? []).filter((e) => e.id !== examId);
      d.removed = [...(d.removed ?? []), examId].slice(-5000);
    });
  }

  /**
   * Translates a piece of a live lecture transcript (live captions in the other language).
   *
   * @param text - Half a minute of transcript.
   * @param to - he or en.
   */
  async translate(text: string, to: "he" | "en", signal?: AbortSignal): Promise<{ text: string }> {
    const t = text.trim().slice(0, 4000);
    if (!t) return { text: "" };
    const out = await this.ask(TRANSLATE_PROMPT(to), t, signal ?? AbortSignal.timeout(90_000));
    return { text: cleanScript(out.trim(), to === "he") };
  }

  /**
   * Explains a passage she selected in a lecture.
   *
   * @param id - The course.
   * @param lectureId - The lecture.
   * @param selection - The selected text.
   * @param kind - explain, simple or example.
   */
  async explainPassage(id: string, lectureId: string, selection: string, kind: "explain" | "simple" | "example", signal?: AbortSignal): Promise<{ text: string }> {
    if (!selection.trim()) throw Object.assign(new Error("Select some text first."), { statusCode: 400 });
    const d = await this.get(id);
    const m = this.model(d.course.model);
    if (!m) throw Object.assign(new Error("Choose a chat model first (Models page)."), { statusCode: 409 });
    const messages = explainMessages({ selection, lecture: this.lecture(d, lectureId), kind, hint: d.course.field ? FIELD_HINT[d.course.field] : undefined });
    const text = await this.turnFit(m, messages, signal ?? AbortSignal.timeout(180_000));
    return { text: cleanScript(text.trim(), /[\u0590-\u05ff]/.test(selection)) };
  }

  /** Cards from the "term :: meaning" lines of a lecture's notes (design NoteCards); lines already made are skipped. */
  async cardsFromNotes(id: string, lectureId: string): Promise<{ added: number }> {
    return this.change(id, (d, unchanged) => {
      const l = this.lecture(d, lectureId);
      const have = new Set(d.cards.map((c) => c.front.trim().toLowerCase()));
      let added = 0;
      for (const n of noteCards(l.notes ?? "")) {
        if (have.has(n.front.toLowerCase())) continue;
        const c = createEmptyCard(new Date());
        d.cards.push({ id: randomUUID(), front: n.front, back: n.back, format: "text", lectureId, createdAt: Date.now(), due: c.due.toISOString(), fsrs: fromCard(c) });
        have.add(n.front.toLowerCase());
        added++;
      }
      if (!added) unchanged();
      return { added };
    });
  }

  /** Her hard cards (design HardCards): forgotten three times or more. */
  async leeches(id: string): Promise<Array<{ card: StudyCard; lapses: number }>> {
    const d = await this.get(id);
    return leechCards(d.cards, d.reviews).slice(0, 50);
  }

  /**
   * Fixes a hard card (design HardCards) with the chat model, from the card and its lecture: simpler (the card
   * rewritten), split (new small cards in its place) or a memory hook (its answer with a hook). New cards start fresh.
   */
  async fixLeech(id: string, cardId: string, how: LeechFix, signal?: AbortSignal): Promise<StudyCard[]> {
    const d = await this.get(id);
    const card = d.cards.find((c) => c.id === cardId);
    if (!card) throw Object.assign(new Error("No such card."), { statusCode: 404 });
    if (!LEECH_PROMPT[how]) throw Object.assign(new Error("Unknown fix."), { statusCode: 400 });
    const passage = findPassages(d.lectures.filter((l) => !card.lectureId || l.id === card.lectureId), `${card.front} ${card.back}`, 2500).map((p) => p.text).join("\n");
    const raw = await this.ask(LEECH_PROMPT[how], `Card: ${card.front}\nAnswer: ${card.back}${passage ? `\n\nLecture passage:\n${passage}` : ""}`, signal ?? AbortSignal.timeout(180_000), d.course);
    const list = jsonIn(raw);
    const made = (Array.isArray(list) ? list : []).flatMap((x) => {
      const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
      const front = typeof o.front === "string" ? o.front.trim().slice(0, 2000) : "";
      const back = typeof o.back === "string" ? o.back.trim().slice(0, 6000) : "";
      return front && back ? [{ front, back }] : [];
    }).slice(0, how === "split" ? 4 : 1);
    if (!made.length) throw Object.assign(new Error("The model did not write a card. Try again."), { statusCode: 502 });
    return this.change(id, (fresh) => {
      const i = fresh.cards.findIndex((c) => c.id === cardId);
      if (i < 0) throw Object.assign(new Error("No such card."), { statusCode: 404 });
      const old = fresh.cards[i]!;
      const cards: StudyCard[] = made.map((m) => {
        const c = createEmptyCard(new Date());
        return { id: randomUUID(), front: m.front, back: m.back, format: old.format, ...(old.kind ? { kind: old.kind } : {}), ...(old.lectureId ? { lectureId: old.lectureId } : {}), createdAt: Date.now(), due: c.due.toISOString(), fsrs: fromCard(c) };
      });
      fresh.cards.splice(i, 1, ...cards);
      fresh.removed = [...(fresh.removed ?? []), cardId].slice(-5000);
      return cards;
    });
  }

/**
   * Why a missed card's answer is right, in a sentence or two, from her lecture.
   *
   * @param id - The course.
   * @param cardId - The card she got wrong.
   * @returns The explanation.
   */
  async explainCard(id: string, cardId: string, signal?: AbortSignal): Promise<{ text: string }> {
    const d = await this.get(id);
    const card = d.cards.find((c) => c.id === cardId);
    if (!card) throw Object.assign(new Error("No such card."), { statusCode: 404 });
    const passage = findPassages(d.lectures.filter((l) => !card.lectureId || l.id === card.lectureId), `${card.front} ${card.back}`, 2500).map((p) => p.text).join("\n");
    const text = await this.ask(MISSED_PROMPT, `Card: ${card.front}\nAnswer: ${card.back}${passage ? `\n\nLecture passage:\n${passage}` : ""}`, signal ?? AbortSignal.timeout(120_000), d.course);
    return { text: text.trim() };
  }

  /**
   * A model turn that fits the model's context: on "Context size has been exceeded" the older history goes first
   * (keeping the system message and the last two), then the longest message is cut to a half; at most three more tries.
   */
  private async turnFit(m: NonNullable<Model>, messages: TutorMessage[], signal: AbortSignal): Promise<string> {
    let list = messages;
    for (let tries = 0; ; tries++) {
      try {
        return (await m.turn({ messages: list as never, tools: [] }, signal, () => undefined)).text;
      } catch (err) {
        if (tries >= 3 || signal.aborted || !/context (size|length|window)|exceed|n_ctx|too many tokens/i.test((err as Error).message)) throw err;
        const sys = list.filter((x) => x.role === "system");
        const rest = list.filter((x) => x.role !== "system");
        if (rest.length > 2) list = [...sys, ...rest.slice(-2)];
        else {
          const longest = list.reduce((a, x, i) => (String(x.content).length > String(list[a]!.content).length ? i : a), 0);
          list = list.map((x, i) => (i === longest ? { ...x, content: `${String(x.content).slice(0, Math.floor(String(x.content).length / 2))}\n\n[The rest was cut to fit the model's memory.]` } : x));
        }
      }
    }
  }

  /**
   * A homework turn with the `calculate` tool offered, so the numbers of a step-by-step explanation are computed and
   * not guessed. A model or server that cannot take tools (or fails on the way) answers as a plain turn instead.
   */
  private async turnWithCalculate(m: NonNullable<Model>, messages: TutorMessage[], signal: AbortSignal): Promise<string> {
    const tool = calculateTools()[0]!;
    const list: AgentMessage[] = messages.map((x, i) => ({ role: x.role, content: i === 0 ? `${x.content}\n${CALC_RULE}` : x.content }));
    try {
      for (let round = 0; round < 5; round++) {
        const r = await m.turn({ messages: list, tools: round < 4 ? [tool.spec] : [] }, signal, () => undefined);
        if (!r.toolCalls?.length) {
          if (r.text.trim()) return r.text;
          break;
        }
        list.push({ role: "assistant", content: r.text, toolCalls: r.toolCalls });
        for (const call of r.toolCalls) {
          const out = call.name === tool.spec.name ? (await tool.run(call.arguments, undefined as never)).output : `No tool named ${call.name}.`;
          list.push({ role: "tool", content: out, toolCallId: call.id, toolName: call.name });
        }
      }
    } catch (err) {
      if (signal.aborted) throw err;
    }
    return this.turnFit(m, messages, signal);
  }

  /**
   * One question to the chat model. `maxChars` stops a model that runs on (found on the PC: a quiz of 4 questions
   * still writing after 10000 tokens) and returns what it wrote so far.
   */
  private async ask(system: string, user: string, signal?: AbortSignal, course?: StudyCourse | string, maxChars = 60_000): Promise<string> {
    // The course's own model (a Hebrew one, chosen per course), else the active chat model.
    const field = typeof course === "string" ? course : course?.field;
    const m = this.model(typeof course === "object" ? course.model : undefined);
    if (field && FIELD_HINT[field]) system = `${system}\n${FIELD_HINT[field]}`;
    if (!m) throw Object.assign(new Error("Choose a chat model first (Models page)."), { statusCode: 409 });
    const stop = new AbortController();
    const outer = signal ?? AbortSignal.timeout(600_000);
    if (outer.aborted) stop.abort();
    else outer.addEventListener("abort", () => stop.abort(), { once: true });
    // A context that is too small for the material (a local model; Hebrew takes many tokens): the material is cut to a
    // half, then a quarter, keeping its start (the instructions and the first lectures) - one place for every Study
    // feature, after "Context size has been exceeded" on the PC (2026-11-18).
    let text = user;
    for (let tries = 0; ; tries++) {
      let so = "";
      try {
        const r = await m.turn({ messages: [{ role: "system", content: system }, { role: "user", content: text }], tools: [] }, stop.signal, (d) => {
          so += d;
          if (so.length > maxChars && !stop.signal.aborted) stop.abort();
        });
        return r.text;
      } catch (err) {
        // Stopped for running on (not by her or the timeout): what it wrote is the answer.
        if (so.length > maxChars && !outer.aborted) return so;
        if (tries >= 2 || outer.aborted || text.length < 4000 || !/context (size|length|window)|exceed|n_ctx|too many tokens/i.test((err as Error).message)) throw err;
        text = `${text.slice(0, Math.floor(text.length / 2))}\n\n[The rest was cut to fit the model's memory.]`;
      }
    }
  }

  /** Writes a lecture's summary, terms and diagram (long lectures: piece by piece, then together). */
  async summarize(id: string, lectureId: string, signal?: AbortSignal): Promise<StudyLecture> {
    const d = await this.get(id);
    const l = this.lecture(d, lectureId);
    // No chat model: a summary and key terms by plain rules from her own text, labelled as such (study-offline.ts).
    if (!this.model(d.course.model)) {
      const summary = extractiveSummary(l.text);
      if (!summary) throw Object.assign(new Error("Not enough text to summarize. Add more to the lecture, or choose a chat model."), { statusCode: 400 });
      return this.change(id, (now) => {
        const at = this.lecture(now, lectureId);
        at.summary = summary;
        at.terms = offlineTerms(at.text);
        at.summaryOffline = true;
        delete at.diagram;
        return at;
      });
    }
    const parts = pieces(l.text);
    let material = l.text;
    if (parts.length > 1) {
      const notes: string[] = [];
      for (const [i, p] of parts.entries()) notes.push(await this.ask(`Write detailed notes of this part of a lecture: every idea, term, number and example. ${LANG} ${ONLY_MATERIAL}`, `Part ${i + 1} of ${parts.length}:\n\n${p}`, signal, d.course));
      material = notes.join("\n\n");
    }
    const raw = await this.ask(SUMMARY_PROMPT, `Lecture: ${l.title}\n\n${material.slice(0, 60_000)}`, signal, d.course);
    const j = jsonIn(raw) as { summary?: string; terms?: StudyTerm[]; diagram?: string; picture?: string } | undefined;
    const terms = Array.isArray(j?.terms) ? j!.terms.filter((t) => t && t.term && t.explain).slice(0, 80).map((t) => ({ term: String(t.term).slice(0, 120), ...(t.en ? { en: String(t.en).slice(0, 120) } : {}), explain: String(t.explain).slice(0, 400) })) : [];
    const diagram = String(j?.diagram ?? "").replace(/^```(?:mermaid)?\s*|```$/g, "").trim();
    const picture = String(j?.picture ?? "").replace(/[^\x20-\x7e]/g, "").trim().slice(0, 80);
    const done = await this.change(id, (now) => {
      const at = this.lecture(now, lectureId);
      at.summary = (j?.summary ?? raw).slice(0, 100_000);
      delete at.summaryOffline;
      at.terms = terms;
      if (diagram) at.diagram = diagram.slice(0, 8000);
      else delete at.diagram;
      if (picture) at.picture = picture;
      return at;
    });
    await this.logActivity("summaries").catch(() => undefined);
    return done;
  }

  /** Runs one of her field's tools on text she pasted, or on the course's lectures. */
  async runTool(id: string, toolId: string, text: string, signal?: AbortSignal): Promise<{ text: string }> {
    const d = await this.get(id);
    const tool = STUDY_TOOLS.find((t) => t.id === toolId);
    if (!tool) throw Object.assign(new Error("No such tool."), { statusCode: 404 });
    let input: string;
    if (tool.input === "course" || tool.input === "both") {
      if (!d.lectures.length) throw Object.assign(new Error("Add a lecture first."), { statusCode: 400 });
      // "both": what she asked, then the lectures that match it best (all of them when she asked nothing).
      const ask = text.trim().slice(0, 1000);
      if (tool.input === "both" && ask) {
        const hits = findPassages(d.lectures, ask, 36_000);
        input = `She asks: ${ask}\n\nFrom her lectures:\n${hits.length ? hits.map((x) => `### ${x.title}\n${x.text}`).join("\n\n") : toolMaterial(d.lectures)}`;
      } else input = toolMaterial(d.lectures);
    } else {
      input = text.trim().slice(0, 40_000);
      if (input.length < 10) throw Object.assign(new Error("Paste the text first."), { statusCode: 400 });
    }
    const out = await this.ask(tool.prompt, input, signal, d.course, 40_000);
    // A whole answer wrapped in a ```markdown fence (seen on the PC) showed the fence as text.
    const plain = out.trim().replace(/^```[a-z]*\s*\n([\s\S]*?)\n?```$/i, "$1");
    // The answer's own language decides the cleaning (an English paper gets a Hebrew analysis).
    return { text: cleanScript(plain.trim(), /[\u0590-\u05ff]/.test(plain)).slice(0, 40_000) };
  }

  /**
   * Free pictures (diagrams and photos) from Wikimedia Commons for a lecture's topic, fetched here and sent as data:
   * copies (the page never loads pictures from another site), each with its licence and author.
   */
  async lecturePictures(id: string, lectureId: string, signal?: AbortSignal, kind: StudyMediaKind = "image"): Promise<{ query: string; pictures: StudyPicture[] }> {
    const d = await this.get(id);
    const l = this.lecture(d, lectureId);
    // The searches in order until one finds something (see pictureQueries).
    let query = "";
    let found: StudyPicture[] = [];
    for (const q of pictureQueries(l)) {
      query = q;
      const res = await fetch(commonsSearchUrl(q, 480, kind), { headers: { "user-agent": "KesherAI (https://github.com/Deadchu-R/KesherAI; local app)" }, signal: AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(20_000)]) });
      if (!res.ok) throw Object.assign(new Error(`Wikimedia answered ${res.status}.`), { statusCode: 502 });
      found = relevantPictures(parseCommonsPictures(await res.json(), 8, kind), q);
      if (found.length) break;
    }
    const got = await Promise.all(found.map(async (p) => {
      try {
        if (kind === "gif") {
          // An animation: GIF bytes, checked like a picture (Commons only, no redirects, 3 MB at most, a real GIF).
          const r = await fetch(p.src, { headers: { "user-agent": "KesherAI (https://github.com/Deadchu-R/KesherAI; local app)" }, redirect: "error", signal: AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(30_000)]) });
          const bytes = new Uint8Array(await r.arrayBuffer());
          if (!r.ok || bytes.length > 3 * 1024 * 1024 || String.fromCharCode(...bytes.slice(0, 4)) !== "GIF8") return undefined;
          return { ...p, src: `data:image/gif;base64,${Buffer.from(bytes).toString("base64")}` };
        }
        const pic = await downloadPicture({ url: p.src, width: 0, height: 0, page: p.page, license: p.license, artist: p.artist, from: "commons" }, { maxBytes: 1024 * 1024, ...(signal ? { signal } : {}) });
        return { ...p, src: `data:${pic.mimeType};base64,${Buffer.from(pic.data).toString("base64")}` };
      } catch {
        return undefined;
      }
    }));
    return { query, pictures: got.filter((p): p is StudyPicture => !!p) };
  }

  /** Searches all her courses (lectures, summaries, notes, cards, terms). */
  async search(q: string): Promise<StudyHit[]> {
    const rows = await this.list();
    const all = await Promise.all(rows.map((r) => this.get(r.id)));
    return searchStudy(all, q);
  }

  /**
   * Grows the course's one summary by topic from lectures summarized since it was last written (a few at a time:
   * call again while `more` is true).
   */
  async courseSummary(id: string, signal?: AbortSignal): Promise<{ summary: StudyCourseSummary; more: boolean }> {
    const d = await this.get(id);
    if (!d.lectures.some((l) => l.summary?.trim())) throw Object.assign(new Error("Summarize at least one lecture first."), { statusCode: 400 });
    // No chat model: one topic per lecture by plain rules (study-offline.ts), labelled as such.
    if (!this.model(d.course.model)) {
      return this.change(id, (now, unchanged) => {
        const off = offlineCourseSummary(now);
        if (off) now.courseSummary = off;
        else unchanged();
        return { summary: off ?? now.courseSummary!, more: false };
      });
    }
    const inp = courseSummaryInput(d);
    if (!inp) return { summary: d.courseSummary!, more: false };
    // A summary is about as long as what it is made from; much past that the model is running on (found on the PC).
    const raw = await this.ask(COURSE_SUMMARY_PROMPT, inp.user, signal, d.course, Math.min(120_000, Math.max(6000, Math.round(inp.user.length * 1.6))));
    const s = parseCourseSummary(raw, d.courseSummary, inp.ids);
    if (!s) throw Object.assign(new Error("The model did not write a summary. Try again."), { statusCode: 502 });
    return this.change(id, (fresh) => {
      fresh.courseSummary = s;
      return { summary: s, more: !!courseSummaryInput(fresh) };
    });
  }

  /** Makes flashcards from a lecture, studied in one format. */
  async makeCards(id: string, lectureId: string, p: { format?: StudyFormat; count?: number; cloze?: boolean; highlights?: boolean; range?: { from: number; to: number } }, signal?: AbortSignal): Promise<StudyCard[]> {
    const d = await this.get(id);
    const l = this.lecture(d, lectureId);
    // From her highlights (students part 27 #5): only the ones not made into cards yet, a card or two each.
    const marked = p.highlights ? (l.highlights ?? []).filter((h) => !h.carded) : [];
    if (p.highlights && !marked.length) throw Object.assign(new Error("No new highlights to make cards from."), { statusCode: 400 });
    const format: StudyFormat = STUDY_FORMATS.includes(p.format as StudyFormat) ? p.format! : "text";
    const count = p.highlights ? Math.min(40, Math.max(1, Math.round(marked.length * 1.5))) : Math.max(3, Math.min(40, Number(p.count) || 12));
    // A portion she just read (design Portions): cards from it alone.
    const part = p.range && Number.isInteger(p.range.from) && Number.isInteger(p.range.to) && p.range.to > p.range.from ? l.text.slice(Math.max(0, p.range.from), Math.min(l.text.length, p.range.to, p.range.from + 40_000)) : "";
    const material = part ? part : p.highlights ? `What the student highlighted (each with its page and her note); write the cards about these only, using the lecture below for context:\n${marked.map((h) => `- ${h.page ? `(p. ${h.page}) ` : ""}${h.text}${h.note ? ` [her note: ${h.note}]` : ""}`).join("\n")}\n\nThe lecture:\n${l.text.slice(0, 20_000)}` : (l.summary && l.text.length > 24_000 ? `${l.summary}\n\nTerms: ${(l.terms ?? []).map((t) => `${t.term}${t.en ? ` (${t.en})` : ""}: ${t.explain}`).join("; ")}` : l.text).slice(0, 40_000);
    const raw = await this.ask(p.cloze ? CLOZE_PROMPT : `${CARDS_PROMPT}\n${FORMAT_HINT[format]}`, `Write ${count} cards.\n\nLecture: ${l.title}\n\n${material}`, signal, d.course);
    const list = jsonIn(raw);
    if (!Array.isArray(list)) throw Object.assign(new Error("The model did not return cards. Try again, or another model."), { statusCode: 502 });
    const now = new Date();
    const made: StudyCard[] = [];
    for (const x of list as Array<{ front?: string; back?: string; kind?: string }>) {
      if (!x?.front || !x.back) continue;
      // A blank card without its blank (or giving its answer away) is not one.
      if (p.cloze && (!/_{3,}/.test(String(x.front)) || String(x.front).includes(String(x.back).trim()))) continue;
      const c = createEmptyCard(now);
      made.push({ id: randomUUID(), front: String(x.front).slice(0, 2000), back: String(x.back).slice(0, 6000), format, ...(x.kind ? { kind: String(x.kind).slice(0, 30) } : {}), lectureId, createdAt: now.getTime(), due: c.due.toISOString(), fsrs: fromCard(c) });
      if (made.length >= count) break;
    }
    if (!made.length && (p.cloze || p.highlights)) throw Object.assign(new Error("The model did not return usable cards. Try again, or another model."), { statusCode: 502 });
    const carded = new Set(marked.map((h) => h.id));
    return this.change(id, (now) => {
      this.lecture(now, lectureId);
      now.cards.push(...made);
      for (const h of this.lecture(now, lectureId).highlights ?? []) if (carded.has(h.id)) h.carded = true;
      return made;
    });
  }

  /**
   * A question during a recording (students part 27 #8, like StudyFetch's LiveLecture): answered from the transcript
   * so far only, short, with the minute when the transcript has marks.
   */
  async askLive(id: string, question: string, transcript: string, signal?: AbortSignal): Promise<string> {
    const q = question.trim().slice(0, 600);
    if (!q) throw Object.assign(new Error("Ask a question."), { statusCode: 400 });
    if (!transcript.trim()) throw Object.assign(new Error("Nothing has been transcribed yet: wait for the first half minute."), { statusCode: 400 });
    const d = await this.get(id);
    const he = /[\u0590-\u05FF]/.test(q);
    const raw = await this.ask(
      `A student is in class, recording the lecture, and asks about what was said so far. Answer from the transcript below only, in two or three short sentences${he ? ", in Hebrew" : ""}; quote the lecturer's words briefly when it helps and give the minute ([mm:ss]) when the transcript has it. If the transcript does not cover it, say it was not said yet (or not caught) — never answer from general knowledge.`,
      `The transcript so far (the newest at the end):\n${transcript.slice(-30_000)}\n\nHer question: ${q}`,
      signal,
      d.course,
      40_000,
    );
    return raw.replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim();
  }

  /**
   * The lecture's slides (design SlidesSync, students part 28 #1): a PowerPoint or PDF she adds; each slide's text is
   * kept and lined up with the minute of the recording where it is talked about.
   */
  async addSlides(id: string, lectureId: string, name: string, data: Buffer): Promise<StudySlide[]> {
    const ext = (/\.[a-z0-9]+$/i.exec(name)?.[0] ?? "").toLowerCase();
    if (ext !== ".pptx" && ext !== ".pdf") throw Object.assign(new Error("Add the slides as a PowerPoint (.pptx) or a PDF."), { statusCode: 400 });
    if (data.length > 60 * 1024 * 1024) throw Object.assign(new Error("The file is larger than 60 MB."), { statusCode: 400 });
    const pages = (await documentText(data, name)).pages.map((p) => p.replace(/^Slide \d+\n/, "").trim()).slice(0, 300);
    if (!pages.some(Boolean)) throw Object.assign(new Error("No text was found in the slides (pictures only)."), { statusCode: 400 });
    return this.change(id, (d) => {
      const l = this.lecture(d, lectureId);
      const at = alignSlides(pages, stampedChunks(l.text));
      l.slides = pages.map((text, i) => ({ n: i + 1, text: text.slice(0, 2000), ...(at[i] !== undefined ? { sec: at[i] } : {}) }));
      return l.slides;
    });
  }

  /** Removes the lecture's slides. */
  async removeSlides(id: string, lectureId: string): Promise<void> {
    await this.change(id, (d) => void delete this.lecture(d, lectureId).slides);
  }

  /**
   * Every note she wrote in the course (design TimeNotes): her notes on moments of recordings and videos and her
   * highlights with a note (newest first), and the notes beside each lecture's summary, each with its lecture.
   */
  async notes(id: string): Promise<{ notes: Array<StudyHighlight & { lectureId: string; title: string }>; written: Array<{ lectureId: string; title: string; text: string }> }> {
    const d = await this.get(id);
    return {
      notes: d.lectures.flatMap((l) => (l.highlights ?? []).filter((h) => h.at !== undefined || h.note).map((h) => ({ ...h, lectureId: l.id, title: l.title }))).sort((a, b) => b.t - a.t),
      // The notes she wrote beside each lecture's summary.
      written: d.lectures.filter((l) => l.notes?.trim()).map((l) => ({ lectureId: l.id, title: l.title, text: l.notes!.slice(0, 4000) })),
    };
  }

  /** Saves her highlights in a lecture (the whole list, checked). */
  async setHighlights(id: string, lectureId: string, raw: unknown): Promise<StudyHighlight[]> {
    return this.change(id, (d) => {
      const l = this.lecture(d, lectureId);
      l.highlights = cleanHighlights(raw);
      if (!l.highlights.length) delete l.highlights;
      return l.highlights ?? [];
    });
  }

  /**
   * Teach-back (the Feynman technique, design TeachBack): her explanation of a topic checked against the lecture —
   * what she got right, what she left out (each with a card she can add), what is wrong, a score and a tip.
   */
  async teachBack(id: string, lectureId: string, topic: string, explanation: string, signal?: AbortSignal): Promise<TeachBackResult> {
    if (explanation.trim().length < 20) throw Object.assign(new Error("Explain it in a few sentences first."), { statusCode: 400 });
    const d = await this.get(id);
    const l = this.lecture(d, lectureId);
    const material = l.summary ? `Summary:\n${l.summary}\n\nThe lecture:\n${l.text.slice(0, 20_000)}` : l.text.slice(0, 30_000);
    const he = hebrewLecture(`${explanation} ${l.text.slice(0, 2000)}`);
    const r = parseTeachBack(jsonIn(await this.ask(`${TEACH_BACK_PROMPT}${he ? " Write it all in Hebrew." : ""}`, `Lecture: ${l.title}\n\n${material}\n\nTopic: ${topic.slice(0, 200) || l.title}\n\nHer explanation:\n${explanation.slice(0, 6000)}`, signal, d.course)));
    if (!r) throw Object.assign(new Error("The model did not check it in the expected form; try again or pick another model."), { statusCode: 502 });
    return r;
  }

  /**
   * The writing coach (design WritingCoach): feedback on her assignment, outline, draft or revision, with passages of
   * her course's lectures as the evidence she could use. It never writes the work for her.
   */
  async writingFeedback(id: string, p: { stage: WritingStage; text: string; assignment?: string }, signal?: AbortSignal): Promise<WritingFeedback> {
    const text = p.text.trim();
    if (text.length < 30) throw Object.assign(new Error("Write or paste a few sentences first."), { statusCode: 400 });
    const d = await this.get(id);
    const passages = findPassages(d.lectures, `${p.assignment ?? ""} ${text}`.slice(0, 4000), 6000);
    const material = passages.length ? passages.map((x) => `[${x.title}]\n${x.text}`).join("\n\n---\n\n") : "(No lecture passage matches.)";
    const he = hebrewLecture(text);
    const user = `${p.assignment?.trim() ? `The assignment:\n${p.assignment.trim().slice(0, 4000)}\n\n` : ""}Her text:\n<<<\n${text.slice(0, 20_000)}\n>>>\n\nPassages from her course's lectures:\n${material}`;
    const r = parseWritingFeedback(jsonIn(await this.ask(`${WRITING_PROMPT(p.stage)}${he ? " Write it all in Hebrew." : ""}`, user, signal, d.course)), text);
    if (!r) throw Object.assign(new Error("The coach did not answer in the expected form; try again or pick another model."), { statusCode: 502 });
    return r;
  }

  /** Where a lecture's kept video is (her MP4, or one brought from Panopto/Kaltura). */
  videoPath(id: string, lectureId: string): string {
    return join(this.recDir(id), `${lectureId.replace(/[^\w-]/g, "")}.video`);
  }

  /** Keeps a video file with a lecture (moved into the course's recordings folder). */
  async keepVideo(id: string, lectureId: string, file: string, mime: string, from?: string): Promise<StudyLecture> {
    this.lecture(await this.get(id), lectureId);
    await mkdir(this.recDir(id), { recursive: true });
    const dest = this.videoPath(id, lectureId);
    await rename(file, dest).catch(async () => {
      await copyFile(file, dest);
      await rm(file, { force: true });
    });
    const videoFile = { mime: /^video\/(mp4|webm|quicktime|x-matroska)$/.test(mime) ? mime : "video/mp4", bytes: (await stat(dest)).size, ...(from ? { from: from.slice(0, 200) } : {}) };
    return this.change(id, (d) => Object.assign(this.lecture(d, lectureId), { videoFile }));
  }

  /**
   * A video lecture's chapters, each with a summary and a question at its end (design VideoLecture), from the
   * transcript's minute marks; kept with the lecture.
   */
  async makeChapters(id: string, lectureId: string, signal?: AbortSignal): Promise<StudyLecture> {
    const d = await this.get(id);
    const l = this.lecture(d, lectureId);
    const length = lastStamp(l.text);
    if (!length) throw Object.assign(new Error("This lecture's text has no minute marks (it did not come from a video)."), { statusCode: 400 });
    const he = hebrewLecture(l.text);
    const ask = async (extra: string) => parseChapters(jsonIn(await this.ask(`${CHAPTERS_PROMPT}${extra}`, `Video: ${l.title}\nLength: ${Math.round(length / 60)} minutes\n\nTranscript:\n${l.text.slice(0, 60_000)}`, signal, d.course)), length + 30);
    let chapters = await ask(he ? " Write it all in Hebrew." : "");
    if (he && latinMostly(chapters.map((c) => `${c.title} ${c.summary}`).join(" "))) chapters = await ask(" Answer in Hebrew only (עברית).");
    if (chapters.length < 2) throw Object.assign(new Error("The model did not split the video in the expected form; try again or pick another model."), { statusCode: 502 });
    return this.change(id, (now) => Object.assign(this.lecture(now, lectureId), { chapters: chapters }));
  }

  /** Adds a card by hand. */
  async addCard(id: string, p: { front: string; back: string; format?: StudyFormat; kind?: string; lectureId?: string }): Promise<StudyCard> {
    return this.change(id, (d) => {
      if (!p.front?.trim() || !p.back?.trim()) throw Object.assign(new Error("A card needs a front and a back."), { statusCode: 400 });
      const c = createEmptyCard(new Date());
      const card: StudyCard = { id: randomUUID(), front: p.front.slice(0, 2000), back: p.back.slice(0, 6000), format: STUDY_FORMATS.includes(p.format as StudyFormat) ? p.format! : "text", ...(p.kind ? { kind: p.kind.slice(0, 30) } : {}), ...(p.lectureId ? { lectureId: p.lectureId } : {}), createdAt: Date.now(), due: c.due.toISOString(), fsrs: fromCard(c) };
      d.cards.push(card);
      return card;
    });
  }

  /** Where a course's pictures are (image occlusion cards). */
  private imgDir(id: string): string {
    if (!/^[\w-]{1,80}$/.test(id)) throw Object.assign(new Error("No such course."), { statusCode: 404 });
    return join(this.dir, "images", id);
  }

  /**
   * Image occlusion cards (students part 28 #2, like Anki and RemNote): the picture is kept once in the course's
   * folder; each box she drew becomes a card that hides it (the others hidden too) and asks what is there.
   *
   * @param p - The picture (PNG/JPEG/WebP, base64, at most 8 MB), its boxes with optional labels, and the lecture.
   */
  async addOcclusion(id: string, p: { image: string; mime: string; boxes: unknown; lectureId?: string; title?: string }): Promise<StudyCard[]> {
    const ext = ({ "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" } as Record<string, string>)[p.mime];
    if (!ext) throw Object.assign(new Error("A PNG, JPEG or WebP picture."), { statusCode: 400 });
    const data = Buffer.from(p.image, "base64");
    if (!data.length || data.length > 8 * 1024 * 1024) throw Object.assign(new Error("The picture is empty or larger than 8 MB."), { statusCode: 400 });
    const boxes = cleanBoxes(p.boxes);
    if (!boxes.length) throw Object.assign(new Error("Draw at least one box over what to hide."), { statusCode: 400 });
    await this.get(id);
    const name = `${randomUUID()}.${ext}`;
    await mkdir(this.imgDir(id), { recursive: true });
    await writeFile(join(this.imgDir(id), name), data);
    const now = new Date();
    const title = (p.title ?? "").trim().slice(0, 200);
    return this.change(id, (d) => {
      const made = boxes.map((b, i): StudyCard => {
        const c = createEmptyCard(now);
        return {
          id: randomUUID(),
          front: `🖼 ${title || "?"} — ${i + 1}/${boxes.length}`,
          back: b.label || `#${i + 1}`,
          format: "diagram",
          kind: "anatomy",
          ...(p.lectureId && d.lectures.some((l) => l.id === p.lectureId) ? { lectureId: p.lectureId } : {}),
          createdAt: now.getTime(),
          due: c.due.toISOString(),
          fsrs: fromCard(c),
          occlusion: { image: name, boxes, i },
        };
      });
      d.cards.push(...made);
      return made;
    });
  }

  /** A course picture (for its occlusion cards). */
  async image(id: string, name: string): Promise<{ data: Buffer; mime: string }> {
    if (!/^[\w-]{1,80}\.(png|jpg|webp)$/.test(name)) throw Object.assign(new Error("No such picture."), { statusCode: 404 });
    const data = await readFile(join(this.imgDir(id), name)).catch(() => undefined);
    if (!data) throw Object.assign(new Error("No such picture."), { statusCode: 404 });
    return { data, mime: name.endsWith(".png") ? "image/png" : name.endsWith(".webp") ? "image/webp" : "image/jpeg" };
  }

  /** The course's cards with their schedules and reviews, as a deck file (a backup, or a move between devices). */
  async exportDeckFile(id: string): Promise<ReturnType<typeof exportDeck>> {
    const d = await this.get(id);
    return exportDeck(d.course.name, d.cards, d.reviews);
  }

  /** Adds the cards of a deck file, with their progress, to the course; cards already there are skipped. */
  async importDeckFile(id: string, raw: unknown): Promise<{ added: number; skipped: number }> {
    const deck = parseDeck(raw);
    if (!deck) throw Object.assign(new Error("This is not a KesherAI deck file."), { statusCode: 400 });
    return this.change(id, (d, unchanged) => {
      const m = mergeDeck(d.cards, d.reviews, deck, () => randomUUID());
      if (m.cards.length > 20_000) throw Object.assign(new Error("A course holds 20000 cards at most."), { statusCode: 400 });
      if (m.added) {
        d.cards = m.cards;
        d.reviews = m.reviews;
      } else unchanged();
      return { added: m.added, skipped: m.skipped };
    });
  }

  /**
   * Cards from an Anki or Quizlet export (tab, semicolon or comma separated), added as new cards; the same card
   * (front and back) already in the course is skipped.
   */
  async importCards(id: string, text: string): Promise<{ added: number; skipped: number }> {
    return this.change(id, (d, unchanged) => {
      const have = new Set(d.cards.map((c) => `${c.front}\u0000${c.back}`));
      let added = 0;
      let skipped = 0;
      for (const x of cardsFromTsv(text)) {
        if (have.has(`${x.front}\u0000${x.back}`)) { skipped++; continue; }
        have.add(`${x.front}\u0000${x.back}`);
        const c = createEmptyCard(new Date());
        d.cards.push({ id: randomUUID(), front: x.front, back: x.back, format: "text", createdAt: Date.now(), due: c.due.toISOString(), fsrs: fromCard(c) });
        added++;
      }
      if (d.cards.length > 20_000) throw Object.assign(new Error("A course holds 20000 cards at most."), { statusCode: 400 });
      if (!added) unchanged();
      return { added, skipped };
    });
  }

  /** Removes a card. */
  async removeCard(id: string, cardId: string): Promise<void> {
    await this.change(id, (d) => {
      d.cards = d.cards.filter((c) => c.id !== cardId);
      d.removed = [...(d.removed ?? []), cardId].slice(-5000);
    });
  }

  /** @returns Cards due now, earliest first (at most `limit`). */
  async due(id: string, limit = 50, backlog = false): Promise<StudyCard[]> {
    const d = await this.get(id);
    // Today's portion of a backlog: the young and most recently due cards first (design BackOnTrack).
    if (backlog) return backlogOrder(cardsToReview(d, Date.now(), 100_000)).slice(0, limit);
    return cardsToReview(d, Date.now(), limit);
  }

  /** The scheduler for a course's target retention. */
  private schedulerFor(retention: number): ReturnType<typeof fsrs> {
    let s = this.schedulers.get(retention);
    if (!s) this.schedulers.set(retention, s = fsrs(generatorParameters({ request_retention: retention })));
    return s;
  }

  /**
   * Sets the course's desired retention (the share of cards she should still remember when they come back). Always her
   * own choice, from the card's "apply" button or its list; nothing sets it by itself. The default (0.90) clears it.
   * @param id the course
   * @param value 0.80 to 0.95 (kept inside that range)
   */
  async setRetention(id: string, value: number): Promise<StudyCourse> {
    if (typeof value !== "number" || !Number.isFinite(value)) throw Object.assign(new Error("The target is a number from 0.80 to 0.95."), { statusCode: 400 });
    return this.change(id, (d) => {
      const v = clampRetention(value);
      if (v === courseRetention(undefined)) delete d.course.retention;
      else d.course.retention = v;
      d.course.retentionAt = Date.now();
      return d.course;
    });
  }

  /** Records a review (1 again … 4 easy) and schedules the card's next one. */
  async review(id: string, cardId: string, rating: number, sure?: boolean): Promise<StudyCard> {
    if (!isGrade(rating)) throw Object.assign(new Error("Rating is 1 to 4."), { statusCode: 400 });
    return this.change(id, (d) => {
      const card = d.cards.find((c) => c.id === cardId);
      if (!card) throw Object.assign(new Error("No such card."), { statusCode: 404 });
      const now = new Date();
      const before = toCard(card);
      const elapsedDays = before.last_review ? Math.floor((now.getTime() - before.last_review.getTime()) / 86_400_000) : 0;
      const next = this.schedulerFor(courseRetention(d.course)).next(before, now, rating).card;
      card.fsrs = fromCard(next);
      card.due = next.due.toISOString();
      d.reviews.push({ cardId, t: now.getTime(), rating, format: card.format, ...(card.kind ? { kind: card.kind } : {}), elapsedDays, ...(typeof sure === "boolean" ? { sure } : {}) });
      if (d.reviews.length > 50_000) d.reviews.splice(0, d.reviews.length - 50_000);
      return card;
    });
  }

  /** Makes a multiple-choice quiz from chosen lectures (or the weak ones, or all). */
  async makeQuiz(id: string, p: { lectureIds?: string[]; count?: number; weak?: boolean; style?: "licensing" | "past"; kind?: "open" | "case"; level?: StudyLevel; mock?: StudyMock }, signal?: AbortSignal): Promise<StudyQuiz> {
    const d = await this.get(id);
    let chosen = d.lectures.filter((l) => !p.lectureIds?.length || p.lectureIds.includes(l.id));
    if (p.weak) {
      // Mastery (cards and quizzes) when there is enough of it, else quiz results alone.
      const mastery = topicMastery(d.cards, d.reviews, d.quizzes).filter((m) => m.mastery < 80);
      const weak = new Set((mastery.length ? mastery.map((m) => m.lectureId) : weakLectures(d.quizzes).filter((w) => w.correct < 0.8).map((w) => w.lectureId)).slice(0, 4));
      if (weak.size) chosen = chosen.filter((l) => weak.has(l.id));
    }
    if (!chosen.length) throw Object.assign(new Error("Add a lecture first."), { statusCode: 400 });
    const count = Math.max(p.mock ? 1 : 3, Math.min(p.style === "licensing" || p.mock ? 60 : 30, Number(p.count) || 10));
    // No chat model: fill-in-the-blank questions by plain rules from her notes, graded by code like any quiz.
    if (!this.model(d.course.model) && !p.kind && !p.style) {
      const questions = clozeQuestions(chosen.map((l) => ({ id: l.id, title: l.title, text: l.text, ...(l.summary ? { summary: l.summary } : {}) })), count, Date.now());
      if (!questions.length) throw Object.assign(new Error("Not enough material for a quiz without a model. Add more text to the lectures, or choose a chat model."), { statusCode: 400 });
      const quiz: StudyQuiz = { id: randomUUID(), t: Date.now(), questions, offline: true, ...(p.level ? { level: p.level } : {}), ...(p.mock ? { mock: p.mock } : {}) };
      return this.keepQuiz(id, quiz);
    }
    const materialOf = (total: number) => {
      const budget = Math.floor(total / chosen.length);
      return chosen.map((l, i) => `### Lecture ${i + 1}: ${l.title}\n${(l.text.length > budget && l.summary ? l.summary : l.text).slice(0, budget)}`).join("\n\n");
    };
    const material = materialOf(48_000);
    // One more try with a third of the material and fewer questions when the first gives nothing usable or the
    // model's context is full (the fault log on the PC: "did not return usable questions" with a local model).
    const again = async <T,>(first: () => Promise<T[]>, second: () => Promise<T[]>): Promise<T[]> => {
      let got: T[] = [];
      try { got = await first(); } catch (err) { if (signal?.aborted || !/context|exceed|did not return|n_ctx/i.test((err as Error).message)) throw err; }
      return got.length ? got : second();
    };
    const level = p.level && p.level !== "normal" ? `\n${LEVEL_RULE[p.level]}` : "";
    if (p.kind) {
      // Open or case questions: fewer (each is answered in writing), graded later against a model answer.
      const n = Math.min(count, 10);
      const open = async (m: string, k: number) => parseOpenQuestions(await this.ask(`${OPEN_QUIZ_PROMPT(p.kind!)}${level}`, `Write exactly ${k} questions, then stop.\n\n${m}`, signal, d.course, k * 1800 + 2000), chosen.map((l) => l.id), k);
      const questions = await again(() => open(material, n), () => open(materialOf(16_000), Math.min(n, 4)));
      if (!questions.length) throw Object.assign(new Error("The model did not return usable questions. Try again, or another model."), { statusCode: 502 });
      const quiz: StudyQuiz = { id: randomUUID(), t: Date.now(), questions, kind: p.kind, ...(p.level ? { level: p.level } : {}), ...(p.mock ? { mock: p.mock } : {}) };
      return this.keepQuiz(id, quiz);
    }
    const past = p.style === "past" ? pastExamStyle(d.pastExams ?? []) : "";
    if (p.style === "past" && !past) throw Object.assign(new Error("Add a past exam first."), { statusCode: 400 });
    // About 1500 characters a question is plenty; past that the model is running on.
    const choice = async (m: string, k: number): Promise<StudyQuestion[]> => {
      const raw = await this.ask(`${p.style === "licensing" ? `${QUIZ_PROMPT}\n${LICENSING}` : past ? `${QUIZ_PROMPT}\n${past}` : QUIZ_PROMPT}${level}`, `Write exactly ${k} questions, then stop.\n\n${m}`, signal, d.course, k * 1500 + 2000);
      // A list cut off mid-way: keep the questions that were finished.
      const list = jsonIn(raw) ?? (raw.includes("[") && raw.lastIndexOf("}") > raw.indexOf("[") ? jsonIn(`${raw.slice(raw.indexOf("["), raw.lastIndexOf("}") + 1)}]`) : undefined);
      if (!Array.isArray(list)) return [];
      const out: StudyQuestion[] = [];
      for (const x of list as Array<{ q?: string; options?: unknown[]; answer?: number; explain?: string; lecture?: number }>) {
        const options = Array.isArray(x?.options) ? x.options.map((o) => String(o).slice(0, 600)).filter(Boolean) : [];
        const answer = Number(x?.answer);
        if (!x?.q || options.length < 2 || !(answer >= 0 && answer < options.length)) continue;
        // A long, wandering explanation means the model was not sure of its own answer (found on the PC): drop it.
        if (String(x.explain ?? "").length > 900) continue;
        const lec = chosen[Number(x.lecture) - 1] ?? (chosen.length === 1 ? chosen[0] : undefined);
        const checked = checkCalcQuestion({ q: String(x.q).slice(0, 2000), options, answer, explain: String(x.explain ?? "").slice(0, 2000), ...(lec ? { lectureId: lec.id } : {}) });
        if (!checked) continue;
        out.push(checked);
        if (out.length >= k) break;
      }
      return out;
    };
    const questions = await again(() => choice(material, count), () => choice(materialOf(16_000), Math.min(count, 5)));
    if (!questions.length) throw Object.assign(new Error("The model did not return usable questions. Try again, or another model."), { statusCode: 502 });
    const quiz: StudyQuiz = { id: randomUUID(), t: Date.now(), questions, ...(p.level ? { level: p.level } : {}), ...(p.mock ? { mock: p.mock } : {}) };
    return this.keepQuiz(id, quiz);
  }

  private async keepQuiz(id: string, quiz: StudyQuiz): Promise<StudyQuiz> {
    return this.change(id, (d) => {
      d.quizzes.push(quiz);
      if (d.quizzes.length > 200) d.quizzes.splice(0, d.quizzes.length - 200);
      return quiz;
    });
  }

  /**
   * Makes drug cards from a lecture, and three flashcards for each new drug (class and action, nursing, side effects).
   *
   * @returns The course's drugs after the change.
   */
  async makeDrugs(id: string, lectureId: string, signal?: AbortSignal): Promise<StudyDrug[]> {
    const d = await this.get(id);
    const l = this.lecture(d, lectureId);
    const raw = await this.ask(DRUGS_PROMPT, `Lecture: ${l.title}\n\n${l.text.slice(0, 48_000)}`, signal);
    const list = jsonIn(raw);
    if (!Array.isArray(list)) throw Object.assign(new Error("The model did not return drug cards. Try again, or another model."), { statusCode: 502 });
    const keys = ["brands", "drugClass", "action", "uses", "dose", "sideEffects", "contraindications", "nursing", "teaching"] as const;
    return this.change(id, (d) => {
      this.lecture(d, lectureId);
      d.drugs ??= [];
      const now = new Date();
      for (const x of list as Array<Record<string, unknown>>) {
        const name = String(x?.name ?? "").trim().slice(0, 120);
        if (!name) continue;
        const drug: StudyDrug = { id: randomUUID(), name, lectureId };
        for (const k of keys) if (typeof x[k] === "string" && (x[k] as string).trim()) drug[k] = (x[k] as string).trim().slice(0, 1500);
        const old = d.drugs.findIndex((g) => g.name.toLowerCase() === name.toLowerCase());
        if (old >= 0) {
          d.drugs[old] = { ...d.drugs[old], ...drug, id: d.drugs[old]!.id };
          continue;
        }
        d.drugs.push(drug);
        const card = (front: string, back: string | undefined) => {
          if (!back) return;
          const c = createEmptyCard(now);
          d.cards.push({ id: randomUUID(), front, back, format: "text", kind: "drug", lectureId, createdAt: now.getTime(), due: c.due.toISOString(), fsrs: fromCard(c) });
        };
        card(`${name}: לאיזו קבוצה שייכת ואיך פועלת?`, [drug.drugClass, drug.action].filter(Boolean).join(" — ") || undefined);
        card(`${name}: מה האחות בודקת ועושה?`, drug.nursing);
        card(`${name}: תופעות לוואי?`, drug.sideEffects);
      }
      return d.drugs;
    });
  }

  /** Removes a drug card (its flashcards stay). */
  async removeDrug(id: string, drugId: string): Promise<void> {
    await this.change(id, (d) => {
      d.drugs = (d.drugs ?? []).filter((g) => g.id !== drugId);
      d.removed = [...(d.removed ?? []), drugId].slice(-5000);
    });
  }

  /** Grades a quiz by code and keeps the answers (for the weak topics). */
  /**
   * Grades her written answers to an open or case quiz against a rubric (key points covered and missing, a score, a
   * short feedback), one answer at a time, against each model answer and her lecture. Runs only when she presses
   * Grade. The chat model grades when there is one; with no model, or when its reply cannot be read, the key-term rules
   * (`rulesGrade`) grade that answer, and the grade says `source: "rules"` so the screens label it.
   */
  async answerOpenQuiz(id: string, quizId: string, texts: string[], signal?: AbortSignal): Promise<StudyQuiz> {
    const d = await this.get(id);
    const z = d.quizzes.find((q) => q.id === quizId);
    if (!z?.kind) throw Object.assign(new Error("No such open quiz."), { statusCode: 404 });
    const m = this.model(d.course.model);
    const he = /[\u0590-\u05ff]/.test(z.questions.map((q) => q.q).join(" "));
    const marks: number[] = [];
    const feedback: string[] = [];
    const grades: OpenGrade[] = [];
    for (const [i, q] of z.questions.entries()) {
      const text = String(texts?.[i] ?? "").trim().slice(0, 3000);
      if (!text) {
        grades.push({ score: 0, covered: [], missing: [], feedback: he ? "לא נענתה." : "Not answered.", source: m ? "model" : "rules" });
        marks.push(0);
        feedback.push(he ? "✗ לא נענתה." : "✗ Not answered.");
        continue;
      }
      let g: OpenGrade | undefined;
      if (m) {
        try {
          g = parseRubric(await this.turnFit(m, rubricMessages({ lectures: d.lectures, question: q, text }), signal ?? AbortSignal.timeout(180_000)), he);
        } catch (e) {
          if (signal?.aborted) throw e;
        }
      }
      g ??= rulesGrade({ question: q, text, lectureText: (d.lectures.find((l) => l.id === q.lectureId)?.text ?? "").slice(0, 20_000), he });
      grades.push(g);
      marks.push(gradeMark(g.score));
      feedback.push(rubricLine(g, he));
    }
    const done = await this.change(id, (fresh) => {
      const fz = fresh.quizzes.find((q) => q.id === quizId) ?? structuredClone(z);
      fz.texts = z.questions.map((_, i) => String(texts?.[i] ?? "").slice(0, 3000));
      fz.marks = marks;
      fz.feedback = feedback;
      fz.grades = grades;
      fz.answers = z.questions.map(() => -1);
      fz.score = marks.reduce((a, b) => a + b, 0);
      return fz;
    });
    await this.logActivity("quizzes").catch(() => undefined);
    return done;
  }

  /**
   * "What should I learn from this?" after a quiz (design QuizTalk, students part 29 #5, like Gemini Notebook's chat on
   * results): from the questions she missed, their explanations and the lectures they came from, a short plan: what
   * to review first, where, and one next step. From her material only.
   */
  async quizAdvice(id: string, quizId: string, signal?: AbortSignal): Promise<string> {
    const d = await this.get(id);
    const z = d.quizzes.find((q) => q.id === quizId);
    if (!z || z.score === undefined) throw Object.assign(new Error("Finish the quiz first."), { statusCode: 400 });
    const missed = z.questions.flatMap((q, i) => {
      const wrong = z.kind ? (z.marks?.[i] ?? 0) < 1 : z.answers?.[i] !== q.answer;
      if (!wrong) return [];
      const lecture = d.lectures.find((l) => l.id === q.lectureId)?.title ?? "";
      const said = z.kind ? z.texts?.[i] : q.options[z.answers?.[i] ?? -1];
      return [`- ${q.q}\n  Her answer: ${said || "(none)"}\n  Right: ${z.kind ? q.explain : `${q.options[q.answer]}. ${q.explain}`}${lecture ? `\n  Lecture: ${lecture}` : ""}`];
    });
    if (!missed.length) return "";
    return (await this.ask(QUIZ_TALK_PROMPT, `Score: ${z.score} of ${z.questions.length}.\nQuestions she missed:\n${missed.join("\n").slice(0, 20_000)}`, signal, d.course)).trim().slice(0, 4000);
  }

  /**
   * "This question looks wrong" (design QuestionCheck): the model checks one multiple-choice question against the lecture
   * it came from and fixes the key or takes the question out; or she says her own answer is the right one.
   *
   * @param index - The question in the quiz.
   * @param mine - Her own call: this option is the right one (no model).
   * @returns The quiz after the change, and the check (its verdict and why).
   */
  async checkQuestion(id: string, quizId: string, index: number, mine?: number, signal?: AbortSignal): Promise<{ quiz: StudyQuiz; check: QuestionCheck }> {
    const d = await this.get(id);
    const z = d.quizzes.find((q) => q.id === quizId);
    const q = z?.questions[index];
    if (!z || z.kind || !q) throw Object.assign(new Error("No such question."), { statusCode: 404 });
    let check: QuestionCheck;
    if (mine !== undefined) {
      if (!(Number.isInteger(mine) && mine >= 0 && mine < q.options.length)) throw Object.assign(new Error("No such option."), { statusCode: 400 });
      check = mine === q.answer ? { verdict: "right", answer: mine, explain: "" } : { verdict: "fix", answer: mine, explain: "" };
    } else {
      const l = d.lectures.find((x) => x.id === q.lectureId) ?? (d.lectures.length === 1 ? d.lectures[0] : undefined);
      if (!l) throw Object.assign(new Error("This question has no lecture to check it against."), { statusCode: 400 });
      const her = z.answers?.[index];
      const user = `Question: ${q.q}\nOptions:\n${q.options.map((o, k) => `${k + 1}. ${o}`).join("\n")}\nAnswer key: ${q.answer + 1}${her !== undefined && her >= 0 && her !== q.answer ? `\nShe answered: ${her + 1}` : ""}\n\n### Lecture: ${l.title}\n${l.text.slice(0, 40_000)}`;
      const raw = await this.ask(QUESTION_CHECK_PROMPT, user, signal, d.course);
      const got = parseQuestionCheck(raw, q.options.length, q.answer);
      if (!got) throw Object.assign(new Error("The model did not give a clear answer. Try again, or decide yourself."), { statusCode: 502 });
      check = got;
    }
    return this.change(id, (fresh, unchanged) => {
      const fz = fresh.quizzes.find((x) => x.id === quizId) ?? structuredClone(z);
      if (check.verdict === "fix") fixQuizQuestion(fz, index, check.answer!, mine !== undefined ? "her" : "model", check.explain);
      if (check.verdict === "broken") fixQuizQuestion(fz, index, "remove", "model");
      if (check.verdict === "right") unchanged();
      return { quiz: fz, check };
    });
  }

  /** Grades her multiple-choice answers by code. */
  async answerQuiz(id: string, quizId: string, answers: number[]): Promise<StudyQuiz> {
    const done = await this.change(id, (d) => {
      const z = d.quizzes.find((q) => q.id === quizId);
      if (!z) throw Object.assign(new Error("No such quiz."), { statusCode: 404 });
      z.answers = z.questions.map((_, i) => (Number.isInteger(answers?.[i]) ? answers[i]! : -1));
      z.score = z.questions.filter((q, i) => z.answers![i] === q.answer).length;
      return z;
    });
    await this.logActivity("quizzes").catch(() => undefined);
    return done;
  }
}
