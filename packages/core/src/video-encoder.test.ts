import { test } from "node:test";
import assert from "node:assert/strict";
import { EncoderPicker, encodeWithFallback, encoderArgs, hardwareOrder, listedEncoders, probeArgs, type VideoEncoder } from "./video-encoder.js";

const LIST = ` V....D libx264              libx264 H.264 / AVC / MPEG-4 AVC (codec h264)
 V....D h264_amf             AMD AMF H.264 Encoder (codec h264)
 V....D h264_nvenc           NVIDIA NVENC H.264 encoder (codec h264)
 V..... h264_qsv             H.264 / AVC (Intel Quick Sync Video acceleration) (codec h264)
 A....D aac                  AAC (Advanced Audio Coding)`;

/** A fake FFmpeg: the list, and a test encode that works only for the encoders in `works`. */
function fake(works: VideoEncoder[], calls: string[][] = []) {
  return async (args: string[]): Promise<string> => {
    calls.push(args);
    if (args.includes("-encoders")) return LIST;
    const enc = args[args.indexOf("-c:v") + 1] as VideoEncoder;
    if (!works.includes(enc)) throw new Error("no device");
    return "";
  };
}

test("listedEncoders reads only video encoders; platform order", () => {
  assert.deepEqual([...listedEncoders(LIST)], ["libx264", "h264_amf", "h264_nvenc", "h264_qsv"]);
  assert.deepEqual(hardwareOrder("win32"), ["h264_nvenc", "h264_amf", "h264_qsv"]);
  assert.deepEqual(hardwareOrder("darwin"), ["h264_videotoolbox"]);
  assert.deepEqual(hardwareOrder("android"), []);
});

test("encoderArgs: each encoder its own quality option; VAAPI uploads to the card", () => {
  assert.deepEqual(encoderArgs("libx264", 26).codec, ["-c:v", "libx264", "-preset", "veryfast", "-crf", "26"]);
  assert.ok(encoderArgs("h264_nvenc", 20).codec.join(" ").includes("-cq 20"));
  assert.ok(encoderArgs("h264_qsv", 25).codec.includes("-global_quality"));
  assert.equal(encoderArgs("h264_videotoolbox", 20).codec.at(-1), "68");
  const v = encoderArgs("h264_vaapi", 26);
  assert.deepEqual(v.input, ["-vaapi_device", "/dev/dri/renderD128"]);
  assert.equal(v.filter, ",format=nv12,hwupload");
  const p = probeArgs("h264_vaapi");
  assert.ok(p.indexOf("-vaapi_device") < p.indexOf("-i") && p.at(-1) === "-" && p.includes("null"));
});

test("the picker tries listed card encoders once, in order, and falls back to x264", async () => {
  const calls: string[][] = [];
  const p = new EncoderPicker(fake(["h264_amf"], calls), "win32");
  assert.equal(await p.pick("auto"), "h264_amf");
  assert.equal(await p.pick("h264_nvenc"), "libx264");
  assert.equal(await p.pick("h264_vaapi"), "libx264");
  assert.equal(await p.pick("libx264"), "libx264");
  // The list once, then one test each of NVENC, AMF and QSV (VAAPI is not tried on Windows); remembered after.
  assert.equal(calls.length, 4);
  assert.deepEqual((await p.report("auto")).tried, [{ id: "h264_nvenc", ok: false }, { id: "h264_amf", ok: true }, { id: "h264_qsv", ok: false }]);
  assert.equal(calls.length, 4);
  p.markBroken("h264_amf");
  assert.equal(await p.pick("auto"), "libx264");
  p.reset();
  assert.equal(await p.pick("auto"), "h264_amf");
  assert.equal(calls.length, 8);
  // No FFmpeg list at all: nothing tried, x264.
  const none = new EncoderPicker(async () => Promise.reject(new Error("missing")), "linux");
  assert.deepEqual(await none.report("auto"), { setting: "auto", tried: [], picked: "libx264" });
});

test("encodeWithFallback: a failed card encode runs once more with x264 and marks the card broken", async () => {
  const p = new EncoderPicker(fake(["h264_nvenc"]), "win32");
  assert.equal(await p.pick("auto"), "h264_nvenc");
  const ran: string[] = [];
  const used = await encodeWithFallback(p, "h264_nvenc", async (e) => {
    ran.push(e);
    if (e !== "libx264") throw new Error("card busy");
  });
  assert.equal(used, "libx264");
  assert.deepEqual(ran, ["h264_nvenc", "libx264"]);
  assert.equal(await p.pick("auto"), "libx264");
  await assert.rejects(encodeWithFallback(undefined, "libx264", async () => Promise.reject(new Error("bad file"))), /bad file/);
});
