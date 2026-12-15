import { spawn } from "node:child_process";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { AndroidRecordings, androidDevice, androidDevices, androidInput, androidTransfer } from "../android-control.js";
import { sendAndroidText } from "../android-text.js";

const UPLOAD_TYPE = "application/x-kesher-android-file";
const UPLOAD_LIMIT = 128 * 1024 * 1024;
type Device = { serial: string };

/** Registers the Android screen and narrowly scoped ADB controls under the phone API. */
export async function androidControlRoutes(app: FastifyInstance): Promise<void> {
  const recordings = new AndroidRecordings();
  const frames = new Map<string, Promise<Buffer>>();
  const inputs = new Set<string>();
  let uploading: { request: FastifyRequest; processing: boolean } | undefined;
  app.addContentTypeParser(UPLOAD_TYPE, { parseAs: "buffer", bodyLimit: UPLOAD_LIMIT }, (_req, body, done) => done(null, body));
  app.addHook("onSend", async (_req, reply) => { reply.header("Cache-Control", "no-store"); });
  app.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) => {
    void reply.code(error.statusCode ?? 409).send({ error: error.message });
  });

  app.get("/devices", async () => ({ devices: await androidDevices() }));

  app.get<{ Params: Device }>("/:serial/screen", async ({ params: { serial } }, reply) => {
    let frame = frames.get(serial);
    if (!frame) {
      frame = androidDevice(serial).then((device) => device.run(["exec-out", "screencap", "-p"]))
        .finally(() => frames.delete(serial));
      frames.set(serial, frame);
    }
    const png = await frame;
    if (png.length < 24 || png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a")
      throw new Error("Android did not return a screenshot.");
    return reply.type("image/png").send(png);
  });

  app.post<{ Params: Device; Body: Record<string, unknown> }>("/:serial/input", async ({ params: { serial }, body }, reply) => {
    if (!body || typeof body !== "object") return reply.code(400).send({ error: "Send an Android input action." });
    if (inputs.has(serial)) return reply.code(409).send({ error: "Another Android input is in progress." });
    inputs.add(serial);
    try {
      const device = await androidDevice(serial);
      if (body.kind === "text") {
        if (typeof body.text !== "string" || (body.mode !== "auto" && body.mode !== "share"))
          return reply.code(400).send({ error: "Invalid Android text action." });
        return await sendAndroidText(device, body.text, body.mode);
      }
      await device.run(["shell", ...androidInput(body)]);
      return { ok: true };
    } finally {
      inputs.delete(serial);
    }
  });

  app.post<{ Params: Device; Querystring: { name?: string }; Body: Buffer }>(
    "/:serial/transfer", {
      bodyLimit: UPLOAD_LIMIT,
      onRequest: async (request, reply) => {
        if (uploading) return reply.code(409).send({ error: "Another Android transfer is in progress." });
        const transfer = { request, processing: false };
        uploading = transfer;
        const release = () => { if (uploading === transfer && !transfer.processing) uploading = undefined; };
        reply.raw.once("finish", release);
        reply.raw.once("close", release);
      },
    }, async (request, reply) => {
      const { params: { serial }, query, body } = request;
      const transfer = uploading;
      if (transfer?.request !== request) return reply.code(409).send({ error: "Android transfer is no longer active." });
      if (typeof query.name !== "string" || !Buffer.isBuffer(body) || !body.length)
        return reply.code(400).send({ error: "Choose a nonempty file." });
      transfer.processing = true;
      try {
        return await androidTransfer(await androidDevice(serial), query.name, body);
      } finally {
        uploading = undefined;
      }
    },
  );

  app.get<{ Params: Device }>("/:serial/recording", async ({ params: { serial } }) => recordings.status(serial));
  app.post<{ Params: Device }>("/:serial/recording", async ({ params: { serial } }) => recordings.start(await androidDevice(serial)));
  app.post<{ Params: Device }>("/:serial/recording/stop", async ({ params: { serial } }) => recordings.stop(serial));
  app.get<{ Params: Device }>("/:serial/recording/download", async ({ params: { serial } }, reply) => {
    const { device, path } = recordings.source(serial);
    const size = Number((await device.run(["shell", "stat", "-c", "%s", path])).toString().trim());
    if (!Number.isSafeInteger(size) || size <= 0) throw new Error("The recording is empty.");
    const child = spawn(device.bin, ["-s", serial, "exec-out", "cat", path], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    child.on("error", (error) => child.stdout.destroy(error));
    reply.raw.once("close", () => child.kill());
    return reply.type("video/mp4").header("Content-Length", size)
      .header("Content-Disposition", 'attachment; filename="android-recording.mp4"').send(child.stdout);
  });
}
