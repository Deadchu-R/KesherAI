import { csvRows, documentText, openZip } from "@kesher/agent";
import type { ResumeEntry, ResumeFields, ResumeSection } from "@kesher/shared";

interface LinkedInTable {
  section: ResumeSection;
  fields: Record<string, string>;
}

const linkedInTables: Record<string, LinkedInTable> = {
  "profile.csv": { section: "basics", fields: { headline: "label", summary: "summary", websites: "url" } },
  "positions.csv": { section: "work", fields: { "company name": "name", title: "position", description: "summary", "started on": "startDate", "finished on": "endDate" } },
  "education.csv": { section: "education", fields: { "school name": "institution", "degree name": "studyType", notes: "courses", "start date": "startDate", "end date": "endDate" } },
  "skills.csv": { section: "skills", fields: { name: "name" } },
  "languages.csv": { section: "languages", fields: { name: "language", proficiency: "fluency" } },
  "certifications.csv": { section: "certificates", fields: { name: "name", authority: "issuer", "started on": "date", url: "url" } },
  "projects.csv": { section: "projects", fields: { title: "name", description: "description", url: "url", "started on": "startDate", "finished on": "endDate" } },
  "volunteering.csv": { section: "volunteer", fields: { company: "organization", role: "position", description: "summary", "started on": "startDate", "finished on": "endDate" } },
  "honors.csv": { section: "awards", fields: { title: "title", issuer: "awarder", description: "summary", "issued on": "date" } },
  "publications.csv": { section: "publications", fields: { name: "name", title: "name", publisher: "publisher", description: "summary", url: "url", "published on": "releaseDate" } },
};

const monthNames = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const hebrewMonths = "ינואר פברואר מרץ אפריל מאי יוני יולי אוגוסט ספטמבר אוקטובר נובמבר דצמבר".split(" ");

function resumeDate(text: string): string {
  if (/^\d{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?$/.test(text)) return text;
  const match = /^([\p{L}]+)\.?\s+(\d{4})$/u.exec(text);
  if (!match) return "";
  const month = match[1]!.toLowerCase();
  const index = /[a-z]/.test(month) ? monthNames.indexOf(month.slice(0, 3)) : hebrewMonths.indexOf(month);
  return index < 0 ? "" : `${match[2]}-${String(index + 1).padStart(2, "0")}`;
}

function dateRange(line: string) {
  const parts = line.split(/\s+[–—-]\s+|(?<=\d)[–—](?=\d)/);
  return { startDate: resumeDate(parts[0] ?? ""), endDate: resumeDate(parts[1] ?? "") };
}

function linkedInEntries(table: LinkedInTable, text: string): ResumeEntry[] {
  const parsed = csvRows(text.replace(/^\uFEFF/, ""), 502, ",");
  const [header, ...rows] = parsed.rows;
  if (parsed.more || rows.length > 500) throw new Error("too-large");
  const columns = header?.map((name) => name.trim().toLowerCase()) ?? [];
  return rows.flatMap((row) => {
    const values = new Map(columns.map((name, index) => [name, row[index]?.trim() ?? ""]));
    const fields: ResumeFields = {};
    for (const [column, field] of Object.entries(table.fields)) {
      let value = values.get(column);
      if (!value) continue;
      if (/date$/i.test(field)) value = resumeDate(value);
      if (value) fields[field] = field === "courses" ? [value] : value;
    }
    if (table.section === "basics") {
      const name = [values.get("first name"), values.get("last name")].filter(Boolean).join(" ");
      if (name) fields.name = name;
      const website = /https?:\/\/[^\s,;\]]+/iu.exec(values.get("websites") ?? "")?.[0];
      if (website) fields.url = website;
      const profile: ResumeEntry[] = Object.keys(fields).length ? [{ section: table.section, fields }] : [];
      const region = values.get("geo location");
      if (region) profile.push({ section: "location", fields: { region } });
      return profile;
    }
    return Object.keys(fields).length ? [{ section: table.section, fields }] : [];
  });
}

const headings: [ResumeSection, RegExp][] = [
  ["basics", /^(?:summary|about(?: me)?|profile|professional summary|contact|תקציר|תמצית|פרופיל|אודות|פרטי קשר)$/iu],
  ["work", /^(?:experience|employment|work history|(?:work|professional) experience|ניסיון(?: תעסוקתי| מקצועי)?|נסיון(?: תעסוקתי| מקצועי)?|תעסוקה)$/iu],
  ["education", /^(?:education(?: and training)?|השכלה|לימודים)$/iu],
  ["skills", /^(?:skills|top skills|technical skills|כישורים|מיומנויות|מיומנויות טכניות)$/iu],
  ["languages", /^(?:languages|שפות)$/iu],
  ["projects", /^(?:projects|פרויקטים|פרוייקטים)$/iu],
  ["certificates", /^(?:(?:licenses? (?:&|and) )?certifications|certificates|הסמכות|תעודות)$/iu],
  ["volunteer", /^(?:volunteer(?:ing| experience)?|התנדבות)$/iu],
  ["awards", /^(?:awards|honors(?: (?:&|and) awards)?|הצטיינות|פרסים)$/iu],
  ["publications", /^(?:publications|פרסומים)$/iu],
];

