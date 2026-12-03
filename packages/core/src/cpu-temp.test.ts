import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CpuTempSource, HASH_MISMATCH_EXIT, LHM_DOWNLOAD_PREFIX, LHM_PORT, LHM_TASK, chainedCpuTemp, defaultAdminDir, elevatedCommand, elevatedSetupScript, safeManifestPath, lhmConfigXml, parseLhmCpuTemp, pickLhmAsset, verifyDownload, promptOutcome, RUN_TIMED_OUT, type Release } from "./cpu-temp.js";

/** A small synthetic `data.json` in LibreHardwareMonitor's shape: a Ryzen, a graphics card (ignored) and a drive. */
const sensor = (Text: string, RawValue: number | null, Value = "") => ({ Text, Type: "Temperature", RawValue, Value, Children: [] });
const fixture = {
  Text: "Sensor",
  Children: [
    {
      Text: "TEST-PC",
      Children: [
        { Text: "AMD Ryzen 9 9950X3D", HardwareId: "/amdcpu/0", ImageURL: "images_icon/cpu.png", Children: [{ Text: "Temperatures", Children: [sensor("CCD1 (Tdie)", 66.2), sensor("CCD2 (Tdie)", 58), sensor("Core (Tctl/Tdie)", 71.4)] }, { Text: "Load", Children: [{ Text: "CPU Total", Type: "Load", RawValue: 12 }] }] },
        { Text: "NVIDIA GeForce RTX 3090", HardwareId: "/gpu-nvidia/0", ImageURL: "images_icon/nvidia.png", Children: [{ Text: "Temperatures", Children: [sensor("GPU Core", 88)] }] },
      ],
    },
  ],
};

test("the parser takes the processor's package sensor, never the graphics card's", () => {
  assert.equal(parseLhmCpuTemp(fixture), 71);
  // Without the package sensor: the hottest CCD.
  const noPkg = structuredClone(fixture);
  (noPkg.Children[0]!.Children[0] as { Children: Array<{ Children: unknown[] }> }).Children[0]!.Children.pop();
  assert.equal(parseLhmCpuTemp(noPkg), 66);
  // Intel's name, and the formatted text with a decimal comma when the raw value is missing.
  const intel = { Children: [{ HardwareId: "/intelcpu/0", Children: [{ Children: [sensor("CPU Package", null, "55,5 °C"), sensor("Core #1", 40)] }] }] };
  assert.equal(parseLhmCpuTemp(intel), 56);
});

test("the parser gives nothing for no processor, a silly value, or a broken answer", () => {
  assert.equal(parseLhmCpuTemp({ Children: [{ HardwareId: "/gpu-nvidia/0", Children: [sensor("GPU Core", 60)] }] }), undefined);
  assert.equal(parseLhmCpuTemp({ Children: [{ HardwareId: "/amdcpu/0", Children: [sensor("Core (Tctl/Tdie)", 0)] }] }), undefined);
  assert.equal(parseLhmCpuTemp(null), undefined);
  assert.equal(parseLhmCpuTemp("<html>"), undefined);
});

const bytes = Buffer.from("PK-pretend-zip-".repeat(60_000));
const sha = createHash("sha256").update(bytes).digest("hex");
const release = (over: Partial<Release["assets"][number]> = {}, name = "LibreHardwareMonitor.zip"): Release => ({
  tag_name: "v9.9.9",
  assets: [{ name: "LibreHardwareMonitor.NET.10.zip", size: bytes.length, browser_download_url: `${LHM_DOWNLOAD_PREFIX}v9.9.9/net10.zip` }, { name, size: bytes.length, digest: `sha256:${sha}`, browser_download_url: `${LHM_DOWNLOAD_PREFIX}v9.9.9/${name}`, ...over }],
});

test("only the official release file is chosen: URL prefix, plain build, plausible size, digest read", () => {
  const a = pickLhmAsset(release());
  assert.equal(a?.name, "LibreHardwareMonitor.zip");
  assert.equal(a?.sha256, sha);
  assert.equal(pickLhmAsset(release({ browser_download_url: "https://example.com/LibreHardwareMonitor.zip" })), undefined, "not from the official release URL");
  assert.equal(pickLhmAsset(release({ browser_download_url: "http://github.com/LibreHardwareMonitor/LibreHardwareMonitor/releases/download/x/y.zip" })), undefined);
  assert.equal(pickLhmAsset(release({ size: 10 })), undefined);
  assert.equal(pickLhmAsset(release({ size: 9e9 })), undefined);
  assert.equal(pickLhmAsset(release({ digest: null }))?.sha256, undefined, "no digest: the size is still checked");
  assert.equal(pickLhmAsset(release({}, "LibreHardwareMonitor.NET.10.zip"))?.name, undefined, "the .NET 10 build is not taken");
});

