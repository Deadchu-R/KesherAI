import assert from "node:assert/strict";
import { test } from "node:test";
import { LogcatCrash, logcatEntry, logcatFilter } from "./android-logcat.js";

function row(pid: string, tag: string, text: string, level = "E") {
  const entry = logcatEntry(`12-15 09:00:00.500 ${pid} 100 ${level} ${tag} : ${text}`);
  assert.ok(entry);
  return entry;
}

test("logcat validates filters and parses threadtime fields", () => {
  assert.deepEqual(logcatFilter({ pid: "42", tag: "ActivityManager", level: "W", regex: "start|stop" }),
    { pid: "42", tag: "ActivityManager", minimum: 3, regex: "start|stop" });
  assert.throws(() => logcatFilter({ regex: "[" }));
  assert.throws(() => logcatFilter({ pid: "42*" }));
  assert.throws(() => logcatFilter({ level: "S" }));
  assert.equal(logcatEntry("--------- beginning of crash"), undefined);
  const entry = row("42", "ActivityManager", "process started", "I");
  assert.deepEqual([entry.pid, entry.tag, entry.severity, entry.message], ["42", "ActivityManager", 2, "process started"]);
});

test("logcat redacts credentials in both display and extracted Java crashes", () => {
  const sample = "example".repeat(2);
  const crash = new LogcatCrash("42");
  assert.ok(crash.add(row("42", "AndroidRuntime", "FATAL EXCEPTION: main")));
  assert.equal(crash.add(row("43", "AndroidRuntime", "FATAL EXCEPTION: other")), undefined);
  const entry = row("42", "AndroidRuntime", `Failure {"access_token":"${sample}"} Authorization: Bearer ${sample}`);
  assert.doesNotMatch(entry.message, new RegExp(sample));
  assert.doesNotMatch(entry.text, new RegExp(sample));
  const report = crash.add(entry);
  assert.match(report ?? "", /FATAL EXCEPTION: main[\s\S]*Failure/);
  assert.doesNotMatch(report ?? "", new RegExp(sample));
});

test("a PID-filtered native crash uses the process named in the tombstone", () => {
  const crash = new LogcatCrash("42");
  assert.equal(crash.add(row("900", "DEBUG", "*** *** ***", "F")), undefined);
  assert.equal(crash.add(row("900", "DEBUG", "pid: 43, tid: 100", "F")), undefined);
  assert.equal(crash.add(row("901", "DEBUG", "*** *** ***", "F")), undefined);
  assert.match(crash.add(row("901", "DEBUG", "pid: 42, tid: 100", "F")) ?? "", /\*\*\* \*\*\*[\s\S]*pid: 42/);
  assert.match(crash.add(row("901", "DEBUG", "backtrace:", "F")) ?? "", /backtrace:/);
});
