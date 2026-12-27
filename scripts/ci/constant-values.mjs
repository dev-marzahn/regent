import { childNodes, propKeyName, unwrapExpr } from "./ast-children.mjs";

const OPENS_SCOPE = /Function|Method|^(?:BlockStatement|CatchClause|SwitchStatement|For.*)$/;
const HOLDS_NO_TEXT = /Function|^JSX|^(?:New|Class)Expression$/;
const NAMED_DECLARATION = /^(?:Function|Class)Declaration$/;
const LITERAL_KEY = /^(?:String|Numeric|Boolean)Literal$/;
const POSITION_KEYS = new Set(["start", "end", "loc", "extra"]);

function boundNames({ type, name, properties, elements, value, left, argument }) {
  if (type === "Identifier") return [name];
  const inner = properties ?? elements ?? [value ?? left ?? argument];
  return inner.filter(Boolean).flatMap(boundNames);
}

export function declarationsIn(node, outerScope = node) {
  const scope = OPENS_SCOPE.test(node.type) ? node : outerScope;
  const isConstant = node.type === "VariableDeclaration" && node.kind === "const";
  const constants = isConstant ? node.declarations.filter(({ id }) => id.name) : [];
  const variables = (node.declarations ?? []).filter((declared) => !constants.includes(declared));
  const opaque = [...variables.map(({ id }) => id), ...(node.params ?? []), node.param];
  const ownName = NAMED_DECLARATION.test(node.type) && node.id ? [node.id.name] : [];
  return [
    ...ownName.map((name) => ({ name, scope: outerScope })),
    ...constants.map(({ id, init }) => ({ name: id.name, init, scope })),
    ...opaque
      .filter(Boolean)
      .flatMap(boundNames)
      .map((name) => ({ name, scope })),
    ...childNodes(node).flatMap((child) => declarationsIn(child, scope)),
  ];
}

function declarationOf(identifier, declarations) {
  const size = ({ scope }) => scope.end - scope.start;
  return declarations
    .filter(({ name, scope }) => name === identifier.name && scope.start <= identifier.start)
    .filter(({ scope }) => identifier.end <= scope.end)
    .toSorted((one, other) => size(one) - size(other))[0];
}

function exclusiveBranches({ type, operator, consequent, alternate, left, right }) {
  if (type === "ConditionalExpression") return [consequent, alternate];
  if (type === "LogicalExpression") return operator === "&&" ? [right] : [left, right];
  return null;
}

function unfrozen(node) {
  const value = unwrapExpr(node);
  const { object, property } = value.callee ?? {};
  const isFrozen = object?.name === "Object" && property.name === "freeze";
  return isFrozen && value.arguments.length > 0 ? unwrapExpr(value.arguments[0]) : value;
}

function sourceId(node) {
  return JSON.stringify(node, (key, value) => (POSITION_KEYS.has(key) ? undefined : value));
}

export function withPick(context, key, entry) {
  return { ...context, picks: new Map(context.picks).set(key, entry) };
}

function canPick({ picks }, key, entry) {
  return !picks.has(key) || picks.get(key) === entry;
}

export function withoutConstants(context) {
  return { ...context, declarations: [] };
}

function keysOf({ property, computed }, context) {
  if (!computed) return [{ id: property.name, name: property.name, context, isChosen: false }];
  const values = valuesOf(property, context, false);
  const id = sourceId(values.length === 1 ? values[0].value : unwrapExpr(property));
  return values.map(({ value, ...key }) =>
    LITERAL_KEY.test(value.type)
      ? { ...key, id, name: String(value.value) }
      : { ...key, id, isChosen: true },
  );
}

function entriesOf({ value, context }) {
  const { elements = [], properties = [] } = value;
  const computedName = (property) => {
    const [key, ...others] = keysOf({ property, computed: true }, context);
    return others.length > 0 ? key.id : (key.name ?? key.id);
  };
  const named = properties
    .filter(({ type }) => type === "ObjectProperty")
    .map((entry) => ({ name: propKeyName(entry) ?? computedName(entry.key), node: entry.value }));
  const indexed = elements.map((node, index) => ({ name: String(index), node }));
  return [...indexed, ...named];
}

function entryValues(table, key) {
  const context = { ...table.context, picks: key.context.picks };
  return entriesOf(table)
    .filter(({ name }) => name === (key.name ?? name) && canPick(context, key.id, name))
    .flatMap(({ name, node }) =>
      storedValues(node, withPick(context, key.id, name), table.isChosen || key.isChosen),
    );
}

function lookedUpValues(node, context, isChosen) {
  return valuesOf(node.object, context, isChosen).flatMap((table) =>
    keysOf(node, { ...context, picks: table.context.picks }).flatMap((key) =>
      entryValues(table, key),
    ),
  );
}

function storedValues(node, context, isChosen) {
  const holdsText = node && !HOLDS_NO_TEXT.test(unfrozen(node).type);
  return holdsText ? valuesOf(node, context, isChosen) : [];
}

function referencedValues(node, context, isChosen) {
  if (node.type.endsWith("MemberExpression")) return lookedUpValues(node, context, isChosen);
  const declaration = node.type === "Identifier" && declarationOf(node, context.declarations);
  const declarations = context.declarations.filter((other) => other !== declaration);
  return storedValues(declaration?.init, { ...context, declarations }, isChosen);
}

function branchValues(node, branches, context) {
  return branches.flatMap((branch, index) =>
    canPick(context, node, index) ? valuesOf(branch, withPick(context, node, index), true) : [],
  );
}

export function valuesOf(node, context, isChosen) {
  const value = unfrozen(node);
  const branches = exclusiveBranches(value);
  if (branches) return branchValues(value, branches, context);
  const referenced = referencedValues(value, context, isChosen);
  return referenced.length > 0 ? referenced : [{ value, context, isChosen }];
}
