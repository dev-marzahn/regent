import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { lintFile, runDesignLint } from "../../scripts/ci/design-lint.mjs";

const tempDirs = [];

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), "design-lint-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop(), { recursive: true, force: true });
});

describe("design-lint raw-font-size", () => {
  it("refuses arbitrary Tailwind font sizes, CSS font-size, and inline fontSize literals", () => {
    const tsx = [
      "export function Card({ compact }: { compact: boolean }) {",
      '  return <div className="text-[13px] md:text-[0.8rem] text-[length:14px]">',
      "    <span style={{ fontSize: 13 }}>a</span>",
      '    <span style={{ fontSize: "14px" }}>b</span>',
      "    <span style={{ fontSize: compact ? 11 : 12 }}>c</span>",
      "  </div>;",
      "}",
    ].join("\n");

    const tsxHits = lintFile("src/ui/Card.tsx", tsx).filter((h) => h.rule === "raw-font-size");
    expect(tsxHits.map((h) => h.line)).toEqual([2, 2, 2, 3, 4, 5, 5]);

    const css = [
      ".a { font-size: 13px; }",
      ".b { font-size: 0.875rem; }",
      ".c { font-size: var(--type-x, 13px); }",
      ".d { font-size: calc(var(--type-x) + 2px); }",
      ".e { font-size: clamp(12px, 2vw, 18px); }",
    ].join("\n");
    const cssHits = lintFile("src/app/sample.css", css).filter((h) => h.rule === "raw-font-size");
    expect(cssHits.map((h) => h.line)).toEqual([1, 2, 3, 4, 5]);
  });

  it("catches multiline CSS declarations, @apply utilities, font-size keywords, and wrapped inline values", () => {
    const css = [
      ".a{font-size:",
      " 13px;transition:",
      " opacity 200ms;animation-duration:",
      " 1s;}",
      ".b{@apply text-[13px] duration-150;}",
    ].join("\n");
    const cssHits = lintFile("src/app/sample.css", css);
    expect(cssHits.filter((h) => h.rule === "raw-font-size").map((h) => h.line)).toEqual([1, 5]);
    expect(cssHits.filter((h) => h.rule === "raw-duration").map((h) => h.line)).toEqual([2, 3, 5]);

    const tsx = [
      "export function Card({ compact, slot }: { compact: boolean; slot: string }) {",
      '  return <div className="text-[large]">',
      "    <span style={{ fontSize: 13 as const }}>a</span>",
      "    <span style={{ fontSize: `var(--type-${slot}), 14px` }}>b</span>",
      "    <span style={{",
      "      fontSize: compact",
      "        ? 11",
      "        : 12,",
      "    }}>c</span>",
      "  </div>;",
      "}",
    ].join("\n");
    const tsxHits = lintFile("src/ui/Card.tsx", tsx).filter((h) => h.rule === "raw-font-size");
    expect(tsxHits.map((h) => h.line)).toEqual([2, 3, 4, 7, 8]);
  });

  it("allows type tokens, slot utilities, CSS keywords, and color-only text-[...]", () => {
    const tsx = [
      "export function Card({ size }: { size: number }) {",
      '  return <div className="text-body-medium text-text-muted text-[var(--type-body-dense-size)] text-[length:var(--type-title-touch-size)]">',
      '    <span style={{ fontSize: "var(--type-body-dense-size)" }}>a</span>',
      '    <span style={{ fontSize: "inherit" }}>b</span>',
      "    <span style={{ fontSize: size }}>c</span>",
      '    <span className="text-[#ff0000]">d</span>',
      "  </div>;",
      "}",
    ].join("\n");

    const tsxHits = lintFile("src/ui/Card.tsx", tsx);
    expect(tsxHits.filter((h) => h.rule === "raw-font-size")).toEqual([]);
    expect(tsxHits.filter((h) => h.rule === "raw-color")).toHaveLength(1);

    const css = [
      ".a { font-size: var(--type-body-dense-size); }",
      ".b { font-size: var( --type-body-dense-size ); }",
      ".c { font-size: inherit; }",
      "/* font-size: 99px; */",
    ].join("\n");
    expect(lintFile("src/app/sample.css", css)).toEqual([]);
  });
});

