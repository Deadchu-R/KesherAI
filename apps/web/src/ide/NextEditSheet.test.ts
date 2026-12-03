import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextEditSheet, editStat, nextEditStep, type NextEditAction } from "./NextEditSheet";

/**
 * The phone's next-edit sheet (research c-35 §4.3): it renders the file, the
 * line and the size in both languages, and each of its three buttons — Accept,
 * Skip, Why — does its job. The sheet has no hooks, so the test can call it and
 * press its buttons directly instead of needing a DOM.
 */

const edit = { path: "src/UserView.tsx", line: 42, add: 2, del: 1 } as const;

/** Every element of a tree, parents before children. */
function walk(node: ReactNode, out: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(node)) {
    for (const n of node) walk(n, out);
    return out;
  }
  if (isValidElement(node)) {
    out.push(node);
    walk((node.props as { children?: ReactNode }).children, out);
  }
  return out;
}

/** The sheet's buttons in the order they show, each with a way to press it. */
function buttons(tree: ReactNode): { action: NextEditAction; press: () => void }[] {
  return walk(tree)
    .filter((e) => typeof e.props["data-action"] === "string")
    .map((e) => ({
      action: e.props["data-action"] as NextEditAction,
      press: () => (e.props.onClick as () => void)(),
    }));
}

test("renders the title and the three buttons in both languages", () => {
  const he = renderToStaticMarkup(createElement(NextEditSheet, { open: true, onAction: () => {}, ...edit }));
  assert.ok(he.includes("הצעה לעריכה ב-src/UserView.tsx (שורה 42) [+2/-1]"), he);
  assert.ok(he.includes("אישור") && he.includes("דלג") && he.includes("למה"), he);

  const en = renderToStaticMarkup(
    createElement(NextEditSheet, { open: true, locale: "en", onAction: () => {}, ...edit }),
  );
  assert.ok(en.includes("Suggested edit in src/UserView.tsx (line 42) [+2/-1]"), en);
  assert.ok(en.includes("Accept") && en.includes("Skip") && en.includes("Why"), en);
  assert.ok(!en.includes("אישור"), en);
});

test("shows nothing while closed, and the why line only when it is asked for", () => {
  assert.equal(renderToStaticMarkup(createElement(NextEditSheet, { open: false, onAction: () => {}, ...edit })), "");

  const quiet = renderToStaticMarkup(createElement(NextEditSheet, { open: true, onAction: () => {}, ...edit }));
  assert.ok(!quiet.includes("It saw the same handler below."), "no why line before it is asked for");

  const asked = renderToStaticMarkup(
    createElement(NextEditSheet, { open: true, whyOpen: true, why: "It saw the same handler below.", onAction: () => {}, ...edit }),
  );
  assert.ok(asked.includes("It saw the same handler below."), asked);

  const ownHe = renderToStaticMarkup(createElement(NextEditSheet, { open: true, whyOpen: true, onAction: () => {}, ...edit }));
  assert.ok(ownHe.includes("להמשיך את הקוד"), "the sheet's own why line when no reason is given");

  const own = renderToStaticMarkup(
    createElement(NextEditSheet, { open: true, whyOpen: true, locale: "en", onAction: () => {}, ...edit }),
  );
  assert.ok(own.includes("continuing the code from what precedes it"), own);
});

test("the three buttons call their action", () => {
  const got: NextEditAction[] = [];
  const pressed = buttons(NextEditSheet({ open: true, onAction: (a) => got.push(a), ...edit }));
  assert.deepEqual(pressed.map((b) => b.action), ["accept", "skip", "why"]);
  for (const b of pressed) b.press();
  assert.deepEqual(got, ["accept", "skip", "why"]);
});

test("what each button does to the sheet", () => {
  const open = { open: true, why: false };
  assert.deepEqual(nextEditStep(open, "accept"), { open: false, why: false }, "accept closes it and the caller inserts the edit");
  assert.deepEqual(nextEditStep(open, "skip"), { open: false, why: false }, "skip closes it and the caller throws the edit away");
  assert.deepEqual(nextEditStep(open, "why"), { open: true, why: true }, "why opens the why line");
  assert.deepEqual(nextEditStep({ open: true, why: true }, "why"), { open: true, why: false }, "why closes it again");
});

test("the size in the title", () => {
  assert.equal(editStat(2, 1), "[+2/-1]");
  assert.equal(editStat(3, 0), "[+3]");
  assert.equal(editStat(0, 2), "[-2]");
  assert.equal(editStat(0, 0), "");
});