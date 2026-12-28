/** Golden cases for privacy_small.rs (KS4.2): business.ts and secret-fields.ts. Made-up data only. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { managedPolicy, policyCheck } from "../../../packages/core/src/business.js";
import { isCardLabel, keyAllowedInSecretField, secretFieldOf, secretFieldRefusal, type FieldFacts } from "../../../packages/core/src/secret-fields.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const dir = mkdtempSync(join(tmpdir(), "kesher-policy-"));
const texts = [
  null, "", "x", "null", "[]", "5", "{}", '{"business":null}', '{"business":[]}', '{"business":{}}', '{"business":{"enabled":"true"}}', '{"business":{"enabled":1}}',
  '{"business":{"enabled":true}}', '{"business":{"enabled":false,"allowed":["copilot"]}}', '{"business":{"enabled":true,"allowed":"copilot"}}',
  '{"business":{"enabled":true,"allowed":["copilot","a_b-1","",".","a b","אב",1,null,"x\\n"]}}', '{"business":{"enabled":false},"business":{"enabled":true,"allowed":["a"]}}',
  '{"business":{"enabled":false,"enabled":true}}', '{"business":{"enabled":true},"business":5}', '\ufeff{"business":{"enabled":true}}', '{"business":{"enabled":true}} x', ' \r\n\t{"business":{"enabled":true,"extra":{"a":[1e999]}}}\n',
];
for (const [n, text] of texts.entries()) {
  const folder = mkdtempSync(join(dir, `${n}-`));
  if (text !== null) writeFileSync(join(folder, "policy.json"), text);
  const policy = managedPolicy(folder);
  add("policy", text, policy ? { policy, allows: ["copilot", "a", "other"].map(policyCheck(policy)) } : null);
}
rmSync(dir, { recursive: true, force: true });

const field = (f: FieldFacts) => add("field", f, secretFieldOf(f));
const words = [
  "card number", "Card_Num", "cardno", "card no.", "cardnobody", "creditcard", "credit-card", "cc-num", "xccnum", "a_cc_number", "CVV", "cvc2", "CVN", "csc", "cscx", "my_csc", "card code", "card security", "cardExp", "expiry date", "expiration-month", "exp_year", "expyear", "mm / yy", "MM/YY", "mm\u00a0/\u0085yy", "xmm/yy",
  "מספר כרטיס", "מספרהכרטיס", "כרטיס אשראי", "תוקף הכרטיס", "קוד אבטחה", "ספרות האבטחה", "Password", "PASSWD", "pwd", "user_pwd2", "apwd", "passcode", "pass phrase", "סיסמה", "one-time code", "onetimepass", "otp", "x_otp_1", "laptop", "verification code", "2FA", "mfa code", "קוד חד-פעמי", "קוד אימות",
  "email", "search", "card", "card\nnumber", "card\u2028number", "card\rnum", "card😀number", "cardאnumber", "pa\u017fsword", "\u212a card num", "CARD NUMBER", "Credit Card", "one\ttime\tcode", "",
];
for (const w of words) {
  field({ tag: "input", attrs: { name: w } });
  field({ label: w });
  add("label", w, isCardLabel(w));
}
for (const label of [undefined, 'textbox "Card number"', 'field (text) "CVC"', 'textbox "" card number', 'textbox "Name" cvv', 'a "card\nnumber"', 'a "\n" "cvv" b', '"cvv', 'x"\ny" cvv "z"']) add("label", label ?? null, isCardLabel(label));
const tags = [undefined, "", "input", "INPUT", "TextArea", "select", "div", "button", "h2"];
const extras: Record<string, string>[] = [{}, { contenteditable: "" }, { contenteditable: "TRUE" }, { contenteditable: "plaintext-only" }, { contenteditable: "false" }, { role: "TextBox" }, { role: "button" }];
for (const tag of tags) {
  for (const extra of extras) field({ ...(tag === undefined ? {} : { tag }), attrs: { ...extra, name: "cvv" } });
}
for (const type of ["password", "PassWord", "button", "submit", "reset", "checkbox", "radio", "file", "image", "hidden", "range", "color", "text", ""]) {
  for (const tag of ["input", "textarea", undefined]) field({ ...(tag ? { tag } : {}), attrs: { type, name: "card number" } });
}
for (const autocomplete of [
  "current-password", "NEW-PASSWORD", "section-a new-password webauthn", "one-time-code", "cc-number", "cc-csc", "cc-exp", "cc-exp-month", "cc-exp-year", "cc-name", "cc-type", "xcc-number", "cc-numbers", "a\u00a0cc-csc", "a\u0085cc-csc", "cc-csc\ufeff", "a\nnew-password", "current-password one-time-code", "off",
]) field({ tag: "input", attrs: { autocomplete } });
for (const key of ["name", "id", "aria-label", "placeholder", "data-testid", "title"]) field({ tag: "input", attrs: { [key]: "cvv" } });
field({ tag: "input", attrs: { name: "card", id: "number" } });
field({ tag: "input", attrs: { name: "", id: "one", placeholder: "time" }, label: "code" });
field({ tag: "input", attrs: { name: "password" }, label: "cvv" });
field({});

for (const kind of ["password", "otp", "card"] as const) for (const action of ["write", "read"] as const) add("refusal", [kind, action], secretFieldRefusal(kind, action));
for (const combo of ["", "+", "a", "Tab", "tab", "Shift+Tab", "SHIFT + Tab", "Control+v", "Control+Enter", "Shift+a", "Enter", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "Backspace", "Delete", "Shift++Tab", "Tab+", " Enter ", "\u0085Tab", "\ufeffTab", "Shift+Shift+End", "Alt+Shift+Tab"]) {
  add("key", combo, keyAllowedInSecretField(combo));
}
writeGolden("privacy-small", cases);
