import { z } from "zod";

const field = z.string().trim().max(20_000);
const list = z.array(field).max(100);

/** Editable fields grouped by JSON Resume section. */
export const resumeSections = {
  basics: { name: field, label: field, image: field, email: field, phone: field, url: field, summary: field },
  location: { address: field, postalCode: field, city: field, countryCode: field, region: field },
  profiles: { network: field, username: field, url: field },
  work: { name: field, position: field, url: field, startDate: field, endDate: field, summary: field, highlights: list },
  volunteer: { organization: field, position: field, url: field, startDate: field, endDate: field, summary: field, highlights: list },
  education: { institution: field, url: field, area: field, studyType: field, startDate: field, endDate: field, score: field, courses: list },
  awards: { title: field, date: field, awarder: field, summary: field },
  certificates: { name: field, date: field, issuer: field, url: field },
  publications: { name: field, publisher: field, releaseDate: field, url: field, summary: field },
  skills: { name: field, level: field, keywords: list },
  languages: { language: field, fluency: field },
  interests: { name: field, keywords: list },
  references: { name: field, reference: field },
  projects: { name: field, description: field, highlights: list, keywords: list, startDate: field, endDate: field, url: field, roles: list, entity: field, type: field },
};

const basics = z.object(resumeSections.basics).partial();
const location = z.object(resumeSections.location).partial();
const profiles = z.object(resumeSections.profiles).partial();
const entries = <T extends z.ZodRawShape>(shape: T) => z.array(z.object(shape).partial()).max(500);

/** The canonical JSON Resume 1.0 profile, with location and profiles nested under basics. */
export const canonicalResumeSchema = z.object({
  basics: basics.extend({ location: location.optional(), profiles: z.array(profiles).max(500).optional() }).optional(),
  work: entries(resumeSections.work).optional(),
  volunteer: entries(resumeSections.volunteer).optional(),
  education: entries(resumeSections.education).optional(),
  awards: entries(resumeSections.awards).optional(),
  certificates: entries(resumeSections.certificates).optional(),
  publications: entries(resumeSections.publications).optional(),
  skills: entries(resumeSections.skills).optional(),
  languages: entries(resumeSections.languages).optional(),
  interests: entries(resumeSections.interests).optional(),
  references: entries(resumeSections.references).optional(),
  projects: entries(resumeSections.projects).optional(),
});

/** A profile formatted as JSON Resume. */
export type CanonicalResume = z.infer<typeof canonicalResumeSchema>;
/** The section an entry belongs to in the editor. */
export type ResumeSection = keyof typeof resumeSections;
/** The text and list fields available for an entry's section. */
export type ResumeFields = Record<string, string | string[]>;
/** A candidate or saved entry displayed by the career profile editor. */
export interface ResumeEntry {
  section: ResumeSection;
  fields: ResumeFields;
}

/**
 * Flatten a saved resume into entries for the profile editor.
 * @param resume - The canonical profile read from disk.
 */
export function resumeEntries(resume: CanonicalResume): ResumeEntry[] {
  const { basics: { location: address, profiles: links, ...contact } = {}, ...sections } = resume;
  const result: ResumeEntry[] = [];
  if (Object.keys(contact).length) result.push({ section: "basics", fields: contact });
  if (address) result.push({ section: "location", fields: address });
  for (const fields of links ?? []) result.push({ section: "profiles", fields });
  for (const section of Object.keys(sections) as (keyof typeof sections)[]) {
    for (const fields of sections[section] ?? []) result.push({ section, fields });
  }
  return result;
}

/**
 * Build a canonical profile, dropping blank fields and validating the shape.
 * @param rows - The profile entries selected for saving.
 */
export function canonicalResume(rows: readonly ResumeEntry[]): CanonicalResume {
  const body: Partial<Record<ResumeSection, ResumeFields[]>> = {};
  for (const { section, fields } of rows) {
    const clean: ResumeFields = {};
    for (const [key, value] of Object.entries(fields)) {
      const trimmed = Array.isArray(value) ? value.map((item) => item.trim()).filter(Boolean) : value.trim();
      if (trimmed.length) clean[key] = trimmed;
    }
    if (Object.keys(clean).length) (body[section] ??= []).push(clean);
  }
  const { basics: contacts, location: addresses, profiles: links, ...sections } = body;
  const contact = Object.assign({}, ...contacts ?? []);
  const address = Object.assign({}, ...addresses ?? []);
  return canonicalResumeSchema.parse({
    ...(contacts || addresses || links ? {
      basics: { ...contact, ...(addresses ? { location: address } : {}), ...(links ? { profiles: links } : {}) },
    } : {}),
    ...sections,
  });
}