describe("design-lint raw-duration", () => {
  it("refuses Tailwind durations, CSS motion durations/shorthands, inline durations, and motion timers", () => {
    const tsx = [
      "export function useFlashMotion({ durationMs = 500 }: { durationMs?: number }) {",
      "  setTimeout(() => setFlash(false), 1200);",
      "  const el = document.body; el.animate([], { duration: 300, delay: 50 });",
      '  return <div className="duration-150 delay-200 duration-[200ms] delay-[0.3s] duration-(--other)"',
      '    style={{ transition: "opacity 200ms", animationDuration: "1s" }} />;',
      "}",
    ].join("\n");

    const tsxHits = lintFile("src/ui/Motion.tsx", tsx).filter((h) => h.rule === "raw-duration");
    expect(tsxHits.map((h) => h.line)).toEqual([1, 2, 3, 3, 4, 4, 4, 4, 4, 5, 5]);

    const css = [
      ".a { transition: opacity 200ms; }",
      ".b { animation-duration: 1s; }",
      ".c { transition-delay: 250ms; }",
      ".d { animation: spin 1s linear infinite; }",
      ".e { transition: opacity var(--motion-fast) -200ms; }",
    ].join("\n");
    const cssHits = lintFile("src/app/motion.css", css).filter((h) => h.rule === "raw-duration");
    expect(cssHits.map((h) => h.line)).toEqual([1, 2, 3, 4, 5]);
  });

  it("refuses explicit motion duration arguments, motion intervals, wrapped inline transitions, and mixed templates", () => {
    const tsx = [
      "export function Motion({ v, s, el }: { v: number; s: string; el: HTMLElement }) {",
      "  useFlashOnChange(v, 200);",
      "  animateCount(5, { duration: 300 });",
      '  setInterval(() => el.classList.toggle("pulse"), 200);',
      '  setTimeout(() => { el.style.opacity = "0"; }, 180);',
      "  setTimeout(",
      "    () => setFlash(false),",
      "    250,",
      "  );",
      "  return <div",
      '    style={{ transition: "opacity 200ms" as const, animationDuration: `var(--motion-${s}), 1s` }}',
      "  >",
      "    <LiveNumber value={v} durationMs={200} />",
      "  </div>;",
      "}",
    ].join("\n");
    const hits = lintFile("src/ui/Motion.tsx", tsx).filter((h) => h.rule === "raw-duration");
    expect(hits.map((h) => h.line)).toEqual([2, 3, 4, 5, 8, 11, 11, 13]);
  });

  it("ignores non-motion timers, non-duration motion-named arguments, and non-motion durationMs defaults", () => {
    const ts = [
      "export function recordMetric(durationMs = 500) {",
      "  setTimeout(() => writeCache(durationMs), 500);",
      "  setTimeout(() => setDone(false), 1200);",
      "  setTimeout(() => setNote(null), 4000);",
      "  setTimeout(() => setOpen(false), 300);",
      "  setTimeout(() => { void load(); }, 1000);",
      "  setInterval(() => void reload(), 30_000);",
      "  return durationMs;",
      "}",
      "export function jumpToSlide() {",
      "  setSlide(3);",
      "  slideTo(2);",
      "  animateCount(5);",
      "}",
    ].join("\n");
    expect(lintFile("src/app/useQuota.ts", ts)).toEqual([]);
  });

  it("allows motion tokens, generated ease utilities, zero-delay defers, and variable timers", () => {
    const tsx = [
      "export function Motion({ delay }: { delay: number }) {",
      "  setTimeout(() => {}, 0);",
      "  setTimeout(() => {}, delay);",
      '  return <div className="ease-spatial-default ease-effects-fast duration-[var(--motion-spatial-default-duration)] duration-(--motion-effects-fast-duration) delay-[var(--motion-skeleton-delay)]"',
      '    style={{ transitionDuration: "var(--motion-effects-fast-duration)", transition: "opacity var(--motion-effects-fast-duration) var(--motion-effects-fast-easing)" }} />;',
      "}",
    ].join("\n");

    expect(lintFile("src/ui/Motion.tsx", tsx)).toEqual([]);

    const css = [
      ".a { transition: opacity var(--motion-effects-fast-duration) var(--motion-effects-fast-easing); }",
      ".b { animation-duration: var(--motion-spatial-default-duration); }",
      ".c { transition-delay: var(--motion-skeleton-delay); }",
      ".d { animation: none; }",
    ].join("\n");
    expect(lintFile("src/app/motion.css", css)).toEqual([]);
  });
});

