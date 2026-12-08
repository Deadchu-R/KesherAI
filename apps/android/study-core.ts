/**
 * What the phone's own study page (www/phone-study.js) needs, bundled into www/vendor/study-core.js by
 * scripts/vendor.mjs: the shared study helpers (medication calculations, lab values, fields, JSON in a model's
 * answer) and the FSRS scheduler, so studying works on the phone with no computer.
 */
export * from "../../packages/shared/src/study.ts";
export * from "../../packages/shared/src/grades.ts";
export * from "../../packages/shared/src/papers.ts";
export * from "../../packages/shared/src/timetable.ts";
export * from "../../packages/shared/src/study-plan.ts";
export * from "../../packages/shared/src/study-retention.ts";
import { fsrs, generatorParameters } from "ts-fsrs";
import { courseRetention } from "../../packages/shared/src/study-retention.ts";
export { createEmptyCard, fsrs, Rating } from "ts-fsrs";

const schedulers = new Map<number, ReturnType<typeof fsrs>>();
/**
 * The FSRS scheduler for a course's target retention (its own setting, 0.90 when none), made once per target.
 * @param course the phone's course (only its `retention` is read)
 */
export function schedulerFor(course: { retention?: number } | undefined): ReturnType<typeof fsrs> {
  const r = courseRetention(course);
  let s = schedulers.get(r);
  if (!s) schedulers.set(r, s = fsrs(generatorParameters({ request_retention: r })));
  return s;
}
export { parseFlow } from "../web/src/study-diagram.ts";
