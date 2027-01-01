/**
 * Golden cases for the time text of chat timers in the computer's locale (`whenText` of `chat-timers.ts`, and
 * `RealClock::format_local` of apps/kesherd/crates/kesher-core/src/chat_timers_clock.rs): Hebrew and English,
 * under Asia/Jerusalem. The `words` case of a locale is what a Rust host gives the clock.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { useZone } from "../../../tools/identity/zones.mjs";

process.env.TZ = "Asia/Jerusalem";

/** The weekday names (Sunday first) and, on a 12-hour clock, the two halves of the day. */
function words(locale: string): { days: string[]; halves: string[] | null } {
  const days = Array.from({ length: 7 }, (_, i) => new Date(2026, 11, 27 + i, 12).toLocaleString(locale, { weekday: "short" }));
  const format = new Intl.DateTimeFormat(locale, { weekday: "short", hour: "2-digit", minute: "2-digit" });
  const half = (hour: number) => format.formatToParts(new Date(2027, 0, 1, hour)).find((p) => p.type === "dayPeriod")?.value;
  const [am, pm] = [half(1), half(13)];
  return { days, halves: am && pm ? [am, pm] : null };
}

test("chat timers locale identity cases", () => {
  const cases: unknown[] = [{ fn: "zone", in: "Asia/Jerusalem", out: useZone("Asia/Jerusalem") }];
  // A week of days, both halves of the day, noon, midnight and both daylight-saving changes.
  const moments = [
    "2026-12-26T22:00:00Z", "2026-12-28T10:00:00Z", "2026-12-29T01:05:00Z", "2026-12-30T11:59:00Z",
    "2026-12-31T21:59:00Z", "2026-12-31T22:00:00Z", "2027-01-02T16:45:00Z", "2027-03-26T00:00:00Z",
    "2027-10-30T23:30:00Z", "1969-12-31T23:00:00Z",
  ].map((text) => Date.parse(text));
  for (const locale of ["he-IL", "en-US", "en-GB"]) {
    cases.push({ fn: "words", in: locale, out: words(locale) });
    for (const ms of moments) {
      const out = new Date(ms).toLocaleString(locale, { weekday: "short", hour: "2-digit", minute: "2-digit" });
      cases.push({ fn: "format", in: ms, out });
    }
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") {
    writeGolden("chat_timers_locale", cases);
  } else {
    assert.deepEqual(readGolden("chat_timers_locale"), JSON.parse(JSON.stringify(cases)));
  }
});