describe("design-lint component-copy", () => {
  const copiesIn = (rel, src) =>
    lintFile(rel, src)
      .filter((h) => h.rule === "component-copy")
      .map((h) => h.msg.replace("hand-made copy of a shared component: use ", ""));
  const copiesInPage = (jsx, constants = "") =>
    copiesIn(
      "src/app/Page.tsx",
      `${constants} export const Page = ({ active, open }) => <>${jsx}</>;`,
    );

  it.each([
    ["Dialog", '<div role="dialog" />'],
    ["Dialog", '<div className="absolute inset-0 bg-scrim" />'],
    ["Dialog", '<div className="fixed inset-0 z-50 flex bg-black/50" />'],
    ["Dialog", '<div className="fixed inset-x-0 bottom-0 rounded-t-xl bg-surface" />'],
    ["Popover", '<ul role="menu" />'],
    ["Popover", '<div className="z-[90] rounded-xl border bg-surface shadow-elev" />'],
    ["Popover", '<div className={cn("absolute top-full border", open && "bg-(--surface)")} />'],
    ["Popover", '<Panel className="absolute right-0 z-20" />'],
    ["Select", '<div role="listbox" />'],
    ["Tooltip", '<span role="tooltip" />'],
    ["toast", '<div className="fixed bottom-4 bg-inverse text-inverse-fg" />'],
    ["toast", '<div className="rounded-lg bg-danger-soft shadow-lg" />'],
    ["ListRow", '<button className={cn("flex", active && "bg-accent-soft")} />'],
    ["ListRow", '<div onClick={pick} className={active ? "bg-accent-soft" : "bg-surface"} />'],
    ["ListRow", '<Link href="/" className="aria-[current=page]:bg-accent-soft" />'],
    ["ListRow", '<button className={{ on: "bg-accent-soft", off: "" }[state]} />'],
    ["Popover", '<div className={cn("bg-surface", open ? "shadow-elev" : "shadow-none")} />'],
  ])("names %s for %s", (component, jsx) => {
    expect(copiesInPage(jsx)).toEqual([expect.stringContaining(component)]);
  });

  it("reads the older .js pages too", () => {
    expect(copiesIn("src/app/Page.js", 'const P = () => <p role="menu" />;')).toEqual([
      expect.stringContaining("Popover"),
    ]);
  });

  it.each([
    ["Dialog", ".x { background: var(--scrim); }"],
    ["Dialog", ".x { position: fixed; inset: 0; }"],
    ["Popover", ".x { background: var(--surface); box-shadow: var(--shadow-elev); }"],
    ["Popover", ".x { background: var(--surface); @media (width > 1px) { position: fixed; } }"],
    ["Popover", ".x { @apply absolute z-10 rounded-lg bg-surface; }"],
    ["toast", ".x { position: fixed; background-color: var(--color-inverse); }"],
    ["ListRow", ".x { &[aria-current] { background: var(--accent-soft); } }"],
    ["ListRow", ".x.selected { @apply bg-accent-soft; }"],
    ["ListRow", '.x:hover, .x[aria-selected="true"] { background: var(--accent-soft); }'],
    ["ListRow", '.x[aria-selected="true"]:not(:disabled) { background: var(--accent-soft); }'],
    ["ListRow", '.x[data-state="active"] { background: var(--accent-soft); }'],
    ["Popover", ".x, .x:focus { background: var(--surface); box-shadow: var(--shadow-elev); }"],
    ["Popover", ".x { background: var(--bg); box-shadow: var(--cover), var(--shadow-elev); }"],
    ["Popover", ".x { @apply absolute border bg-surface; top: 100%; }"],
    ["Popover", ".x { @apply absolute border bg-surface; bottom: 100%; }"],
  ])("names %s for the CSS %s", (component, css) => {
    expect(copiesIn("src/app/page.css", css)).toEqual([expect.stringContaining(component)]);
  });

  it("allows shared components, passing uses of a token and the components themselves", () => {
    const page = [
      '<Popover open={open} className="w-80"><MenuItem checked={active}>a</MenuItem></Popover>',
      '<Dialog open={open} className="md:max-w-xl" />',
      '<ListRow active={active} className="mt-2" />',
      '<Panel className={cn("p-4", active && "shadow-elev")} />',
      '<p className="rounded-lg bg-accent-soft text-accent-text">note</p>',
      '<p className="data-[tone=info]:bg-accent-soft">note</p>',
      '<div className={active ? "rounded-full bg-accent-soft text-accent" : "bg-surface-2"} />',
      '<span className="absolute -right-1 rounded-full bg-inverse text-inverse-fg">2</span>',
      '<div className="absolute inset-0 z-10 rounded-xl bg-surface/80">Loading</div>',
      '<header className="sticky top-0 z-10 border-b bg-surface" />',
      '<a className="rounded-lg bg-surface hover:bg-accent-soft hover:shadow-elev" />',
    ].join("");
    expect(copiesInPage(page)).toEqual([]);
    expect(copiesIn("src/ui/Menu.tsx", 'const M = () => <div role="menu" />;')).toEqual([]);
    expect(copiesIn("src/ui/menu.css", ".x { background: var(--scrim); }")).toEqual([]);
  });

  it.each([
    ".x { background: var(--accent-soft); } .x:hover { box-shadow: var(--shadow-elev); }",
    '.x[data-tone="info"] { background: var(--accent-soft); }',
    '.x[aria-selected="false"], .x[data-state="closed"] { background: var(--accent-soft); }',
    '.x:not([aria-selected="true"]) { background: var(--accent-soft); }',
    ".x { position: fixed; inset: 0 0 auto 0; }",
    ".x { position: fixed; inset: 0; pointer-events: none; }",
    ".x { @apply absolute border bg-surface; z-index: auto; }",
  ])("allows the CSS %s", (css) => {
    expect(copiesIn("src/app/page.css", css)).toEqual([]);
  });

  it.each([
    '<div className={open ? "bg-surface" : "shadow-elev"} />',
    '<div className={(open && "bg-surface") || "shadow-elev"} />',
    '<div className={{ flat: "bg-surface", raised: "shadow-elev" }[tone]} />',
  ])("keeps apart class names that never meet on one element: %s", (jsx) => {
    expect(copiesInPage(jsx)).toEqual([]);
  });

  it.each([
    ["Popover", 'const MENU = "border bg-surface shadow-elev";', "<div className={MENU} />"],
    [
      "ListRow",
      'const TONES = { on: "bg-accent-soft" };',
      "<button className={TONES[tone]} onClick={pick} />",
    ],
    ["ListRow", 'const ON = "bg-accent-soft";', '<button className={cn("p-2", active && ON)} />'],
    [
      "Popover",
      'const S = { menu: "bg-surface shadow-elev" } as const;',
      "<p className={S.menu} />",
    ],
    ["Popover", 'const S = { a: { b: "bg-surface fixed" } };', '<p className={S[size]?.["b"]} />'],
    [
      "Popover",
      'const BOX = `${BASE} shadow-elev`; const BASE = "bg-surface";',
      "<p className={BOX} />",
    ],
    ["ListRow", 'const T = ["p-2", "bg-accent-soft"];', "<button className={T[step]} />"],
    ["Popover", 'const BOX = ["bg-surface", "fixed"];', '<p className={BOX.join(" ")} />'],
    [
      "Popover",
      'const MENU = "bg-surface shadow-elev"; const Other = ({ MENU }) => MENU;',
      "<p className={MENU} />",
    ],
  ])("names %s for class names kept in %s", (component, constants, jsx) => {
    expect(copiesInPage(jsx, constants)).toEqual([expect.stringContaining(component)]);
  });

  it("reads a constant declared inside the component", () => {
    const page = `const Page = ({ active }) => {
      const tone = active ? "bg-accent-soft" : "";
      return <button className={cn("p-2", tone)} />;
    };`;
    expect(copiesIn("src/app/Page.js", page)).toEqual([expect.stringContaining("ListRow")]);
  });

  it.each([
    ['const T = { flat: "bg-surface", raised: "shadow-elev" };', "<p className={T[tone]} />"],
    ['const T = { flat: "bg-surface", raised: "shadow-elev" };', "<p className={T.flat} />"],
    ['const T = ["bg-surface", "shadow-elev"];', "<p className={T[step]} />"],
    ['const T = { "bg-scrim": "p-2" };', "<p className={T[tone]} />"],
    ['const T = { on: "bg-accent-soft" };', "<button className={T.on} />"],
    ['const menu = "bg-scrim";', "<p className={styles.menu} />"],
    ['const menu = "bg-scrim";', "<p className={cn({ menu: open })} />"],
    ['import { MENU } from "./menu";', "<p className={MENU} />"],
    ['const menu = () => "bg-scrim";', "<p className={menu()} />"],
    ['const menu = () => "bg-scrim";', "<p className={menu} />"],
    ['const S = { menu: () => "bg-scrim" };', "<p className={S.menu()} />"],
    ['const S = new Map([["a", "bg-surface"], ["b", "fixed"]]);', "<p className={S.get(tone)} />"],
    ['const open = "bg-scrim";', "<p className={open} />"],
    ['const isFixed = side === "fixed";', '<p className={cn({ "bg-surface": isFixed })} />'],
    ["const A = `${B} fixed`; const B = `${A} p-2`;", "<p className={A} />"],
    ['const K = "a"; const T = { a: "p-1", b: "bg-scrim" };', "<p className={T[K]} />"],
    ['const K = "a"; const T = { a: "bg-accent-soft" };', "<button className={T[K]} />"],
    ['const T = { 1: "p-1", 2: "bg-scrim" };', "<p className={T[1]} />"],
  ])("allows, with %s, %s", (constants, jsx) => {
    expect(copiesInPage(jsx, constants)).toEqual([]);
  });

  it.each([
    ['const K = "a"; const T = { a: "bg-scrim" };', "<p className={T[K]} />"],
    ['const K = "a"; const T = { [K]: "bg-scrim" };', "<p className={T[K]} />"],
    ['const T = { 1: "bg-scrim" };', "<p className={T[1]} />"],
    ['const T = ["p-1", "bg-scrim"];', '<p className={T["1"]} />'],
    ['const T = Object.freeze({ a: "bg-scrim" } as const);', "<p className={T[tone]} />"],
  ])("finds the dialog in %s read as %s", (constants, jsx) => {
    expect(copiesInPage(jsx, constants)).toEqual([expect.stringContaining("Dialog")]);
  });

  const ROWS = `const T = {
    flat: { box: "bg-surface", text: "p-1" },
    raised: { box: "p-2", text: "shadow-elev" },
  };`;
  const COPY_ROW =
    'const T = { flat: { box: "p-1" }, menu: { box: "bg-surface", text: "fixed" } };';
  const HALF_ROWS = 'const T = { a: { box: "bg-surface fixed" }, b: { text: "p-1" } };';
  const PARALLEL = `const BOX = { flat: "bg-surface", raised: "p-2" };
    const TEXT = { flat: "p-1", raised: "shadow-elev" };`;

  it.each([
    [ROWS, "cn(T[tone].box, T[tone].text)"],
    [ROWS, "`${T[tone].box} ${T[tone].text}`"],
    [`${ROWS} const t = T[tone];`, "cn(t.box, t.text)"],
    [`${ROWS} const t = T[tone];`, "cn(t.box, T[tone].text)"],
    [`${ROWS} const K = active ? "flat" : "raised";`, "cn(T[K].box, T[K].text)"],
    [PARALLEL, "cn(BOX[tone], TEXT[tone])"],
    [
      `const NAMES = { x: "a", y: "b" }; const BOX = { a: "bg-surface", b: "p-1" };
        const TEXT = { x: "p-1", y: "fixed" };`,
      "cn(BOX[NAMES[size]], TEXT[size])",
    ],
    [
      'const FILL = { a: "fixed inset-0" }; const OFF = { a: "pointer-events-none", b: "p-1" };',
      "cn(FILL[tone], OFF[tone])",
    ],
  ])("judges one entry at a time, with %s, in %s", (constants, className) => {
    expect(copiesInPage(`<p className={${className}} />`, constants)).toEqual([]);
  });

  it.each([
    [COPY_ROW, "cn(T[tone].box, T[tone].text)"],
    [`${COPY_ROW} const t = T[tone];`, "cn(t.box, t.text)"],
    [HALF_ROWS, "cn(T[tone].box, T[tone].text)"],
    [ROWS, "cn(T[tone].box, T[other].text)"],
    [ROWS, "cn(T.flat.box, T.raised.text)"],
    [PARALLEL, "cn(BOX[tone], TEXT[other])"],
  ])("finds the copy that entries can make, with %s, in %s", (constants, className) => {
    expect(copiesInPage(`<p className={${className}} />`, constants)).toEqual([
      expect.stringContaining("Popover"),
    ]);
  });

  it.each([
    'const isFixed = ["fixed", "sticky"].includes(side);',
    'const isFixed = modes.has("fixed");',
    'const isFixed = "fixed";',
  ])("reads no class names from the condition %s", (constant) => {
    expect(copiesInPage('<p className={cn({ "bg-surface": isFixed })} />', constant)).toEqual([]);
    expect(copiesInPage('<p className={cn("bg-surface", { flex: isFixed })} />', constant)).toEqual(
      [],
    );
  });

  it.each(["function MENU() {}", "class MENU {}"])(
    "reads a name as its nearest declaration, %s",
    (declaration) => {
      const page = `const MENU = "bg-scrim";
        const Page = () => { ${declaration} return <p className={MENU} />; };
        const Other = () => <p className={MENU} />;`;
      expect(copiesIn("src/app/Page.js", page)).toHaveLength(1);
    },
  );

  it("finds a copy among dozens of independent lookups without trying every mix", () => {
    const tables = Array.from(
      { length: 40 },
      (_, i) => `const T${i} = { a: "border z-${i}", b: "bg-surface-${i}" };`,
    ).join("\n");
    const lookups = Array.from({ length: 40 }, (_, i) => `T${i}[k${i}]`).join(", ");
    expect(copiesInPage(`<p className={cn(${lookups})} />`, tables)).toEqual([]);
    expect(copiesInPage(`<p className={cn(${lookups}, "fixed")} />`, tables)).toHaveLength(1);
  });

  it.each([
    ["one table after the other", (pairs) => pairs.flat()],
    ["all boxes before all texts", (pairs) => [0, 1].flatMap((i) => pairs.map((p) => p[i]))],
  ])("judges dozens of tables each read twice by its own key, %s", (_, ordered) => {
    const entries = ["a", "b", "c", "d", "e"].map(
      (name, i) => `${name}: { box: "border z-${i}", text: "rounded p-${i}" }`,
    );
    const indexes = Array.from({ length: 40 }, (_, i) => i);
    const tables = indexes.map((i) => `const U${i} = { ${entries.join()} };`).join("\n");
    const reads = ordered(indexes.map((i) => [`U${i}[k${i}].box`, `U${i}[k${i}].text`]));
    const jsx = `<p className={cn(open && cn(${reads.join()}), T[tone].box, T[tone].text)} />`;
    expect(copiesInPage(jsx, `${tables} ${ROWS}`)).toEqual([]);
    expect(copiesInPage(jsx, `${tables} ${COPY_ROW}`)).toHaveLength(1);
  });

  it("finds a copy among dozens of independent conditions without trying every mix", () => {
    const conditions = Array.from(
      { length: 40 },
      (_, i) => `a${i} ? "p-${i} border-${i} z-${i}" : "m-${i} bg-surface-${i}"`,
    );
    const page = (last) => `<div className={cn(${[...conditions, last].join(", ")})} />`;
    expect(copiesInPage(page('open && "rounded"'))).toEqual([]);
    expect(copiesInPage(page('open && "shadow-elev"'))).toEqual([
      expect.stringContaining("Popover"),
    ]);
  });

  it("records today's copies in the baseline and refuses one more in the same file", () => {
    const root = makeTempDir();
    const baselinePath = join(root, "baseline.txt");
    const page = join(root, "src/app/page.js");
    const writePage = (jsx) => writeFileSync(page, `const Page = () => <>${jsx}</>;\n`);
    mkdirSync(join(root, "src/app"), { recursive: true });
    writePage('<div role="menu" />');
    runDesignLint({ root, baselinePath, updateBaseline: true });
    expect(readFileSync(baselinePath, "utf8")).toContain("component-copy :: src/app/page.js :: 1");
    expect(runDesignLint({ root, baselinePath }).exitCode).toBe(0);

    writePage('<div role="menu" /><div className="bg-scrim" />');
    expect(runDesignLint({ root, baselinePath }).violations).toMatchObject([
      { rule: "component-copy", file: "src/app/page.js", allowed: 1 },
    ]);
  });
});

