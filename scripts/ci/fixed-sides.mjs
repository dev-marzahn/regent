import postcss from "postcss";
import { childNodes, propKeyName, unwrapExpr } from "./ast-children.mjs";

const SIDES = [
  { l: "l", s: "s", left: "left", start: "start" },
  { l: "r", s: "e", left: "right", start: "end" },
];
const SPACING_CLASSES = new Map(
  SIDES.flatMap(({ l, s, left, start }) => [
    ...["m", "p", "scroll-m", "scroll-p"].map((box) => [box + l, `${box}${s}-`]),
    [left, `${start}-`],
  ]),
);
const EDGE_CLASSES = new Map(
  SIDES.flatMap(({ l, s, left, start }) => [
    [`border-${l}`, `border-${s}`],
    [`rounded-${l}`, `rounded-${s}`],
    [`rounded-t${l}`, `rounded-s${s}`],
    [`rounded-b${l}`, `rounded-e${s}`],
    [`text-${left}`, `text-${start}`],
  ]),
);
const PROPERTIES = new Map(
  SIDES.flatMap(({ left, start }) => [
    [left, `inset-inline-${start}`],
    ...["margin", "padding", "scroll-margin", "scroll-padding"].map((box) => [
      `${box}-${left}`,
      `${box}-inline-${start}`,
    ]),
    ...["", "-width", "-style", "-color"].map((part) => [
      `border-${left}${part}`,
      `border-inline-${start}${part}`,
    ]),
    [`border-top-${left}-radius`, `border-start-${start}-radius`],
    [`border-bottom-${left}-radius`, `border-end-${start}-radius`],
  ]),
);
const ALIGNMENTS = new Map(SIDES.map(({ left, start }) => [left, `text-align: ${start}`]));
const FOUR_SIDED = new Map([
  ...["margin", "padding", "inset", "scroll-margin", "scroll-padding"].map((box) => [
    box,
    `${box}-inline`,
  ]),
  ...["width", "style", "color"].map((part) => [`border-${part}`, `border-inline-${part}`]),
]);
const FOUR_SIDED_CLASSES = new Map([
  ["m", "margin"],
  ["p", "padding"],
  ["inset", "inset"],
  ["scroll-m", "scroll-margin"],
  ["scroll-p", "scroll-padding"],
]);

