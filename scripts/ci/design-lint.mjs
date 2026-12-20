#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "@babel/parser";

const ROOT = join(import.meta.dirname, "../..");
const BASELINE = join(import.meta.dirname, "design-lint-baseline.txt");
const SCOPES = ["src/ui", "src/app"];
const TOKEN_FILES = new Set(["src/app/globals.css", "src/app/elizabeth.css"]);
const RAW_CONTROLS = new Set(["button", "input", "select", "textarea"]);
const CSS_GLOBAL_KEYWORDS = new Set(["inherit", "initial", "unset", "revert", "revert-layer"]);
const FONT_SIZE_KEYWORDS = new Set([
  "xx-small",
  "x-small",
  "small",
  "medium",
  "large",
  "x-large",
  "xx-large",
  "xxx-large",
  "smaller",
  "larger",
  "math",
]);
const DURATION_STYLE_PROPS = new Set([
  "transitionDuration",
  "animationDuration",
  "transitionDelay",
  "animationDelay",
]);
const SHORTHAND_MOTION_PROPS = new Set(["transition", "animation"]);
const MOTION_JSX_PROPS = new Set([
  "durationMs",
  "delayMs",
  "transitionDuration",
  "animationDuration",
  "motionDuration",
  "flashDuration",
]);
const MOTION_OPTION_PROPS = new Set(["duration", "durationMs", "delay", "delayMs"]);
const MOTION_CALL_DURATION_ARG = new Map([["useFlashOnChange", 1]]);
const WRAPPER_TYPES = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
  "TSNonNullExpression",
  "ParenthesizedExpression",
]);
const DOM_MOTION_PROPS = new Set(["classList", "style", "animate", "getAnimations"]);
const DOM_MOTION_CALLS = new Set(["requestAnimationFrame"]);
const FONT_SMOOTHING_STYLE_PROPS = new Set([
  "WebkitFontSmoothing",
  "MozOsxFontSmoothing",
  "fontSmooth",
  "fontSmoothing",
  "-webkit-font-smoothing",
  "-moz-osx-font-smoothing",
  "font-smooth",
  "font-smoothing",
]);

const PALETTE =
  "red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone|black|white";
const UTIL =
  "bg|text|border(?:-[trblxyse])?|ring|ring-offset|fill|stroke|from|via|to|outline|divide|shadow|decoration|accent|caret|placeholder";
const COLOR_PATTERNS = [
  ["hex", /(?<![\w&-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g],
  ["color function", /\b(?:rgba?|hsla?|oklch|oklab|hwb)\(/g],
  [
    "Tailwind palette",
    new RegExp(`(?<![\\w-])(?:${UTIL})-(?:${PALETTE})(?:-\\d{2,3})?(?:\\/\\d+)?(?![\\w-])`, "g"),
  ],
];

const TYPE_TOKEN_RE = /^var\(\s*--type-[\w-]+\s*\)$/;
const MOTION_TOKEN_RE = /^var\(\s*--motion-[\w-]+\s*\)$/;
const FONT_SIZE_VALUE_RE =
  /^(?:(?:\d+(?:\.\d+)?|\.\d+)(?:px|rem|em|pt|pc|in|cm|mm|ex|ch|lh|rlh|vw|vh|vmin|vmax|vi|vb|svw|svh|lvw|lvh|dvw|dvh|cqw|cqh|cqi|cqb|cqmin|cqmax|%)|(?:clamp|calc|min|max)\()/i;
const TW_TEXT_SIZE_RE = /(?<![\w-])text-(?:\[([^\]]+)\]|\(length:([^)]+)\))/g;
const TW_DURATION_RE =
  /(?<![\w-])(?:duration|delay)-(?:\[([^\]]+)\]|\(([^)]+)\)|(\d+(?:\.\d+)?))(?![\w-])/g;