describe("design-lint fixed-side", () => {
  const sidesIn = (rel, src) =>
    lintFile(rel, src)
      .filter((h) => h.rule === "fixed-side")
      .map((h) => /use `(.+)`$/.exec(h.msg)[1]);
  const sidesInPage = (jsx) =>
    sidesIn("src/app/Page.tsx", `export const Page = ({ open, x, n }) => <>${jsx}</>;`);
  const LOGICAL_CORNERS =
    "border-start-start-radius, border-start-end-radius, border-end-end-radius, border-end-start-radius";

  it.each([
    ['<p className="ml-2 mr-auto" />', ["ms-", "me-"]],
    ['<p className="md:hover:-ml-px !pr-4 pl-3!" />', ["ms-", "pe-", "ps-"]],
    ['<p className="pl-[length:var(--space-4)] pr-(--space-4)" />', ["ps-", "pe-"]],
    ['<p className="absolute left-0 right-[3px]" />', ["start-", "end-"]],
    ['<p className="left-1/2" />', ["start-"]],
    ['<p className="border-l border-r-2 border-l-accent" />', ["border-s", "border-e", "border-s"]],
    ['<p className="rounded-l-lg rounded-tr" />', ["rounded-s", "rounded-se"]],
    ['<p className="rounded-bl-md rounded-br" />', ["rounded-es", "rounded-ee"]],
    ['<p className="text-left sm:text-right" />', ["text-start", "text-end"]],
    ['<p className="[margin-left:4px]" />', ["margin-inline-start"]],
    ['<p className={cn("flex", open && "ml-2")} />', ["ms-"]],
    ["<p className={`flex ${x} pl-${n}`} />", ["ps-"]],
    ["<p style={{ left: x, marginRight: 4 }} />", ["insetInlineStart", "marginInlineEnd"]],
    ["<p style={{ paddingLeft: `${n}px` }} />", ["paddingInlineStart"]],
    ["<p style={{ borderTopLeftRadius: 4 }} />", ["borderStartStartRadius"]],
    ['<p style={{ textAlign: open ? "right" : "center" }} />', ["textAlign: end"]],
    ["<Tip wrapperStyle={open ? { right: 0 } : undefined} />", ["insetInlineEnd"]],
    [
      '<p style={{ left: "50%", top: "50%", transform: "translateY(-50%)" }} />',
      ["insetInlineStart"],
    ],
    ['<p className="left-1/2"><b className="-translate-x-1/2" /></p>', ["start-"]],
    ['<p className="left-1/2" icon={<b className="-translate-x-1/2" />} />', ["start-"]],
    ['<p className="data-[dir=up]:ml-2 group-data-[dir=rtl]:left-0" />', ["ms-", "start-"]],
    ['<p className="[&:is([dir=rtl],.b)]:ml-2" />', ["ms-"]],
    [
      '<p className="p-[0_4px_0_8px] inset-[0_auto_0_0] [margin:0_4px_0_8px]" />',
      ["padding-inline", "inset-inline", "margin-inline"],
    ],
    ['<p style={{ margin: "0 4px 0 8px" }} />', ["marginInline"]],
    ["<p style={{ margin: `0 ${x} 0 ${n}` }} />", ["marginInline"]],
    [
      '<p style={{ borderRadius: "4px 0 0 4px" }} />',
      ["borderStartStartRadius, borderStartEndRadius, borderEndEndRadius, borderEndStartRadius"],
    ],
    ['<p className="[border-radius:4px_0_0_4px]" />', [LOGICAL_CORNERS]],
    [
      '<p className="rounded-[4px_0_0_4px] rounded-[4px_0] rounded-[4px_/_4px_0_0_4px]" />',
      ["rounded-s-, rounded-e-", "rounded-s-, rounded-e-", "rounded-s-, rounded-e-"],
    ],
    [
      '<p className="border-[0_0_0_3px] md:border-[length:0_0_0_3px]" />',
      ["border-s-, border-e-", "border-s-, border-e-"],
    ],
    ['<p className="left-1/2 md:-translate-x-1/2" />', ["start-"]],
    ['<p className="left-1/2 hover:[translate:-50%_0]" />', ["start-"]],
    ['<p className="hover:-translate-x-1/2" style={{ left: "50%" }} />', ["insetInlineStart"]],
  ])("names the replacement in %s", (jsx, replacements) => {
    expect(sidesInPage(jsx)).toEqual(replacements);
  });

  it("reads style constants and the older .js pages, and gives the line in a long class list", () => {
    expect(
      sidesIn("src/ui/stack.ts", "const STACK: CSSProperties = { position: 'fixed', left: 0 };"),
    ).toEqual(["insetInlineStart"]);
    expect(sidesIn("src/ui/stack.ts", 'const STACK = { position: "fixed", left: 4 };')).toEqual([
      "insetInlineStart",
    ]);
    expect(sidesIn("src/ui/use.ts", "useState<CSSProperties>({ left: 0 });")).toEqual([
      "insetInlineStart",
    ]);
    expect(
      sidesIn("src/ui/place.ts", "function place(): CSSProperties { return { left: 0 }; }"),
    ).toEqual(["insetInlineStart"]);
    const page = "const P = () => <p className={`flex\n  ml-2`} />;";
    expect(lintFile("src/app/page.js", page)).toMatchObject([{ rule: "fixed-side", line: 2 }]);
  });

  it.each([
    "const s: { bar: CSSProperties } = { bar: { left: 0 } };",
    "const s: Record<string, { bar: CSSProperties }> = { a: { bar: { left: 0 } } };",
    "const [s] = useState<{ bar: CSSProperties }>({ bar: { left: 0 } });",
    "function place(): CSSProperties { const s = { left: 0 }; return s; }",
  ])("reports the side in %s", (code) => {
    expect(sidesIn("src/ui/code.ts", code)).toEqual(["insetInlineStart"]);
  });

  it.each([
    ['el.style.left = "0px";', "insetInlineStart"],
    ['ref.current!.style.marginLeft = "4px";', "marginInlineStart"],
    ['el.style["margin-left"] = "4px";', "marginInlineStart"],
    ['el.style.setProperty("margin-left", "4px");', "margin-inline-start"],
    ['el?.style.setProperty("left", `${x}px`);', "inset-inline-start"],
    ['Object.assign(el.style, { left: "0px" });', "insetInlineStart"],
    ['el.style.left = open ? "4px" : "";', "insetInlineStart"],
    ["el.style.left = x;", "insetInlineStart"],
  ])("reports the side set from code in %s", (code, replacement) => {
    expect(sidesIn("src/ui/code.ts", code)).toEqual([replacement]);
  });

  it.each([
    [".x { margin-left: 4px; right: 0; }", ["margin-inline-start", "inset-inline-end"]],
    [".x { border-right-width: 1px; }", ["border-inline-end-width"]],
    [".x { border-bottom-right-radius: 4px; }", ["border-end-end-radius"]],
    [".x { text-align: left; }", ["text-align: start"]],
    [".x { @apply flex pl-2; }", ["ps-"]],
    ['.x, .x[dir="rtl"] { left: 0; }', ["inset-inline-start"]],
    ['.x:is([dir="rtl"], .b) { left: 0; }', ["inset-inline-start"]],
    ['[data-dir="left"] .x { left: 0; }', ["inset-inline-start"]],
    [".x { left: 50%; top: 50%; transform: translateY(-50%); }", ["inset-inline-start"]],
    [".x { margin: 0 4px 0 8px; inset: 0 auto 0 0; }", ["margin-inline", "inset-inline"]],
    [".x { border-width: 0 0 0 3px; }", ["border-inline-width"]],
    [".x { border-radius: 4px 0 0 4px; }", [LOGICAL_CORNERS]],
    [".x { border-radius: 4px 4px 4px 0; }", [LOGICAL_CORNERS]],
    [".x { border-radius: 4px/4px 0; }", [LOGICAL_CORNERS]],
  ])("names the replacement in the CSS %s", (css, replacements) => {
    expect(sidesIn("src/ui/x.css", css)).toEqual(replacements);
  });

  it.each([
    '<p className="absolute left-1/2 -translate-x-1/2" />',
    "<p className={`left-1/2 ${x} -translate-x-1/2`} />",
    '<p style={{ left: "50%", transform: "translateX(-50%)" }} />',
    '<p className={cn("left-1/2", "-translate-x-1/2")} />',
    '<p className={cn("left-1/2", open && "translate-x-[-50%]")} />',
    '<p className={`${open ? "left-1/2" : ""} -translate-x-1/2`} />',
    '<p className="-translate-x-1/2" style={{ left: "50%" }} />',
    '<p style={{ inset: "50% auto auto 50%", transform: "translate(-50%, -50%)" }} />',
    '<p style={{ margin: "0 4px 8px", padding: "1px 4px 2px 4px" }} />',
    '<p className="ltr:ml-2 md:rtl:left-0 rtl:text-right [[dir=rtl]_&]:border-l" />',
    '<p className="pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]" />',
    '<p style={{ paddingLeft: "env(safe-area-inset-left)" }} />',
    '<p className="ms-2 pe-4 start-0 text-start border-s rounded-se mx-2 inset-x-0 border-line" />',
    '<p style={{ insetInlineStart: x, textAlign: open ? "start" : "center" }} />',
    '<p className="md:left-1/2 -translate-x-1/2" />',
    '<p className="md:left-1/2 md:-translate-x-1/2" />',
    '<p className="left-1/2 [translate:-50%_0]" />',
    `<p className="[&[data-x='y']]:left-1/2 [&[data-x='y']]:-translate-x-1/2" />`,
    `<p className="[&:has([data-x='y'])]:left-1/2 [&:has([data-x='y'])]:-translate-x-1/2" />`,
    '<p className="rounded-[4px_4px_0_0] rounded-[14px] rounded-[calc(4px/2)]" />',
    '<p className="border-[3px_0] border-[length:var(--hairline)] border-[#fff]" />',
    '<p style={{ borderRadius: "4px 4px 0 0", margin: `0 ${x}` }} />',
    "<p style={{ borderRadius: `${n}px ${n}px 0 0 / 2px` }} />",
    "<Chart margin={{ left: 0, right: 8 }} />",
    '<p title="Pick one on the left, then right-click">left-to-right</p>',
    '<p lang="pl-PL" onClick={() => box.scrollTo({ left: 0 })} />',
    '<p onClick={() => chart.draw({ position: "top", left: 0 })} />',
  ])("allows %s", (jsx) => {
    expect(sidesInPage(jsx)).toEqual([]);
  });

  it.each([
    'const CENTRED = cn("left-1/2", "-translate-x-1/2");',
    "const C: FC<{ style: CSSProperties }> = () => { box.scrollTo({ left: 0 }); return null; };",
    "const C: React.FC<{ style: CSSProperties }> = () => { const at = { left: 0 }; return at; };",
    "forwardRef<Box, { style: CSSProperties }>(() => { const at = { left: 0 }; return at; });",
    "function place(): CSSProperties { box.scrollTo({ left: 0 }); return { top: 0 }; }",
    "function place(): CSSProperties { const at = measure({ left: 0 }); return { top: at }; }",
    'el.style.insetInlineStart = "0px"; el.style.setProperty("--left", "4px"); box.left = 0;',
    'Object.assign(el.style, { left: "50%", transform: "translateX(-50%)" });',
    "Object.assign(box, { left: 0 });",
    'el.style.left = ""; el.style.marginLeft = null; el.style.right = undefined;',
    'el.style.setProperty("margin-left", ""); Object.assign(el.style, { left: "" });',
  ])("allows the code %s", (code) => {
    expect(sidesIn("src/ui/code.ts", code)).toEqual([]);
  });

  it.each([
    ".x { left: 50%; transform: translate(-50%, 0); }",
    ".x { left: 50%; translate: -50% 0; }",
    ".x:dir(rtl) { left: 0; }",
    '.x:is([dir="rtl"], :dir(rtl)) { left: 0; }',
    '[dir="rtl"] { .x { text-align: right; } }',
    ".x { @variant rtl { margin-left: 4px; } }",
    ".x { padding-left: env(safe-area-inset-left); }",
    ".x { margin-inline-start: 4px; text-align: start; }",
  ])("allows the CSS %s", (css) => {
    expect(sidesIn("src/ui/x.css", css)).toEqual([]);
  });

  it("leaves files outside src/ui and the pages alone", () => {
    const component = 'const C = () => <p className="antialiased ml-2" />;';
    expect(sidesIn("src/shared/components/C.js", component)).toEqual([]);
  });
});

