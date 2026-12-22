import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAgentMentions } from "./agent-mention.js";

const members = [
  { id: "claude", aliases: ["claude-code", "claude", "קלוד-קוד", "קלוד"] },
  { id: "codex", aliases: ["codex", "קודקס"] },
  { id: "local", aliases: ["local", "מקומי"] },
  { id: "ghostcli", aliases: ["ghostcli"] },
];
const parse = (s: string) => parseAgentMentions(s, members);

test("an English mention gives the agent and the rest as the task", () => {
  assert.deepEqual(parse("@claude-code fix the login test"), { agent: "claude", task: "fix the login test" });
  assert.deepEqual(parse("please @Codex: review it"), { agent: "codex", task: "please review it" });
  assert.deepEqual(parse("@ghostcli, run the tests"), { agent: "ghostcli", task: "run the tests" });
});

test("Hebrew names and direction marks", () => {
  assert.deepEqual(parse("@קלוד-קוד תקן את הבדיקה"), { agent: "claude", task: "תקן את הבדיקה" });
  assert.deepEqual(parse("\u200f@\u200fמקומי\u200f סכם את הקובץ"), { agent: "local", task: "סכם את הקובץ" });
  assert.deepEqual(parse("\u2067@codex\u2069 בדוק"), { agent: "codex", task: "בדוק" });
});

test("e-mail addresses, code, quotes and unknown names are not mentions", () => {
  for (const s of ["write to me@local.dev", "`@codex` is the syntax", "```\n@codex run\n```", "> @codex said so", 'the text "@codex go" stays', "הוא כתב “@קודקס” אתמול", "@nobody do it", "@codexx do it", "no mention"]) assert.equal(parse(s), undefined, s);
});

test("the first known mention wins, and code stays in the task", () => {
  assert.deepEqual(parse("@nobody @local explain `@codex` here"), { agent: "local", task: "@nobody explain `@codex` here" });
});
