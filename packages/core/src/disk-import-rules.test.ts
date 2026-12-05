import { test } from "node:test";
import assert from "node:assert/strict";
import { expandTemplate, fileMasks, importedSource, MAX_RULES_BYTES, parseCleanerMl, parseRulesFile, parseWinapp2 } from "./disk-import-rules.js";
import { diskEnv, matchRule, recommend, riskOf, type DiskRec } from "./disk-rules.js";
import type { DiskIndex, IndexNode } from "./disk-index.js";

const W = diskEnv("win32", { SystemDrive: "C:", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local", APPDATA: "C:\\Users\\me\\AppData\\Roaming", SystemRoot: "C:\\Windows", ProgramData: "C:\\ProgramData" }, "C:\\Users\\me", "C:\\Users\\me\\AppData\\Local\\Temp");
const L = diskEnv("linux", {}, "/home/me", "/tmp");

const INI = `; winapp2
[Foo Cache *]
LangSecRef=3025
Detect=HKCU\\Software\\Foo
Default=False
FileKey1=%LocalAppData%\\Foo\\Cache|*.*|RECURSE
FileKey2=%AppData%\\Foo\\logs|*.log
FileKey3=%LocalAppData%\\Foo\\Profiles\\*\\cache2|*.*

[Bar Settings *]
FileKey1=%LocalAppData%\\Bar|state.dat

[Evil *]
FileKey1=%ProgramFiles%\\Evil|*.*
FileKey2=%LocalAppData%\\..\\..\\Windows|*.*
FileKey3=%LocalAppData%|*.*
FileKey4=%SystemRoot%\\System32|*.*

[Registry Only *]
RegKey1=HKCU\\Software\\X

[Excluding *]
FileKey1=%LocalAppData%\\Q|*.*
ExcludeKey1=FILE|%LocalAppData%\\Q\\keep|*.*
`;

test("winapp2: whole-folder and exact-file targets kept, masks, registry, excludes and sandbox escapes skipped with a reason", () => {
  const r = parseWinapp2(INI, W);
  assert.equal(r.total, 5);
  assert.deepEqual(r.rules.map((x) => [x.name, x.targets.map((t) => `${t.kind}:${t.tpl}`)]), [
    ["Foo Cache *", ["dir:%LocalAppData%\\Foo\\Cache", "file:%AppData%\\Foo\\logs\\*.log", "dir:%LocalAppData%\\Foo\\Profiles\\*\\cache2"]],
    ["Bar Settings *", ["file:%LocalAppData%\\Bar\\state.dat"]],
  ]);
  const why = (n: string) => r.skipped.filter((s) => s.name === n).map((s) => s.reason);
  assert.equal(why("Evil *").length, 4);
  assert.ok(why("Registry Only *")[0]!.includes("registry"));
  assert.ok(why("Excluding *")[0]!.includes("ExcludeKey"));
});

test("sandbox: only strictly below the known roots, no .. and no unknown variables", () => {
  assert.equal(expandTemplate("%LocalAppData%\\Foo", W).ok, true);
  assert.equal(expandTemplate("%LocalAppData%", W).ok, false);
  assert.equal(expandTemplate("%LocalAppData%\\*", W).ok, false);
  assert.equal(expandTemplate("%LocalAppData%\\Foo\\*", W).ok, true);
  assert.equal(expandTemplate("%ProgramFiles%\\X", W).ok, false);
  assert.equal(expandTemplate("C:\\Windows\\System32", W).ok, false);
  assert.equal(expandTemplate("%LocalAppData%\\..\\x", W).ok, false);
  assert.equal(expandTemplate("~/.cache/foo", L).ok, true);
  assert.equal(expandTemplate("$XDG_CACHE_HOME/foo", L).ok, true);
  assert.equal(expandTemplate("/etc/foo", L).ok, false);
  assert.equal(expandTemplate("~", L).ok, false);
});

const CML = `<?xml version="1.0"?>
<cleaner id="foo"><label>Foo</label>
  <option id="cache"><label>Cache</label>
    <action command="delete" search="walk.all" path="~/.cache/foo"/>
    <action command="delete" search="glob" path="$XDG_CACHE_HOME/foo2/*"/>
    <action command="delete" search="file" path="~/.foo/state.db"/>
    <action command="delete" search="walk.files" path="%LocalAppData%\\Foo" os="windows"/>
  </option>
  <option id="history"><label>History</label>
    <action command="delete" search="walk.files" path="~/.foo/h" regex="\\.log$"/>
    <action command="shred" search="file" path="~/.foo/x"/>
  </option>
  <option id="outside"><label>Out</label>
    <action command="delete" search="walk.all" path="/etc/foo"/>
  </option>
</cleaner>`;

test("CleanerML: whole folders, trailing-glob and exact files for this OS; filters, shred and outside paths skipped", () => {
  const r = parseCleanerMl(CML, L);
  assert.equal(r.total, 3);
  assert.deepEqual(r.rules.map((x) => [x.name, x.targets.map((t) => `${t.kind}:${t.tpl}`)]), [["Foo · Cache", ["dir:~/.cache/foo", "dir:$XDG_CACHE_HOME/foo2", "file:~/.foo/state.db"]]]);
  assert.equal(r.skipped.length, 2);
});

test("a file is checked: size limit, format, a hostile one only skips", () => {
  assert.throws(() => parseRulesFile("[x]\n" + "a".repeat(MAX_RULES_BYTES), W), /bigger/);
  assert.throws(() => parseRulesFile("hello", W), /Not a/);
  assert.throws(() => parseRulesFile("<html></html>", W), /CleanerML/);
  assert.equal(parseRulesFile(INI, W).rules.length, 2);
  assert.equal(parseRulesFile(CML, L).rules.length, 1);
});

test("matching: never safe, built-in rules win, wildcard folders match one level, the guard still wins in recs", () => {
  const src = importedSource(parseWinapp2(INI, W).rules, W);
  const hit = matchRule("C:\\Users\\me\\AppData\\Local\\Foo\\Cache", "dir", W, undefined, src);
  assert.equal(hit?.risk, "check");
  assert.equal(hit?.action, "quarantine");
  assert.match(hit!.en, /winapp2/);
  assert.equal(matchRule("C:\\Users\\me\\AppData\\Local\\Foo\\Profiles\\ab12\\cache2", "dir", W, undefined, src)?.id.startsWith("imp-"), true);
  assert.equal(matchRule("C:\\Users\\me\\AppData\\Local\\Foo\\Profiles\\a\\b\\cache2", "dir", W, undefined, src), undefined);
  assert.equal(matchRule("C:\\Users\\me\\AppData\\Local\\Bar\\state.dat", "file", W, undefined, src)?.kind, "file");
  assert.equal(matchRule("C:\\Users\\me\\AppData\\Local\\Foo\\Cache", "dir", W), undefined, "without the import nothing matches");
  // a built-in rule wins over an import that points at the same place
  const same = importedSource([{ id: "x", name: "Temp", source: "winapp2", targets: [{ tpl: "%LocalAppData%\\Temp", kind: "dir" }] }], W);
  assert.equal(matchRule("C:\\Users\\me\\AppData\\Local\\Temp", "dir", W, undefined, same)?.id, "user-temp");
  assert.equal(riskOf("C:\\Users\\me\\AppData\\Local\\Foo\\Cache", "dir", W, undefined, src).risk, "check");
  // the guard: a rule that points at a protected place never even gets in (and recs would show it as never anyway)
  const prot = importedSource([{ id: "p", name: "Docker", source: "winapp2", targets: [{ tpl: "%LocalAppData%\\Docker\\wsl", kind: "dir" }] }], W);
  assert.equal(prot.size, 0);
  assert.equal(expandTemplate("%LocalAppData%\\Docker\\wsl", W).ok, false);
  const idx: DiskIndex = { at: "", ms: 1, root: "C:\\", engine: "walker", entries: 1, partial: false, tree: node("C:\\", 9, [node("Users", 9, [node("me", 9, [node("AppData", 9, [node("Local", 9, [node("Foo", 9, [node("Cache", 9)])])])])])]) };
  const recs: DiskRec[] = recommend(idx, W, Date.now(), 1, src);
  assert.deepEqual(recs.map((r) => [r.ruleId.startsWith("imp-"), r.risk, r.action]), [[true, "check", "quarantine"]]);
});

function node(n: string, b: number, k?: IndexNode[]): IndexNode {
  return { n, b, c: 1, ...(k ? { k } : {}) };
}

test("many rules stay quick", () => {
  const rules = Array.from({ length: 3000 }, (_, i) => ({ id: `r${i}`, name: `R${i}`, source: "winapp2" as const, targets: [{ tpl: `%LocalAppData%\\App${i}\\Cache`, kind: "dir" as const }, { tpl: `%LocalAppData%\\App${i}\\*\\tmp`, kind: "dir" as const }] }));
  const src = importedSource(rules, W);
  const t = Date.now();
  for (let i = 0; i < 2000; i++) src.match(`C:\\Users\\me\\Other\\Folder${i}`, "dir", W);
  assert.ok(Date.now() - t < 1500);
  assert.equal(src.match("C:\\Users\\me\\AppData\\Local\\App7\\Cache", "dir", W)?.id, "imp-r7");
});

test("file masks: plain names with * and ? only; paths, regex-looking text and bare wildcards are refused", () => {
  assert.deepEqual(fileMasks("*.log;*.tmp"), ["*.log", "*.tmp"]);
  assert.deepEqual(fileMasks("crash?.dmp"), ["crash?.dmp"]);
  assert.deepEqual(fileMasks("*"), []);
  assert.deepEqual(fileMasks("*.*"), []);
  assert.deepEqual(fileMasks("a\\b*.log"), []);
  assert.deepEqual(fileMasks("../*.log"), []);
  assert.deepEqual(fileMasks("(a|b).log"), []);
  assert.deepEqual(fileMasks("*.log;*.tmp;*.old;*.bak;*.dmp"), [], "too many masks in one key");
  assert.deepEqual(fileMasks("state.dat"), [], "an exact name is not a mask");
});

test("winapp2 masks become file targets (RECURSE below); a mask on a root is refused by the sandbox", () => {
  const r = parseWinapp2(`[Logs *]
FileKey1=%LocalAppData%\\Foo|*.log;*.dmp|RECURSE
FileKey2=%LocalAppData%\\Bar|*.old
FileKey3=%LocalAppData%|*.log
`, W);
  assert.deepEqual(r.rules[0]!.targets.map((t) => `${t.tpl}${t.recurse ? " (recurse)" : ""}`), ["%LocalAppData%\\Foo\\*.log (recurse)", "%LocalAppData%\\Foo\\*.dmp (recurse)", "%LocalAppData%\\Bar\\*.old"]);
  assert.equal(r.skipped.length, 1, "the root-level mask is refused with a reason");
  const src = importedSource(r.rules, W);
  const dm = (p: string) => src.match(p, "file", W);
  assert.ok(dm("C:\\Users\\me\\AppData\\Local\\Foo\\big.log"), "in the folder");
  assert.ok(dm("C:\\Users\\me\\AppData\\Local\\Foo\\sub\\deep\\x.DMP"), "recursive, any case");
  assert.equal(dm("C:\\Users\\me\\AppData\\Local\\Foo\\big.txt"), undefined);
  assert.ok(dm("C:\\Users\\me\\AppData\\Local\\Bar\\a.old"));
  assert.equal(dm("C:\\Users\\me\\AppData\\Local\\Bar\\sub\\a.old"), undefined, "no RECURSE: only the folder itself");
  assert.equal(dm("C:\\Users\\me\\AppData\\Local\\Foo\\big.log")?.risk, "check");
});

test("CleanerML: a glob with a file-name mask in a plain folder is a file target; a wildcard folder is not", () => {
  const r = parseCleanerMl(`<cleaner id="x"><label>X</label><option id="l"><label>Logs</label>
    <action command="delete" search="glob" path="~/.cache/x/*.log"/>
    <action command="delete" search="glob" path="~/.cache/y*/*.log"/>
  </option></cleaner>`, L);
  assert.deepEqual(r.rules[0]!.targets.map((t) => `${t.kind}:${t.tpl}`), ["file:~/.cache/x/*.log"]);
  assert.ok(importedSource(r.rules, L).match("/home/me/.cache/x/big.log", "file", L));
});