describe("design-lint workspace and baseline", () => {
  it("exempts globals.css and elizabeth.css while failing on other CSS files", () => {
    const root = makeTempDir();
    const baselinePath = join(root, "baseline.txt");
    mkdirSync(join(root, "src/app"), { recursive: true });
    writeFileSync(
      join(root, "src/app/globals.css"),
      ".a { font-size: 13px; transition: opacity 200ms; }\n",
    );
    writeFileSync(
      join(root, "src/app/elizabeth.css"),
      ":root { --type-body-dense-size: 13px; }\n.b { font-size: 13px; }\n",
    );
    writeFileSync(
      join(root, "src/app/custom.css"),
      ".c { font-size: 13px; animation-duration: 1s; }\n",
    );

    const report = runDesignLint({ root, baselinePath });
    expect(report.exitCode).toBe(1);
    expect(
      report.violations.map((v) => `${v.rule} :: ${v.file}`).sort((a, b) => a.localeCompare(b)),
    ).toEqual(["raw-duration :: src/app/custom.css", "raw-font-size :: src/app/custom.css"]);
  });

  it("passes at or below the baseline allowance and fails when a file exceeds it", () => {
    const root = makeTempDir();
    const baselinePath = join(root, "baseline.txt");
    mkdirSync(join(root, "src/ui"), { recursive: true });
    writeFileSync(
      join(root, "src/ui/Card.tsx"),
      'export const Card = () => <div className="text-[13px] duration-150" />;\n',
    );
    writeFileSync(
      baselinePath,
      "# comment\n\nraw-font-size :: src/ui/Card.tsx :: 1\nraw-duration :: src/ui/Card.tsx :: 1\n",
    );

    const atLimit = runDesignLint({ root, baselinePath });
    expect(atLimit.exitCode).toBe(0);
    expect(atLimit.violations).toEqual([]);

    writeFileSync(
      join(root, "src/ui/Card.tsx"),
      'export const Card = () => <div className="text-[13px] text-[14px] duration-150" />;\n',
    );

    const overLimit = runDesignLint({ root, baselinePath });
    expect(overLimit.exitCode).toBe(1);
    expect(overLimit.violations).toHaveLength(1);
    expect(overLimit.violations[0]).toMatchObject({
      rule: "raw-font-size",
      file: "src/ui/Card.tsx",
      allowed: 1,
    });
    expect(overLimit.violations[0].hits).toHaveLength(2);
  });
});