const CSS_APPLY_RE = /@apply\s+([^;{}]+)/g;
const CSS_FONT_SIZE_RE = /(?<![\w-])font-size\s*:\s*([^;{}\]"']+)/gi;
const CSS_DURATION_PROP_RE =
  /(?<![\w-])(?:transition|animation)-(?:duration|delay)\s*:\s*([^;{}\]"']+)/gi;
const CSS_MOTION_SHORTHAND_RE = /(?<![\w-])(?:transition|animation)\s*:\s*([^;{}\]"']+)/gi;
const CSS_TIME_RE = /(?<![a-zA-Z0-9_.-])[+-]?(?:\d+(?:\.\d+)?|\.\d+)m?s(?![a-zA-Z0-9_-])/i;
const CSS_FONT_SMOOTHING_RE =
  /(?<![\w-])(?:-(?:webkit|moz-osx)-)?font-smooth(?:ing)?\s*:\s*([^;{}\]"']+)/gi;
const TW_FONT_SMOOTHING_RE = /(?<![\w-])(?:subpixel-)?antialiased(?![\w-])/g;
const FONT_SMOOTHING_HINT_RE = /font-smooth|fontSmooth|antialiased/i;
const MOTION_NAME_RE =
  /(?:flash|pulse|fade|slide|shake|bounce|anim(?:at|e)|motion|transition|spring|shimmer|skeleton|livenumber)/i;

function walkFiles(dir, extRe = /\.(tsx?|css)$/, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, extRe, out);
    else if (extRe.test(e.name) && !e.name.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

function stripCssComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
}

function lineAt(text, index, startLine) {
  let line = startLine;
  for (let i = 0; i < index; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

function cleanCssValue(raw) {
  return raw.replace(/\s*!important\s*$/i, "").trim();
}

function collapseWs(raw) {
  return raw.replace(/\s+/g, " ").trim();
}

function isAllowedFontSizeValue(raw) {
  const val = cleanCssValue(raw);
  if (!val) return true;
  return TYPE_TOKEN_RE.test(val) || CSS_GLOBAL_KEYWORDS.has(val.toLowerCase());
}

function isAllowedDurationValue(raw) {
  const val = cleanCssValue(raw);
  if (!val) return true;
  return val
    .split(",")
    .map((part) => part.trim())
    .every((part) => MOTION_TOKEN_RE.test(part) || CSS_GLOBAL_KEYWORDS.has(part.toLowerCase()));
}

function colorHits(text, startLine, push) {
  for (const [kind, re] of COLOR_PATTERNS) {
    for (const m of text.matchAll(re)) {
      push("raw-color", lineAt(text, m.index, startLine), `${kind} \`${m[0]}\``);
    }
  }
}

function tailwindFontSizeHits(text, startLine, push) {
  for (const m of text.matchAll(TW_TEXT_SIZE_RE)) {
    const bracket = m[1];
    const paren = m[2];
    let candidate = null;
    if (paren !== undefined) {
      candidate = `var(${paren.trim()})`;
    } else if (bracket !== undefined) {
      const raw = bracket.trim();
      if (raw.startsWith("length:")) {
        candidate = raw.slice("length:".length).trim();
      } else if (FONT_SIZE_VALUE_RE.test(raw) || FONT_SIZE_KEYWORDS.has(raw.toLowerCase())) {
        candidate = raw;
      }
    }
    if (candidate !== null && !TYPE_TOKEN_RE.test(candidate)) {
      push("raw-font-size", lineAt(text, m.index, startLine), `arbitrary font size \`${m[0]}\``);
    }
  }
}

function tailwindDurationHits(text, startLine, push) {
  for (const m of text.matchAll(TW_DURATION_RE)) {
    const candidate =
      m[1] !== undefined ? m[1].trim() : m[2] !== undefined ? `var(${m[2].trim()})` : m[3];
    if (!MOTION_TOKEN_RE.test(candidate)) {
      push("raw-duration", lineAt(text, m.index, startLine), `Tailwind duration \`${m[0]}\``);
    }
  }
}

function tailwindFontSmoothingHits(text, startLine, push) {
  for (const m of text.matchAll(TW_FONT_SMOOTHING_RE)) {
    push("font-smoothing", lineAt(text, m.index, startLine), `Tailwind font smoothing \`${m[0]}\``);
  }
}

function cssPropertyHits(text, startLine, push) {
  for (const m of text.matchAll(CSS_FONT_SIZE_RE)) {
    if (!isAllowedFontSizeValue(m[1])) {
      push(
        "raw-font-size",
        lineAt(text, m.index, startLine),
        `CSS font-size \`${collapseWs(m[0])}\``,
      );
    }
  }
  for (const m of text.matchAll(CSS_DURATION_PROP_RE)) {
    if (!isAllowedDurationValue(m[1])) {
      push(
        "raw-duration",
        lineAt(text, m.index, startLine),
        `CSS duration \`${collapseWs(m[0])}\``,
      );
    }
  }
  for (const m of text.matchAll(CSS_MOTION_SHORTHAND_RE)) {
    if (CSS_TIME_RE.test(cleanCssValue(m[1]))) {
      push(
        "raw-duration",
        lineAt(text, m.index, startLine),
        `CSS shorthand duration \`${collapseWs(m[0])}\``,
      );
    }
  }
  for (const m of text.matchAll(CSS_FONT_SMOOTHING_RE)) {
    push(
      "font-smoothing",
      lineAt(text, m.index, startLine),
      `CSS font smoothing \`${collapseWs(m[0])}\``,
    );
  }
}

function cssApplyHits(text, startLine, push) {
  for (const m of text.matchAll(CSS_APPLY_RE)) {
    const bodyOffset = m.index + m[0].indexOf(m[1]);
    const applyLine = lineAt(text, bodyOffset, startLine);
    tailwindFontSizeHits(m[1], applyLine, push);
    tailwindDurationHits(m[1], applyLine, push);
    tailwindFontSmoothingHits(m[1], applyLine, push);
  }
}

function scanText(text, startLine, push) {
  colorHits(text, startLine, push);
  tailwindFontSizeHits(text, startLine, push);
  tailwindDurationHits(text, startLine, push);
  tailwindFontSmoothingHits(text, startLine, push);
  cssPropertyHits(text, startLine, push);
}

function unwrapExpr(node) {
  let cur = node;
  while (cur && WRAPPER_TYPES.has(cur.type)) cur = cur.expression;
  return cur;
}

function propKeyName(node) {
  if (node.computed) return null;
  if (node.key.type === "Identifier") return node.key.name;
  if (node.key.type === "StringLiteral") return node.key.value;
  return null;
}

function calleeName(callee) {
  if (callee.type === "Identifier") return callee.name;
  if (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.property.type === "Identifier"
  ) {
    return callee.property.name;
  }
  return null;
}

function hasMotionEffect(root) {
  let found = false;
  (function walk(node) {
    if (found || !node || typeof node.type !== "string") return;
    if (
      node.type === "MemberExpression" &&
      !node.computed &&
      node.property.type === "Identifier" &&
      DOM_MOTION_PROPS.has(node.property.name)
    ) {
      found = true;
      return;
    }
    if (node.type === "CallExpression") {
      const name = calleeName(node.callee);
      if (name && (DOM_MOTION_CALLS.has(name) || MOTION_NAME_RE.test(name))) {
        found = true;
        return;
      }
    }
    for (const key of Object.keys(node)) {
      if (key === "loc" || key === "leadingComments" || key === "trailingComments") continue;
      const v = node[key];
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") walk(v);
    }
  })(root);
  return found;
}

function isMotionCallback(rawCb) {
  const cb = unwrapExpr(rawCb);
  if (!cb) return false;
  if (cb.type === "Identifier") {
    return MOTION_NAME_RE.test(cb.name);
  }
  if (cb.type === "ArrowFunctionExpression" || cb.type === "FunctionExpression") {
    return hasMotionEffect(cb.body);
  }
  return false;
}

const FONT_SIZE_POLICY = {
  rule: "raw-font-size",
  rejectNumber: () => true,
  rejectString: (value) => !isAllowedFontSizeValue(value),
  formatNumber: (n) => `${n}`,
};

const DURATION_TOKEN_POLICY = {
  rule: "raw-duration",
  rejectNumber: () => true,
  rejectString: (value) => !isAllowedDurationValue(value),
  formatNumber: (n) => `${n}`,
};

const DURATION_SHORTHAND_POLICY = {
  rule: "raw-duration",
  rejectNumber: () => false,
  rejectString: (value) => CSS_TIME_RE.test(value),
  formatNumber: (n) => `${n}ms`,
};

const DURATION_LITERAL_POLICY = {
  rule: "raw-duration",
  rejectNumber: (n) => n > 0,
  rejectString: (value) => CSS_TIME_RE.test(value),
  formatNumber: (n) => `${n}ms`,
};

function reportRawLiteral(rawVal, line, label, policy, push) {
  const val = unwrapExpr(rawVal);
  if (!val) return;
  const exprLine = val.loc?.start.line ?? line;
  if (val.type === "ConditionalExpression") {
    reportRawLiteral(val.consequent, exprLine, label, policy, push);
    reportRawLiteral(val.alternate, exprLine, label, policy, push);
    return;
  }
  if (val.type === "NumericLiteral" && policy.rejectNumber(val.value)) {
    push(policy.rule, exprLine, `${label} \`${policy.formatNumber(val.value)}\``);
    return;
  }
  if (val.type === "StringLiteral" && policy.rejectString(val.value)) {
    push(policy.rule, exprLine, `${label} \`${val.value}\``);
    return;
  }
  if (val.type === "TemplateLiteral") {
    const text = val.quasis.map((q) => q.value.cooked ?? q.value.raw).join("1");
    if (policy.rejectString(text)) {
      push(
        policy.rule,
        exprLine,
        val.expressions.length === 0 ? `${label} \`${text}\`` : `${label} template literal`,
      );
    }
  }
}

function checkMotionOptionsObject(obj, label, push) {
  for (const prop of obj.properties) {
    if (prop.type !== "ObjectProperty") continue;
    const name = propKeyName(prop);
    if (!name || !MOTION_OPTION_PROPS.has(name)) continue;
    reportRawLiteral(
      prop.value,
      prop.loc.start.line,
      `${label} ${name}`,
      DURATION_LITERAL_POLICY,
      push,
    );
  }
}

function checkCallExpression(node, push) {
  const name = calleeName(node.callee);
  if (!name) return;
  const line = node.loc.start.line;
  if ((name === "setTimeout" || name === "setInterval") && node.arguments.length >= 2) {
    if (isMotionCallback(node.arguments[0])) {
      reportRawLiteral(node.arguments[1], line, "timer duration", DURATION_LITERAL_POLICY, push);
    }
    return;
  }
  if (name === "animate" && node.callee.type === "MemberExpression" && node.arguments.length >= 2) {
    const opts = unwrapExpr(node.arguments[1]);
    if (opts?.type === "ObjectExpression") checkMotionOptionsObject(opts, "animate", push);
    else {
      reportRawLiteral(node.arguments[1], line, "animate duration", DURATION_LITERAL_POLICY, push);
    }
    return;
  }
  const durationArgIndex = MOTION_CALL_DURATION_ARG.get(name);
  if (durationArgIndex !== undefined && node.arguments.length > durationArgIndex) {
    reportRawLiteral(
      node.arguments[durationArgIndex],
      line,
      "motion duration argument",
      DURATION_LITERAL_POLICY,
      push,
    );
  }
  if (MOTION_NAME_RE.test(name)) {
    for (const arg of node.arguments) {
      const val = unwrapExpr(arg);
      if (val?.type === "ObjectExpression") checkMotionOptionsObject(val, name, push);
    }
  }
}

function checkMotionJsxProps(node, push) {
  const tagName = node.name.type === "JSXIdentifier" ? node.name.name : "";
  const isMotionTag = MOTION_NAME_RE.test(tagName);
  for (const attr of node.attributes) {
    if (attr.type !== "JSXAttribute" || attr.name.type !== "JSXIdentifier") continue;
    const attrName = attr.name.name;
    const isMotionProp =
      MOTION_JSX_PROPS.has(attrName) ||
      (isMotionTag && (attrName === "duration" || attrName === "delay"));
    if (!isMotionProp || !attr.value) continue;
    const expr = attr.value.type === "JSXExpressionContainer" ? attr.value.expression : attr.value;
    reportRawLiteral(
      expr,
      attr.loc.start.line,
      `motion prop ${attrName}`,
      DURATION_LITERAL_POLICY,
      push,
    );
  }
}

function parserPlugins(rel) {
  if (rel.endsWith(".tsx")) return ["typescript", "jsx"];
  if (rel.endsWith(".ts")) return ["typescript"];
  return ["jsx"];
}

export function lintFile(rel, src) {
  const hits = [];
  const push = (rule, line, msg) => hits.push({ rule, line, msg });
  if (rel.endsWith(".css")) {
    const clean = stripCssComments(src);
    colorHits(clean, 1, push);
    cssPropertyHits(clean, 1, push);
    cssApplyHits(clean, 1, push);
    hits.sort((a, b) => a.line - b.line);
    return hits;
  }
  const ast = parse(src, {
    sourceType: "module",
    plugins: parserPlugins(rel),
    errorRecovery: true,
  });
  const inUi = rel.startsWith("src/ui/");
  (function visit(node, inMotionFn) {
    if (!node || typeof node.type !== "string") return;
    let nextMotionFn = inMotionFn;
    if (
      node.type === "FunctionDeclaration" ||
      node.type === "FunctionExpression" ||
      node.type === "ArrowFunctionExpression"
    ) {
      const fnName = node.id?.type === "Identifier" ? node.id.name : "";
      nextMotionFn = MOTION_NAME_RE.test(fnName) || hasMotionEffect(node.body);
    }
    if (node.type === "JSXOpeningElement") {
      if (!inUi && node.name.type === "JSXIdentifier" && RAW_CONTROLS.has(node.name.name)) {
        push(
          "raw-control",
          node.loc.start.line,
          `raw <${node.name.name}>: use the src/ui component`,
        );
      }
      checkMotionJsxProps(node, push);
    }
    if (node.type === "ObjectProperty") {
      const name = propKeyName(node);
      if (name === "fontSize") {
        reportRawLiteral(node.value, node.loc.start.line, `inline ${name}`, FONT_SIZE_POLICY, push);
      } else if (DURATION_STYLE_PROPS.has(name)) {
        reportRawLiteral(
          node.value,
          node.loc.start.line,
          `inline ${name}`,
          DURATION_TOKEN_POLICY,
          push,
        );
      } else if (SHORTHAND_MOTION_PROPS.has(name)) {
        reportRawLiteral(
          node.value,
          node.loc.start.line,
          `inline ${name}`,
          DURATION_SHORTHAND_POLICY,
          push,
        );
      } else if (FONT_SMOOTHING_STYLE_PROPS.has(name)) {
        push("font-smoothing", node.loc.start.line, `inline ${name}`);
        return;
      }
    }
    if (node.type === "CallExpression") checkCallExpression(node, push);
    if (
      nextMotionFn &&
      node.type === "AssignmentPattern" &&
      node.left.type === "Identifier" &&
      (node.left.name === "durationMs" || node.left.name === "delayMs")
    ) {
      reportRawLiteral(
        node.right,
        node.loc.start.line,
        "motion duration default",
        DURATION_LITERAL_POLICY,
        push,
      );
    }
    if (node.type === "StringLiteral") scanText(node.value, node.loc.start.line, push);
    if (node.type === "TemplateElement") scanText(node.value.raw, node.loc.start.line, push);
    if (node.type === "JSXText") scanText(node.value, node.loc.start.line, push);
    for (const key of Object.keys(node)) {
      if (key === "loc" || key === "leadingComments" || key === "trailingComments") continue;
      const v = node[key];
      if (Array.isArray(v)) v.forEach((child) => visit(child, nextMotionFn));
      else if (v && typeof v === "object") visit(v, nextMotionFn);
    }
  })(ast.program, false);
  hits.sort((a, b) => a.line - b.line);
  return hits;
}

function isScopedDesignFile(rel) {
  return (
    SCOPES.some((scope) => rel.startsWith(`${scope}/`)) &&
    /\.(tsx?|css)$/.test(rel) &&
    !TOKEN_FILES.has(rel)
  );
}

function scanWorkspace(root = ROOT) {
  const results = new Map();
  const record = (rel, hit) => {
    const key = `${hit.rule} :: ${rel}`;
    if (!results.has(key)) results.set(key, []);
    results.get(key).push(hit);
  };
  for (const abs of walkFiles(join(root, "src"), /\.(?:css|[jt]sx?)$/)) {
    const rel = relative(root, abs).split("\\").join("/");
    const scoped = isScopedDesignFile(rel);
    const src = readFileSync(abs, "utf8");
    if (!scoped && !FONT_SMOOTHING_HINT_RE.test(src)) continue;
    for (const hit of lintFile(rel, src)) {
      if (scoped || hit.rule === "font-smoothing") record(rel, hit);
    }
  }
  return results;
}

function parseBaseline(text) {
  const baseline = new Map();
  for (const line of text.split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const i = line.lastIndexOf(" :: ");
    baseline.set(line.slice(0, i), Number(line.slice(i + 4)));
  }
  return baseline;
}

export function runDesignLint({
  root = ROOT,
  baselinePath = BASELINE,
  updateBaseline = false,
} = {}) {
  const results = scanWorkspace(root);
  const counts = [...results].map(([k, v]) => [k, v.length]).sort(([a], [b]) => a.localeCompare(b));
  const totals = {};
  for (const [k, n] of counts) {
    const rule = k.split(" :: ")[0];
    totals[rule] = (totals[rule] ?? 0) + n;
  }

  if (updateBaseline) {
    const header =
      "# Design-lint baseline: pre-existing violations, `rule :: file :: count`.\n" +
      "# Regenerate with `node scripts/ci/design-lint.mjs --update-baseline`; only ever shrink it.\n";
    writeFileSync(baselinePath, header + counts.map(([k, n]) => `${k} :: ${n}`).join("\n") + "\n");
    return { exitCode: 0, totals, violations: [], shrunk: [], baselineSize: counts.length };
  }

  const baseline = existsSync(baselinePath)
    ? parseBaseline(readFileSync(baselinePath, "utf8"))
    : new Map();
  const violations = [];
  for (const [key, hits] of results) {
    const allowed = baseline.get(key) ?? 0;
    if (hits.length <= allowed) continue;
    const [rule, file] = key.split(" :: ");
    violations.push({ rule, file, allowed, hits });
  }
  const shrunk = [...baseline].filter(([k, n]) => (results.get(k)?.length ?? 0) < n);
  return {
    exitCode: violations.length > 0 ? 1 : 0,
    totals,
    violations,
    shrunk,
    baselineSize: baseline.size,
  };
}

function main() {
  const updateBaseline = process.argv.includes("--update-baseline");
  const report = runDesignLint({ updateBaseline });
  if (updateBaseline) {
    console.log(`Baseline written: ${JSON.stringify(report.totals)}`);
    return 0;
  }
  for (const v of report.violations) {
    console.error(
      `\n${v.file}: ${v.hits.length} ${v.rule} violation(s), baseline allows ${v.allowed}`,
    );
    for (const h of v.hits) console.error(`  ${v.file}:${h.line}  ${h.msg}`);
  }
  if (report.shrunk.length) {
    console.log(
      `${report.shrunk.length} baseline entr${report.shrunk.length === 1 ? "y is" : "ies are"} above the current count; run with --update-baseline to lock in the fix.`,
    );
  }
  console.log(
    `design-lint: ${JSON.stringify(report.totals)} (baseline ${report.baselineSize} file/rule entries)`,
  );
  if (report.exitCode) {
    console.error(
      `\ndesign-lint failed: new violations in ${report.violations.length} file/rule pair(s). Use src/ui components and tokens (docs/DESIGN.md).`,
    );
  }
  return report.exitCode;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(main());
}
