import postcss from "postcss";
import { childNodes } from "./ast-children.mjs";
import { valuesOf, withoutConstants, withPick } from "./constant-values.mjs";
import { possibleLooks } from "./possible-looks.mjs";

const INTERACTION_VARIANT = /^(?:(?:group|peer)-)?(?:hover|focus|active|disabled)/;
const INTERACTION_SELECTOR = /:(?:hover|focus|active|disabled)/;
const NEGATION = /:not\((?:[^()]|\([^()]*\))*\)|^not-.*/g;
const SELECTED_STATES = [
  /(?:aria|data)-\[?(?:current|selected|pressed|checked|active)(?![\w-]|=["']?false)/,
  /data-\[?state=["']?(?:active|selected|checked|on)\b/,
  /(?:^|:|(?:has|group|peer)-)checked/,
  /\.(?:is-)?(?:active|selected|current)(?![\w-])/,
];
const PICKABLE_TAG = /^(?:button|a|Link|li|tr|label)$/;
const PICKABLE_ATTRIBUTE = /^(?:onClick|aria-(?:current|selected|pressed|checked))$/;

const SIGNS = {
  dialog: /^(?:tag=dialog|role=(?:alert)?dialog|bg-scrim)$/,
  menu: /^role=menu/,
  list: /^role=(?:listbox|option)$/,
  tooltip: /^role=tooltip$/,
  panel: /^tag=Panel$/,
  surface: /^bg-(?:surface|bg|pane|sidebar|white)/,
  notice: /^bg-(?:inverse|.+-soft)$/,
  selected: /^selected:bg-accent-soft$/,
  raised: /^shadow-(?:elev|elevated|md|lg|xl|2xl)$/,
  fixed: /^fixed$/,
  absolute: /^absolute$/,
  filling: /^inset-0$/,
  placed: /^(?:z-(?!auto$).+|(?:top|bottom)-full)$/,
  edged: /^(?:border|rounded)/,
  clickThrough: /^pointer-events-none$/,
};

const coversPage = (has) => has("fixed") && has("filling") && !has("clickThrough");
const isAnchored = (has) => has("absolute") && has("placed") && !has("filling");
const floats = (has) => has("raised") || has("fixed") || (isAnchored(has) && has("edged"));

const COPIES = {
  "Dialog or ConfirmDialog": (has) => has("dialog") || coversPage(has),
  "Popover with MenuItem": (has) => has("menu"),
  "Select or ModelPicker": (has) => has("list"),
  Tooltip: (has) => has("tooltip"),
  "a toast from notificationStore, or Button's inverse tone": (has) => has("notice") && floats(has),
  "Popover for a menu, Dialog for a dialog or sheet": (has) =>
    (has("surface") && floats(has)) || (has("panel") && isAnchored(has)),
  "ListRow, MenuItem, FilterChip or Segmented": (has) => has("selected"),
};

function signsIn(names) {
  return Object.keys(SIGNS).filter((sign) => names.some((name) => SIGNS[sign].test(name)));
}

function copiedComponent(looks) {
  const matchers = looks.map((look) => (sign) => look.includes(sign));
  return Object.keys(COPIES).find((name) => matchers.some(COPIES[name]));
}

function reportCopy(component, line, push) {
  if (component) {
    push("component-copy", line, `hand-made copy of a shared component: use ${component}`);
  }
}

function isSelectedState(condition) {
  const required = condition.replace(NEGATION, "");
  return SELECTED_STATES.some((state) => state.test(required));
}

function classSigns(text, isSelected) {
  const names = text.split(/\s+/).flatMap((token) => {
    const variants = token.split(/:(?![^[(]*[\])])/);
    const name = variants
      .pop()
      .replace(/^!|!$|\/[^/]+$/g, "")
      .replace(/[[(](?:var\()?--(?:color-|shadow-)?([\w-]+)\)*\]?$/, "$1");
    if (variants.some((variant) => INTERACTION_VARIANT.test(variant))) return [];
    return isSelected || variants.some(isSelectedState) ? [name, `selected:${name}`] : [name];
  });
  return signsIn(names);
}

function calledParts({ callee, arguments: args }, context) {
  if (callee.type === "Identifier") return args;
  if (!callee.object) return [callee, ...args];
  const isStoredFunction = valuesOf(callee.object, context).some(
    ({ value }) => value.type === "ObjectExpression",
  );
  return isStoredFunction ? args : [callee.object, ...args];
}

function textParts(node, context) {
  const { type, operator, computed, key, value } = node;
  if (type.endsWith("CallExpression")) return calledParts(node, context);
  if (type.endsWith("MemberExpression")) return [];
  if (type === "BinaryExpression" && operator !== "+") return [];
  if (type === "ObjectProperty" && !computed && key.type === "Identifier") return [value];
  return childNodes(node);
}

function isCondition(part, owner) {
  return owner.type === "ObjectProperty" && part === owner.value;
}

function textsOf(node, outerContext, isConditional = false) {
  return valuesOf(node, outerContext, isConditional).flatMap(({ value, context, isChosen }) => {
    const pickedText = (text) => [{ text, isChosen, picks: context.picks }];
    if (value.type === "StringLiteral") return pickedText(value.value);
    if (value.type === "TemplateElement") return pickedText(value.value.raw);
    const parts = textParts(value, context);
    if (parts.length === 0) return pickedText("");
    if (value.type === "ObjectExpression") {
      return parts.flatMap((part, index) => textsOf(part, withPick(context, value, index), true));
    }
    return parts.flatMap((part) =>
      textsOf(part, isCondition(part, value) ? withoutConstants(context) : context, isChosen),
    );
  });
}

export function jsxCopyHits({ name: tag, attributes, loc }, declarations, push) {
  const context = { declarations, picks: new Map() };
  const partsOf = (attribute, signsOf) =>
    attributes
      .filter(({ name, value }) => value && name.name === attribute)
      .flatMap(({ value }) => textsOf(value, context))
      .map(({ text, isChosen, picks }) => ({ signs: signsOf(text, isChosen), picks }));
  const isPickable =
    PICKABLE_TAG.test(tag.name) ||
    attributes.some(({ name }) => PICKABLE_ATTRIBUTE.test(name?.name));
  const looks = possibleLooks([
    { signs: signsIn([`tag=${tag.name}`]), picks: context.picks },
    ...partsOf("role", (text) => signsIn([`role=${text}`])),
    ...partsOf("className", (text, isChosen) => classSigns(text, isPickable && isChosen)),
  ]);
  reportCopy(copiedComponent(looks), loc.start.line, push);
}

function declarationClasses({ type, prop, value, params }) {
  if (type === "atrule") return params;
  const tokens = [...value.matchAll(/var\(\s*--(?:color-|shadow-)?([\w-]+)/g)];
  const withTokens = (utility) => tokens.map(([, token]) => `${utility}-${token}`).join(" ");
  if (prop === "position") return value;
  if (prop === "z-index") return `z-${value}`;
  if (prop === "pointer-events") return `pointer-events-${value}`;
  if (prop === "inset") return /^(?:0[a-z%]*\s*)+$/.test(value) ? "inset-0" : "";
  if (prop === "top" || prop === "bottom") return value === "100%" ? `${prop}-full` : "";
  if (prop === "background" || prop === "background-color") return withTokens("bg");
  if (prop === "box-shadow") return withTokens("shadow");
  return prop.startsWith("border") ? "border" : "";
}

function ownDeclarations(container) {
  return container.nodes.flatMap((node) => {
    if (node.type === "rule") return [];
    return node.nodes ? ownDeclarations(node) : [node];
  });
}

export function cssCopyHits(css, push) {
  postcss.parse(css).walkRules((rule) => {
    const resting = rule.selectors.filter(
      (selector) => !INTERACTION_SELECTOR.test(selector.replace(NEGATION, "")),
    );
    if (resting.length === 0) return;
    const classes = ownDeclarations(rule).map(declarationClasses).join(" ");
    const signs = classSigns(classes, resting.some(isSelectedState));
    reportCopy(copiedComponent([signs]), rule.source.start.line, push);
  });
}