describe("design-lint font-smoothing", () => {
  it("refuses CSS font-smoothing rules, @apply utilities, Tailwind classes, and inline style props", () => {
    const css = [
      "body { -webkit-font-smoothing: antialiased; }",
      "body { -moz-osx-font-smoothing: grayscale; }",
      ".a { font-smooth: never; }",
      ".b { @apply antialiased subpixel-antialiased; }",
      "/* -webkit-font-smoothing: antialiased; */",
    ].join("\n");
    const cssHits = lintFile("src/app/globals.css", css).filter((h) => h.rule === "font-smoothing");
    expect(cssHits.map((h) => h.line)).toEqual([1, 2, 3, 4, 4]);

    const jsx = [
      "export function Layout({ children }) {",
      '  return <body className="font-sans antialiased">',
      '    <div className="subpixel-antialiased" style={{ WebkitFontSmoothing: "antialiased", MozOsxFontSmoothing: "grayscale" }}>',
      "      {children}",
      "    </div>",
      "  </body>;",
      "}",
    ].join("\n");
    const jsxHits = lintFile("src/app/layout.js", jsx).filter((h) => h.rule === "font-smoothing");
    expect(jsxHits.map((h) => h.line)).toEqual([2, 3, 3, 3]);
  });

  it("checks font-smoothing across all of src/ including token files and .js files", () => {
    const root = makeTempDir();
    const baselinePath = join(root, "baseline.txt");
    mkdirSync(join(root, "src/app"), { recursive: true });
    mkdirSync(join(root, "src/shared"), { recursive: true });
    writeFileSync(
      join(root, "src/app/globals.css"),
      "body { font-size: 13px; -webkit-font-smoothing: antialiased; }\n",
    );
    writeFileSync(
      join(root, "src/app/layout.js"),
      'export default function Layout() { return <body className="font-sans antialiased" />; }\n',
    );
    writeFileSync(
      join(root, "src/shared/Legacy.jsx"),
      'export const Legacy = () => <span className="subpixel-antialiased" />;\n',
    );

    const report = runDesignLint({ root, baselinePath });
    expect(report.exitCode).toBe(1);
    expect(
      report.violations.map((v) => `${v.rule} :: ${v.file}`).sort((a, b) => a.localeCompare(b)),
    ).toEqual([
      "font-smoothing :: src/app/globals.css",
      "font-smoothing :: src/app/layout.js",
      "font-smoothing :: src/shared/Legacy.jsx",
    ]);
  });
});