function pdfBlock(section: ResumeSection, lines: string[]): ResumeEntry[] {
  const [first = "", second = "", ...rest] = lines;
  const body = lines.slice(1).join("\n");
  const entry = (fields: ResumeFields): ResumeEntry[] => [{ section, fields }];
  switch (section) {
    case "work":
    case "volunteer": {
      const fields: ResumeFields = { position: first, [section === "work" ? "name" : "organization"]: second };
      const dates = dateRange(rest[0] ?? "");
      if (dates.startDate) Object.assign(fields, dates);
      fields.summary = (dates.startDate ? rest.slice(1) : rest).join("\n");
      return entry(fields);
    }
    case "education": return entry({ institution: first, studyType: body });
    case "projects": return entry({ name: first, description: body });
    case "awards": return entry({ title: first, summary: body });
    case "certificates":
    case "publications": return entry({ name: first, [section === "certificates" ? "issuer" : "publisher"]: body });
    case "skills":
    case "languages": return lines.flatMap((line) => line.split(/[,;•|]/u)).map((value) => value.trim()).filter(Boolean)
      .map((value) => ({ section, fields: { [section === "skills" ? "name" : "language"]: value } }));
    default: return entry({ summary: lines.join("\n") });
  }
}

/**
 * Draft editable entries from the text layer of an English or Hebrew CV.
 * @param source - PDF text in reading order, including the line breaks.
 */
export function pdfResumeEntries(source: string): ResumeEntry[] {
  const result: ResumeEntry[] = [];
  let section: ResumeSection = "basics";
  let lines: string[] = [];
  let contact = true;
  const basics: ResumeFields = {};
  const summaries: string[] = [];
  const flush = () => {
    if (!lines.length) return;
    if (contact) {
      const text = lines.join("\n");
      const first = lines[0]!;
      const hasName = !/[@\d]|https?:|^קורות חיים$|^curriculum vitae$|^resume$/iu.test(first) && first.length < 100;
      const fields: ResumeFields = {
        ...(hasName ? { name: first } : {}),
        email: /[^\s<>,;|@]+@[^\s<>,;|@]+\.[^\s<>,;|@]+/u.exec(text)?.[0] ?? "",
        phone: /(?:\+\d|0\d|\(\d)[\d(). -]{6,}\d/u.exec(text)?.[0] ?? "",
        url: /https?:\/\/[^\s<>|]+/u.exec(text)?.[0] ?? "",
      };
      Object.assign(basics, fields);
      summaries.push(...(hasName ? lines.slice(1) : lines).filter((line) =>
        ![fields.email, fields.phone, fields.url].includes(line)));
    } else if (section === "basics") {
      summaries.push(lines.join("\n"));
    } else if (section === "work" || section === "volunteer") {
      // Exported PDFs often omit blank lines. A second date range can mark
      // the end of the next role's two-line title and organization header.
      let start = 0;
      let lastDate = -1;
      for (let i = 2; i < lines.length; i++) {
        const line = lines[i]!;
        if (!/[–—]| - /u.test(line) || !dateRange(line).startDate) continue;
        if (lastDate >= 0 && i - lastDate >= 3) {
          result.push(...pdfBlock(section, lines.slice(start, i - 2)));
          start = i - 2;
        }
        lastDate = i;
      }
      result.push(...pdfBlock(section, lines.slice(start)));
    } else result.push(...pdfBlock(section, lines));
    contact = false;
    lines = [];
  };
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim();
    const heading = headings.find(([, pattern]) => pattern.test(line.replace(/[:：]\s*$/, "")));
    if (!line || heading) flush();
    if (heading) {
      section = heading[0];
      contact = false;
    } else if (line) lines.push(line.replace(/^[•▪]\s*/u, ""));
  }
  flush();
  if (summaries.length) basics.summary = summaries.join("\n");
  if (Object.values(basics).some(Boolean)) result.unshift({ section: "basics", fields: basics });
  return result;
}

/** Draft entries for review and optional PDF source text for comparison. */
export interface ResumeImport {
  entries: ResumeEntry[];
  source?: string;
}

/**
 * Read a local PDF, a LinkedIn ZIP archive, or a supported CSV from that archive.
 * @param extension - Lowercase extension including the dot.
 * @param name - Uploaded filename, used to identify standalone LinkedIn tables.
 * @param data - Uploaded bytes. Only supported career tables are read from ZIPs.
 */
export async function importResume(extension: string, name: string, data: Buffer): Promise<ResumeImport> {
  if (extension === ".pdf") {
    if (!data.subarray(0, 1024).includes("%PDF-")) throw new Error("invalid-file");
    const source = (await documentText(data, "cv.pdf")).pages.join("\n\n").trim();
    if (!source) throw new Error("no-pdf-text");
    if (source.length > 100_000) throw new Error("too-large");
    return { entries: pdfResumeEntries(source), source };
  }
  const zip = extension === ".zip" ? openZip(data) : undefined;
  const seen = new Set<string>();
  const entries: ResumeEntry[] = [];
  for (const path of zip?.names ?? [name]) {
    const file = path.split(/[\\/]/).at(-1)!.toLowerCase();
    if (path.startsWith("__MACOSX/") || !Object.hasOwn(linkedInTables, file) || seen.has(file)) continue;
    seen.add(file);
    const bytes = zip ? zip.read(path) : data;
    if (!bytes) throw new Error("invalid-file");
    entries.push(...linkedInEntries(linkedInTables[file]!, bytes.toString("utf8")));
  }
  if (!entries.length) throw new Error("no-linkedin-entries");
  return { entries };
}