test("a download is checked by size and by hash", () => {
  const a = { size: 100, sha256: "ab".repeat(32) };
  verifyDownload(a, 100, "AB".repeat(32));
  assert.throws(() => verifyDownload(a, 99, "ab".repeat(32)), /bytes/);
  assert.throws(() => verifyDownload(a, 100, "cd".repeat(32)), /SHA-256/);
  verifyDownload({ size: 100 }, 100, "anything");
});

test("the program's settings: web server on this computer only, hidden in the tray", () => {
  const x = lhmConfigXml(LHM_PORT);
  assert.match(x, /key="runWebServerMenuItem" value="true"/);
  assert.match(x, /key="listenerIp" value="127\.0\.0\.1"/);
  assert.match(x, new RegExp(`key="listenerPort" value="${LHM_PORT}"`));
  assert.match(x, /key="startMinMenuItem" value="true"/);
});

/** A source on a temp folder with a fake network, unpacker and runner. */
async function rig(over: { digest?: string; platform?: NodeJS.Platform; task?: boolean; elevated?: () => Promise<number> } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "kesher-cputemp-"));
  const ran: Array<[string, string[]]> = [];
  let up = false;
  const fakeFetch = (async (url: string) => {
    const u = String(url);
    if (u.startsWith("https://api.github.com/")) return new Response(JSON.stringify(release(over.digest ? { digest: over.digest } : {})), { status: 200 });
    if (u.startsWith(LHM_DOWNLOAD_PREFIX)) return Object.defineProperty(new Response(bytes, { status: 200 }), "url", { value: u });
    if (u === `http://127.0.0.1:${LHM_PORT}/data.json`) {
      if (!up) throw new Error("refused");
      return new Response(JSON.stringify(fixture), { status: 200 });
    }
    throw new Error(`unexpected request ${u}`);
  }) as unknown as typeof fetch;
  const src = new CpuTempSource({
    dir,
    platform: over.platform ?? "win32",
    fetch: fakeFetch,
    adminDir: "C:\\Program Files\\KesherAI\\LibreHardwareMonitor",
    extract: async (_zip, dest) => {
      await mkdir(join(dest, "LibreHardwareMonitor"), { recursive: true });
      await writeFile(join(dest, "LibreHardwareMonitor", "LibreHardwareMonitor.exe"), "exe");
    },
    run: async (file, args) => {
      ran.push([file, args]);
      if (over.elevated && file === "powershell.exe") return over.elevated();
      // The first successful start (task created, program up) or a run of the existing task brings the web server up.
      if ((file === "powershell.exe" && args.join(" ").includes("-EncodedCommand")) || args[0] === "/Run") up = true;
      if (args[0] === "/End") up = false;
      return 0;
    },
  });
  return { src, dir, ran, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

test("install: the official file is downloaded, checked, unpacked into KesherAI's folder with its settings; nothing else is done", async () => {
  const r = await rig();
  try {
    const st = await r.src.install();
    assert.equal(st.error, undefined);
    assert.deepEqual([st.installed, st.running, st.task, st.version], [true, false, false, "v9.9.9"]);
    const cfg = await readFile(join(r.dir, "app", "LibreHardwareMonitor", "LibreHardwareMonitor.config"), "utf8");
    assert.match(cfg, /127\.0\.0\.1/);
    assert.equal(existsSync(join(r.dir, "download.zip")), false, "the zip is removed");
    assert.equal(r.ran.length, 0, "installing starts nothing");
  } finally {
    await r.cleanup();
  }
});

test("install refuses a file whose hash is wrong, and installs nothing", async () => {
  const r = await rig({ digest: `sha256:${"0".repeat(64)}` });
  try {
    const st = await r.src.install();
    assert.match(st.error ?? "", /SHA-256/);
    assert.equal(st.installed, false);
    assert.equal(existsSync(join(r.dir, "app")), false);
  } finally {
    await r.cleanup();
  }
});

test("start: one permission prompt creates a highest-rights task and starts it; later starts use the task, no prompt", async () => {
  const r = await rig();
  try {
    await r.src.install();
    const st = await r.src.start();
    assert.equal(st.error, undefined);
    assert.deepEqual([st.running, st.task], [true, true]);
    const [file, args] = r.ran[0]!;
    assert.equal(file, "powershell.exe");
    const encoded = /'-EncodedCommand','([A-Za-z0-9+/=]+)'/.exec(args.join(" "))![1]!;
    const script = Buffer.from(encoded, "base64").toString("utf16le");
    assert.match(args.join(" "), /-Verb RunAs/);
    assert.match(script, /\/RL HIGHEST/);
    assert.ok(script.includes("/TR ('\"' + 'C:\\Program Files\\KesherAI\\LibreHardwareMonitor\\LibreHardwareMonitor.exe' + '\"')"), "the task starts the admin-folder copy");
    assert.ok(script.includes(`'LibreHardwareMonitor.exe' = '${createHash("sha256").update("exe").digest("hex")}'`), "the copy is checked against the hash from install");
    assert.match(script, /Get-FileHash/);
    assert.match(script, new RegExp(`exit ${HASH_MISMATCH_EXIT}`));
    assert.match(args.join(" "), /-PassThru/);
    assert.ok(script.includes(LHM_TASK));
    // A second start: the task, no PowerShell.
    r.ran.length = 0;
    await r.src.start();
    assert.deepEqual(r.ran, [["schtasks.exe", ["/Run", "/TN", LHM_TASK]]]);
    assert.equal(await r.src.read(), 71, "the temperature comes from its local web server");
  } finally {
    await r.cleanup();
  }
});

test("stop and remove: the task is ended and deleted, the folder goes", async () => {
  const r = await rig();
  try {
    await r.src.install();
    await r.src.start();
    r.ran.length = 0;
    assert.equal((await r.src.stop()).running, false);
    assert.deepEqual(r.ran[0], ["schtasks.exe", ["/End", "/TN", LHM_TASK]]);
    const st = await r.src.uninstall();
    assert.deepEqual([st.installed, st.task, st.error], [false, false, undefined]);
    assert.ok(r.ran.some(([, a]) => a[0] === "/Delete"));
    assert.equal(existsSync(join(r.dir, "app")), false);
  } finally {
    await r.cleanup();
  }
});

test("not Windows: unsupported, and nothing can be installed", async () => {
  const r = await rig({ platform: "linux" });
  try {
    assert.equal((await r.src.status()).supported, false);
    await assert.rejects(r.src.install(), /Windows only/);
  } finally {
    await r.cleanup();
  }
});

test("the elevated command carries the script encoded, with the exe path quoted safely", () => {
  const script = elevatedSetupScript("C:\\Users\\O'Neil\\app", "C:\\Program Files\\KesherAI\\LibreHardwareMonitor", { "LibreHardwareMonitor.exe": "a".repeat(64), "lib/x.dll": "b".repeat(64) });
  assert.match(script, /O''Neil/);
  assert.ok(script.includes(`'lib\\x.dll' = '${"b".repeat(64)}'`));
  const cmd = elevatedCommand(script);
  assert.equal(cmd.file, "powershell.exe");
  assert.ok(!cmd.args.join(" ").includes("O'Neil"), "the script is encoded, not pasted into the command line");
});

test("the guard's reader: the installed program first; the old reader asked rarely when it never answers", async () => {
  let now = 0;
  let installed = false;
  let lhm: number | undefined = 70;
  let oldCalls = 0;
  const f = chainedCpuTemp({ isInstalled: () => installed, read: async () => lhm }, async () => (oldCalls++, undefined), () => now);
  assert.equal(await f(), undefined);
  assert.equal(oldCalls, 1);
  now += 60_000;
  assert.equal(await f(), undefined);
  assert.equal(oldCalls, 1, "not again within 10 minutes");
  installed = true;
  assert.equal(await f(), 70);
  assert.equal(f.cheap, true, "a local request: the guard may ask at every check");
  lhm = undefined;
  assert.equal(await f(), undefined);
  assert.equal(f.cheap, false);
  now += 600_001;
  await f();
  assert.equal(oldCalls, 2);
});

test("promptOutcome: 0 is approved, the time limit is a timeout, any other code is a No", () => {
  assert.equal(promptOutcome(0), "approved");
  assert.equal(promptOutcome(RUN_TIMED_OUT), "timeout");
  assert.equal(promptOutcome(1), "declined");
});

test("start: while the prompt is open the status says waiting; approved afterwards", async () => {
  let answer!: (code: number) => void;
  const r = await rig({ elevated: () => new Promise<number>((ok) => (answer = ok)) });
  try {
    await r.src.install();
    const pending = r.src.start();
    // Poll until the prompt is up (a fixed 10 ms sleep was too short on a slow runner).
    let mid = await r.src.status();
    for (let i = 0; i < 400 && mid.prompt !== "waiting"; i++) {
      await new Promise((ok) => setTimeout(ok, 25));
      mid = await r.src.status();
    }
    assert.deepEqual([mid.busy, mid.prompt], ["starting", "waiting"]);
    answer(0);
    const st = await pending;
    assert.deepEqual([st.prompt, st.task, st.error], ["approved", true, undefined]);
  } finally {
    await r.cleanup();
  }
});

test("start: no answer in time and a No are reported separately, and neither creates the task", async () => {
  for (const [code, want, words] of [[RUN_TIMED_OUT, "timeout", /Nobody answered/], [1, "declined", /declined/]] as const) {
    const r = await rig({ elevated: async () => code });
    try {
      await r.src.install();
      const st = await r.src.start();
      assert.equal(st.prompt, want);
      assert.match(st.error ?? "", words);
      assert.equal(st.task, false);
    } finally {
      await r.cleanup();
    }
  }
});

test("the file list: only safe relative paths; an unsafe list never becomes an elevated script", () => {
  for (const ok of ["LibreHardwareMonitor.exe", "lib/x.dll", "a b/c.txt"]) assert.equal(safeManifestPath(ok), true, ok);
  for (const bad of ["", "../x.dll", "a/../../x", "C:/x.dll", "/abs.dll", "a\\b.dll", "it's.dll", "$env.dll", "a//b"]) assert.equal(safeManifestPath(bad), false, bad);
  assert.throws(() => elevatedSetupScript("C:\\s", "C:\\d", { "../evil.dll": "a".repeat(64), "LibreHardwareMonitor.exe": "a".repeat(64) }), /install it again/);
  assert.throws(() => elevatedSetupScript("C:\\s", "C:\\d", { "x.dll": "a".repeat(64) }), /install it again/, "the exe must be in the list");
  assert.throws(() => elevatedSetupScript("C:\\s", "C:\\d", { "LibreHardwareMonitor.exe": "nothex" }), /install it again/);
  assert.equal(defaultAdminDir({ ProgramFiles: "D:\\PF" }), "D:\\PF\\KesherAI\\LibreHardwareMonitor");
});

test("start: a file swapped in KesherAI's folder after install fails before any prompt", async () => {
  const r = await rig();
  try {
    await r.src.install();
    await writeFile(join(r.dir, "app", "LibreHardwareMonitor", "LibreHardwareMonitor.exe"), "swapped");
    const st = await r.src.start();
    assert.match(st.error ?? "", /changed since they were installed/);
    assert.equal(r.ran.length, 0, "no elevated run");
    assert.equal(st.task, false);
  } finally {
    await r.cleanup();
  }
});

test("start: a copy that fails the elevated hash check is reported and creates no task", async () => {
  const r = await rig({ elevated: async () => HASH_MISMATCH_EXIT });
  try {
    await r.src.install();
    const st = await r.src.start();
    assert.match(st.error ?? "", /changed while it was copied/);
    assert.equal(st.task, false);
  } finally {
    await r.cleanup();
  }
});

test("start: a task made before the admin folder (or an install without a file list) goes through the checked elevated setup again", async () => {
  const r = await rig();
  try {
    await r.src.install();
    // The state an older KesherAI left: a task to the user-folder copy, no file list.
    await writeFile(join(r.dir, "state.json"), JSON.stringify({ tag: "v1", exe: "app/LibreHardwareMonitor/LibreHardwareMonitor.exe", task: true }));
    const again = new CpuTempSource({ ...(r.src as unknown as { d: ConstructorParameters<typeof CpuTempSource>[0] }).d });
    const st = await again.start();
    assert.equal(st.error, undefined);
    assert.equal(r.ran.some(([, a]) => a[0] === "/Run"), false, "the old task is not run");
    assert.ok(r.ran.some(([f, a]) => f === "powershell.exe" && a.join(" ").includes("-EncodedCommand")), "one prompt makes the task again");
    const saved = JSON.parse(await readFile(join(r.dir, "state.json"), "utf8")) as { admin?: boolean; files?: Record<string, string>; task: boolean };
    assert.deepEqual([saved.task, saved.admin, Object.keys(saved.files ?? {}).sort()], [true, true, ["LibreHardwareMonitor.config", "LibreHardwareMonitor.exe"]]);
  } finally {
    await r.cleanup();
  }
});
