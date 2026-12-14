import { test } from "node:test";
import assert from "node:assert/strict";
import { extractVideoVenues, identifyVenues, type VenueSource } from "./video-venues.js";

test("samples through end of video and uses local vision when OCR misses a title", async () => {
  const result = await extractVideoVenues("clip.mp4", "ffmpeg", {
    async transcribeParts(wav) {
      assert.equal(wav.toString(), "audio");
      return [{ start: 0.2, end: 0.9, text: "Next, Hill House" }];
    },
  }, {
    async plan({ image, user }) {
      if (image) {
        assert.equal(image.data.toString(), "1");
        return "Rose Garden";
      }
      assert.deepEqual(JSON.parse(user).map((row: { text: string }) => row.text), ["Lake Pier", "Next, Hill House", "Rose Garden"]);
      return '[{"source":0,"name":"Lake Pier"},{"source":1,"name":"Hill House"},{"source":2,"name":"Rose Garden"}]';
    },
  }, "auto", {
    async decode(_exe, args) {
      if (args.includes("-vn")) return Buffer.from("audio");
      const time = args[args.indexOf("-ss") + 1];
      return Buffer.from(time === "2" ? "" : time!);
    },
    read: async (png) => ({ text: png.toString() === "0" ? "Lake Pier" : "", why: "" }),
  });
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.venues.map((v) => [v.name, v.sources[0]?.start]), [["Lake Pier", 0], ["Hill House", 0.2], ["Rose Garden", 1]]);
});

test("keeps multiple spoken stops, frame-only names and repeat evidence across batches", async () => {
  const speech: VenueSource = { kind: "transcript", start: 1, end: 4, text: "Visit Blue Bay, then Pine Park." };
  const frame: VenueSource = { kind: "frame", start: 5, text: "3. קפה הים" };
  const repeat: VenueSource = { kind: "frame", start: 22, text: "BLUE-BAY" };
  const filler: VenueSource[] = Array.from({ length: 10 }, (_, i) => ({ kind: "frame", start: 6 + i, text: "Subscribe" }));
  const venues = await identifyVenues([frame, speech, ...filler, repeat], {
    async plan({ user }) {
      const rows = JSON.parse(user);
      if (rows.length === 1) {
        assert.equal(rows[0].text, repeat.text);
        return '[{"source":0,"name":"BLUE-BAY"}]';
      }
      return JSON.stringify([
        { source: 0, name: "Blue Bay" }, { source: 0, name: "Pine Park" },
        { source: 1, name: "קפה הים" }, { source: 1, name: "קפה הים" },
        { source: 0, name: "Invented Museum" }, { source: 0, name: "Pine Par" },
        { source: 12, name: "Bay" }, null,
      ]);
    },
  });
  assert.deepEqual(venues, [
    { name: "Blue Bay", sources: [speech, repeat] },
    { name: "Pine Park", sources: [speech] },
    { name: "קפה הים", sources: [frame] },
  ]);
});

test("no evidence requires no inference and malformed output is not a successful empty result", async () => {
  const vision = { plan: async () => "invalid" };
  assert.deepEqual(await identifyVenues([], vision), []);
  await assert.rejects(identifyVenues([{ kind: "frame", start: 0, text: "Cafe" }], vision), SyntaxError);
});
