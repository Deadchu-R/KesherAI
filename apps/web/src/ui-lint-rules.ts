/* eslint-disable @typescript-eslint/no-explicit-any -- ESLint AST nodes are dynamic by nature; no parser's node types are importable from an app file */
import type { Rule } from "eslint";

/**
 * The four UI rules of the text-overflow + RTL research (2026-12-05), as ESLint rule modules:
 * `no-raw-leaf-margin` (a raw physical margin on a leaf element pushes text out of its box),
 * `no-reverse-flex` (row-reverse / column-reverse fakes RTL), `no-physical-direction-classes`
 * (left/right class tokens mean Hebrew RTL and English LTR disagree) and
 * `no-truncation-around-focusables` (an ellipsis wrapper around a link, button or input clips
 * its focus ring).
 *
 * The root eslint.config.js is not part of this task, so `ui-lint-rules.test.ts` runs these
 * rules with ESLint's own Linter over every interface file: CI (pnpm test) fails on a violation.
 * To make `pnpm lint` carry them as well, import this file from eslint.config.js and register
 * it there as the plugin `kesher-ui`.
 */
export const uiLintRules = {
  "no-raw-leaf-margin": {
    meta: {
      type: "problem",
      docs: { description: "no raw physical margin on a leaf element: spacing belongs on the container (gap/padding) or in a logical margin" },
      schema: [],
      messages: {
        raw: "Raw physical margin `{{what}}` on a leaf element pushes its text out of the box (it escapes at 390 px). Put the spacing on the container (gap/padding) or use a logical margin (marginInlineStart/End, marginBlockStart).",
      },
    },
    create(context: Rule.RuleContext) {
      return {
        // A leaf element renders text or nothing — a raw margin there escapes the box.
        JSXElement(element: any) {
          if (!isLeaf(element)) return;
          const opening = element.openingElement;
          for (const prop of styleProps(opening)) {
            // marginTop → margin-top; marginInlineStart stays a logical margin and is allowed.
            const kebab: string = String(prop.key).replace(/[A-Z]/g, (c: string) => `-${c.toLowerCase()}`);
            if (/^margin(?:-top|-right|-bottom|-left)?$/.test(kebab) && !isZero(prop.value)) context.report({ node: prop.value, messageId: "raw", data: { what: String(prop.key) } });
          }
          for (const token of classText(opening).split(/\s+/)) {
            if (/^-?m[trblxy]?-(?:\[|[1-9]|auto)/.test(token)) context.report({ node: opening, messageId: "raw", data: { what: token } });
          }
        },
      };
    },
  },
  "no-reverse-flex": {
    meta: {
      type: "problem",
      docs: { description: "no flex row-reverse / column-reverse: it flips the layout to fake RTL" },
      schema: [],
      messages: { reverse: "flex-direction `{{what}}` flips the order to fake RTL. Keep the natural order and use logical properties (margin-inline, inset-inline) instead." },
    },
    create(context: Rule.RuleContext) {
      return {
        JSXOpeningElement(opening: any) {
          if (/\b(?:row-reverse|column-reverse|col-reverse)\b/.test(classText(opening))) context.report({ node: opening, messageId: "reverse", data: { what: "row/column-reverse" } });
          for (const prop of styleProps(opening)) {
            const value = prop.value.type === "Literal" ? String(prop.value.value) : "";
            if ((prop.key === "flexDirection" || prop.key === "flexFlow") && /reverse/.test(value)) context.report({ node: prop.value, messageId: "reverse", data: { what: value } });
          }
        },
      };
    },
  },
  "no-physical-direction-classes": {
    meta: {
      type: "problem",
      docs: { description: "no physical left/right class tokens: Hebrew RTL and English LTR need the opposite side" },
      schema: [],
      messages: { physical: "Physical directional class `{{token}}`. Use the logical class instead (start/end, ms/me, ps/pe, rounded-s/e, text-start/text-end)." },
    },
    create(context: Rule.RuleContext) {
      return {
        JSXOpeningElement(opening: any) {
          for (const token of classText(opening).split(/\s+/)) {
            if (PHYSICAL_DIRECTION_CLASS.test(token)) context.report({ node: opening, messageId: "physical", data: { token } });
          }
        },
      };
    },
  },
  "no-truncation-around-focusables": {
    meta: {
      type: "problem",
      docs: { description: "no ellipsis / nowrap wrapper around a link, button or input: overflow: hidden clips its focus ring" },
      schema: [],
      messages: {
        focusable: "This element truncates (ellipsis / nowrap) and encloses a focusable element: overflow: hidden clips its focus ring and can cut it off. Truncate the text inside the focusable instead.",
      },
    },
    create(context: Rule.RuleContext) {
      return {
        JSXElement(element: any) {
          const opening = element.openingElement;
          const truncates = classText(opening).split(/\s+/).some((t: string) => TRUNCATION_CLASS.test(t)) || isTruncatingStyle(styleProps(opening));
          if (truncates && focusableInside(element)) context.report({ node: element, messageId: "focusable" });
        },
      };
    },
  },
} satisfies Record<string, Rule.RuleModule>;

/** Tags a truncation wrapper may not enclose: they are focusable. */
const FOCUSABLE_TAGS = new Set(["a", "button", "input", "select", "textarea"]);
/** Roles that are focusable too (a div that acts as a link or a button). */
const FOCUSABLE_ROLES = new Set(["link", "button", "tab", "menuitem", "switch", "checkbox", "radio"]);
/** Class tokens that clip their text: Tailwind's `truncate`, this repo's `ell`, a line clamp. */
const TRUNCATION_CLASS = /^(?:truncate|ellipsis|text-ellipsis|ell|ell1|line-clamp(?:-\d+)?)$/;
/** Physical left/right class tokens: value utilities only, so words like `pl-main` or `cc-left` stay legal. */
const PHYSICAL_DIRECTION_CLASS =
  /^-?(?:ml|mr|pl|pr)-(?:\[|\d|auto)|^(?:left|right)-(?:\[|\d|auto)|^(?:text|align)-(?:left|right)$|^float-(?:left|right)$|^(?:rounded|border|divide)-(?:l|r|left|right)(?:-|$)/;

// Strings inside a JSX expression: "a b", `a ${b}`, a || b, a && b, c ? a : b.
function expressionStrings(node: any): string {
  if (!node) return "";
  if (node.type === "Literal") return typeof node.value === "string" ? node.value : "";
  if (node.type === "TemplateLiteral") {
    const text: string = node.quasis.map((q: any) => q.value.cooked ?? "").join(" ");
    return `${text} ${node.expressions.map(expressionStrings).join(" ")}`;
  }
  if (node.type === "LogicalExpression" || node.type === "BinaryExpression") return `${expressionStrings(node.left)} ${expressionStrings(node.right)}`;
  if (node.type === "ConditionalExpression") return `${expressionStrings(node.consequent)} ${expressionStrings(node.alternate)}`;
  return "";
}

// The class text of a JSX opening element ("" when it has no className).
function classText(opening: any): string {
  const attr = opening.attributes.find((a: any) => a.type === "JSXAttribute" && a.name.name === "className");
  if (!attr || !attr.value) return "";
  if (attr.value.type === "JSXExpressionContainer") return expressionStrings(attr.value.expression);
  return typeof attr.value.value === "string" ? attr.value.value : "";
}

// The { key, value } pairs of an inline style={{ ... }} object.
function styleProps(opening: any): Array<{ key: string; value: any }> {
  const attr = opening.attributes.find((a: any) => a.type === "JSXAttribute" && a.name.name === "style");
  if (!attr || !attr.value || attr.value.type !== "JSXExpressionContainer" || attr.value.expression.type !== "ObjectExpression") return [];
  return attr.value.expression.properties
    .filter((p: any) => p.type === "Property" && (p.key.type === "Identifier" || p.key.type === "Literal"))
    .map((p: any) => ({ key: p.key.type === "Identifier" ? p.key.name : String(p.key.value), value: p.value }));
}

// The literal value of a JSX attribute (undefined when it is an expression).
function literalAttr(opening: any, name: string): unknown {
  const attr = opening.attributes.find((a: any) => a.type === "JSXAttribute" && a.name.name === name);
  if (!attr || !attr.value) return undefined;
  if (attr.value.type === "Literal") return attr.value.value;
  if (attr.value.type === "JSXExpressionContainer" && attr.value.expression.type === "Literal") return attr.value.expression.value;
  return undefined;
}

// true when the node holds JSX anywhere inside it (a JSX child stops the walk at once).
function holdsJsx(node: any): boolean {
  if (!node || typeof node !== "object") return false;
  if (node.type === "JSXElement" || node.type === "JSXFragment") return true;
  for (const key of Object.keys(node)) {
    if (key === "parent") continue;
    const value = node[key];
    if (Array.isArray(value)) {
      if (value.some(holdsJsx)) return true;
    } else if (value && typeof value === "object" && typeof value.type === "string" && holdsJsx(value)) return true;
  }
  return false;
}

// A leaf element: it renders text or nothing, never another element.
function isLeaf(element: any): boolean {
  return element.children.every((child: any) => {
    if (child.type === "JSXElement" || child.type === "JSXFragment") return false;
    if (child.type === "JSXExpressionContainer") return !holdsJsx(child.expression);
    return true;
  });
}

// A literal 0 ("0", "0px", 0): a margin reset, not spacing that can push text out.
function isZero(node: any): boolean {
  if (!node || node.type !== "Literal") return false;
  if (typeof node.value === "number") return node.value === 0;
  if (typeof node.value === "string") return /^0+(?:px|em|rem|%)?$/i.test(node.value.trim());
  return false;
}

// true when the inline style clips its text: an ellipsis, a line clamp, or hidden + nowrap.
function isTruncatingStyle(props: Array<{ key: string; value: any }>): boolean {
  const value = (key: string) => props.find((p) => p.key === key)?.value;
  const textOverflow = value("textOverflow");
  if (textOverflow && textOverflow.type === "Literal" && String(textOverflow.value).includes("ellipsis")) return true;
  if (value("lineClamp") || value("WebkitLineClamp")) return true;
  const overflow = value("overflow");
  const whiteSpace = value("whiteSpace");
  return Boolean(overflow && whiteSpace && overflow.type === "Literal" && whiteSpace.type === "Literal" && overflow.value === "hidden" && whiteSpace.value === "nowrap");
}

// The first focusable element (link, button, input, …) under a wrapper, if any.
function focusableInside(element: any): any {
  let found: any = null;
  const walk = (node: any): void => {
    if (found || !node || typeof node !== "object") return;
    if (node.type === "JSXElement") {
      const opening = node.openingElement;
      const name = opening.name.type === "JSXIdentifier" ? opening.name.name : "";
      const tab = literalAttr(opening, "tabIndex");
      const role = literalAttr(opening, "role");
      if (FOCUSABLE_TAGS.has(name) || (typeof tab === "number" && tab >= 0) || (typeof role === "string" && FOCUSABLE_ROLES.has(role))) {
        found = node;
        return;
      }
    }
    for (const key of Object.keys(node)) {
      if (key === "parent") continue;
      const value = node[key];
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object" && typeof value.type === "string") walk(value);
    }
  };
  element.children.forEach(walk);
  return found;
}