const oneOf = (names) => [...names.keys()].join("|");
const CLASS = new RegExp(
  `^(?<variants>.*:)?!?-?(?:${[
    `(?<spacing>${oneOf(SPACING_CLASSES)})-(?<size>(?:[\\d[(].*?|auto|px|full)?)`,
    `(?<edge>${oneOf(EDGE_CLASSES)})(?:-.*)?`,
    `(?<box>${oneOf(FOUR_SIDED_CLASSES)})-\\[(?<sides>.+)\\]`,
    "\\[(?<prop>[a-z-]+):(?<value>.+)\\]",
  ].join("|")})!?$`,
);
const DIRECTION_VARIANT = /(?:^|:)(?:not-)?(?:ltr|rtl)(?:$|:)/;
const DIRECTION_SELECTOR = /(?<!data-)\[dir=["']?(?:ltr|rtl)["']?\]|:dir\((?:ltr|rtl)\)/;
const SELECTOR_LIST = /:(?:is|where)\(((?:[^()]|\([^()]*\))*)\)/g;
const SAFE_AREA = /safe-area-inset-(?:left|right)/;
const HALFWAY = /^(?:1\/2|\[50%\])$/;
const CENTRING_CLASS = /(?<![\w-])(?:-translate-(?:x-)?(?:1\/2|\[50%\])|translate-(?:x-)?\[-50%\])/;
const CENTRING_STYLE = /\btranslate(?:X|3d)?["']?\s*[:(]\s*["'`]?-50%/i;
const CSS_POSITION = /^(?:absolute|fixed|relative|sticky)$/;
const FUNCTION_TYPES = new Set(["TSFunctionType", "TSMethodSignature"]);
const COMPONENT_TYPE = /^(?:V?FC|\w*Component(?:Type|Class)?|forwardRef|memo)$/;
const JSX_ELEMENTS = new Set(["JSXElement", "JSXFragment"]);

const centres = (scope) => CENTRING_CLASS.test(scope) || CENTRING_STYLE.test(scope);

function logicalDeclaration(prop, value, scope) {
  if (SAFE_AREA.test(value)) return undefined;
  if (prop === "text-align") return ALIGNMENTS.get(value);
  if (!FOUR_SIDED.has(prop)) {
    const isCentred = prop === "left" && value === "50%" && centres(scope);
    return isCentred ? undefined : PROPERTIES.get(prop);
  }
  const [top, right = top, , left = right] = postcss.list.space(value);
  const isCentred = prop === "inset" && left === "50%" && centres(scope);
  return left === right || isCentred ? undefined : FOUR_SIDED.get(prop);
}

function isForOneDirection(condition) {
  const withoutLists = condition.replace(SELECTOR_LIST, (_, list) =>
    postcss.list.comma(list).every(isForOneDirection) ? ":dir(ltr)" : "",
  );
  return DIRECTION_VARIANT.test(withoutLists) || DIRECTION_SELECTOR.test(withoutLists);
}

function logicalClass(token, scope) {
  const match = CLASS.exec(token);
  if (!match) return undefined;
  const { variants = "", spacing, size, edge, box, sides, prop, value } = match.groups;
  if (isForOneDirection(variants)) return undefined;
  if (edge) return EDGE_CLASSES.get(edge);
  if (spacing) {
    const isCentred = spacing === "left" && HALFWAY.test(size) && centres(scope);
    return isCentred || SAFE_AREA.test(size) ? undefined : SPACING_CLASSES.get(spacing);
  }
  const written = (sides ?? value).replaceAll("_", " ");
  return logicalDeclaration(prop ?? FOUR_SIDED_CLASSES.get(box), written, scope);
}

function reportSide(written, replacement, line, push) {
  if (replacement) {
    push("fixed-side", line, `\`${written}\` fixes a side of the screen: use \`${replacement}\``);
  }
}

function classHits(text, startLine, scope, push) {
  for (const [index, row] of text.split("\n").entries()) {
    for (const token of row.split(/\s+/)) {
      reportSide(token, logicalClass(token, scope), startLine + index, push);
    }
  }
}

function possibleValues(node) {
  const { type, consequent, alternate, left, right, value, quasis } = unwrapExpr(node);
  if (type === "ConditionalExpression") return [consequent, alternate].flatMap(possibleValues);
  if (type === "LogicalExpression") return [left, right].flatMap(possibleValues);
  return [String(value ?? quasis?.map((quasi) => quasi.value.raw).join("") ?? "")];
}

function inlineStyleHits({ properties }, isStyle, scope, push) {
  const named = properties
    .filter(({ type }) => type === "ObjectProperty")
    .map((property) => ({ name: propKeyName(property), ...property }))
    .filter(({ name }) => name);
  const isPositioned = named.some(
    ({ name, value }) =>
      name === "position" && possibleValues(value).some((possible) => CSS_POSITION.test(possible)),
  );
  for (const { name, value, loc } of named) {
    if (!isStyle && !isPositioned && (name === "left" || name === "right")) continue;
    const prop = name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    const replacement = possibleValues(value)
      .map((possible) => logicalDeclaration(prop, possible, scope))
      .find(Boolean)
      ?.replace(/-(\w)/g, (_, letter) => letter.toUpperCase());
    reportSide(name, replacement, loc.start.line, push);
  }
}

function takesPropsType({ typeName, callee }) {
  const name = typeName ?? callee;
  return COMPONENT_TYPE.test(name?.right?.name ?? name?.property?.name ?? name?.name);
}

function isStyleType(type) {
  if (FUNCTION_TYPES.has(type.type) || takesPropsType(type)) return false;
  return type.name === "CSSProperties" || childNodes(type).some(isStyleType);
}

function isTypedAsStyle(node) {
  const isTypedCall = node.type === "CallExpression" && !takesPropsType(node);
  const typeArguments = isTypedCall ? node.typeParameters : undefined;
  const type = node.id?.typeAnnotation ?? node.typeAnnotation ?? node.returnType ?? typeArguments;
  return Boolean(type) && isStyleType(type);
}

function isCallStatement({ type, init }) {
  if (type === "VariableDeclarator") return unwrapExpr(init)?.type === "CallExpression";
  return type === "ExpressionStatement";
}

function holdsStyle(node, parentHoldsStyle) {
  if (node.type === "JSXAttribute") return /style$/i.test(node.name.name);
  return isTypedAsStyle(node) || (parentHoldsStyle && !isCallStatement(node));
}

function nestedElements(node) {
  return childNodes(node).flatMap((child) =>
    JSX_ELEMENTS.has(child.type) ? [child] : nestedElements(child),
  );
}

function ownAttributes(openingElement, src) {
  return nestedElements(openingElement).reduce(
    (text, { start, end }) => text.replace(src.slice(start, end), ""),
    src.slice(openingElement.start, openingElement.end),
  );
}

function centringScope(node, text, parentScope, src) {
  if (node.type === "JSXOpeningElement") return ownAttributes(node, src);
  if (/Function/.test(node.type)) return undefined;
  const joinsClasses = node.type === "CallExpression" || node.type === "TemplateLiteral";
  return parentScope ?? (joinsClasses ? text : undefined);
}

export function sourceSideHits(node, src, push, parent = {}) {
  const text = src.slice(node.start, node.end);
  const isStyle = holdsStyle(node, parent.isStyle);
  const scope = centringScope(node, text, parent.scope, src);
  const line = node.loc.start.line;
  if (node.type === "ObjectExpression") inlineStyleHits(node, isStyle, scope ?? text, push);
  if (node.type === "StringLiteral") classHits(node.value, line, scope ?? text, push);
  if (node.type === "TemplateElement") classHits(node.value.raw, line, scope, push);
  for (const child of childNodes(node)) sourceSideHits(child, src, push, { isStyle, scope });
}

function isInsideOneDirection(node) {
  if (!node || node.type === "root") return false;
  const conditions = node.selectors ?? [node.params ?? ""];
  return conditions.every(isForOneDirection) || isInsideOneDirection(node.parent);
}

function ownDeclarations({ nodes }) {
  return nodes.filter((node) => !node.nodes).join(";");
}

export function cssSideHits(css, push) {
  postcss.parse(css).walk((node) => {
    if (isInsideOneDirection(node.parent)) return;
    const line = node.source.start.line;
    if (node.type === "atrule" && node.name === "apply") {
      classHits(node.params, line, ownDeclarations(node.parent), push);
    }
    if (node.type !== "decl") return;
    const scope = ownDeclarations(node.parent);
    reportSide(node.prop, logicalDeclaration(node.prop, node.value, scope), line, push);
  });
}
