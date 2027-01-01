import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig, transformWithOxc } from "vite-plus";
import { testedOutsideTheImportGraph } from "./tests/setup/testedOutsideTheImportGraph.js";
import { testHomeEnv } from "./tests/setup/testHomeEnv.js";
import { testsSharingAWorker } from "./tests/setup/testsSharingAWorker.js";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

const fmtIgnorePatterns: string[] = JSON.parse(
  readFileSync(r("./fmt-ignore-patterns.json"), "utf8"),
);

// Tests must never touch the real ~/.9router (DB, usage, logs). Each run gets a
// throwaway home: DATA_DIR for the DB layer, HOME/APPDATA for modules that
// resolve ~/.9router (or ~/.codex etc.) via os.homedir() directly.
const testHome = mkdtempSync(join(tmpdir(), "9router-test-"));

function realPlaywrightBrowsersPath(): string {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (process.platform === "win32")
    return join(process.env.LOCALAPPDATA ?? homedir(), "ms-playwright");
  if (process.platform === "darwin") return join(homedir(), "Library/Caches/ms-playwright");
  return join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "ms-playwright");
}
const playwrightBrowsersPath = realPlaywrightBrowsersPath();
// XDG base dirs win over HOME for tools like crush/kilo/devin, and CI runners
// (GitHub's ubuntu image) set XDG_CONFIG_HOME, which would send writes to the
// real ~/.config. Tests run as if none were set; workers inherit this env.
for (const k of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) {
  delete process.env[k];
}

const HEAVY_FILES = "**/*.{browser,slow}.test.js";
const OPT_IN_FILES = "**/*.{real,live,e2e}.test.js";

const kotlinLibraryDir = r("./kotlin/providers/build/dist/js/productionLibrary");

function withEmptyMissingSources(mapFile: string) {
  const map = JSON.parse(readFileSync(mapFile, "utf8"));
  const sourcesContent = map.sources.map((source: string) => {
    const sourceFile = resolve(dirname(mapFile), source);
    return existsSync(sourceFile) ? readFileSync(sourceFile, "utf8") : "";
  });
  return { ...map, sourcesContent };
}

export default defineConfig({
  // Legacy UI (src/**/*.js, upstream style) has JSX in .js files, which Next
  // accepts but Vite doesn't: compile those as JSX so tests can render them.
  plugins: [
    {
      name: "regent:jsx-in-js",
      enforce: "pre",
      async transform(code, id) {
        if (!/\/src\/.*\.js$/.test(id) || !/<\/|\/>/.test(code)) return null;
        return transformWithOxc(code, id, { lang: "jsx", jsx: { runtime: "automatic" } });
      },
    },
    {
      name: "regent:kotlin-library-source-maps",
      load(id) {
        if (!id.startsWith(`${kotlinLibraryDir}/`) || !id.endsWith(".mjs")) return null;
        return { code: readFileSync(id, "utf8"), map: withEmptyMissingSources(`${id}.map`) };
      },
    },
  ],
  // Unit tests live in tests/ (ESM via tests/package.json "type": "module").
  test: {
    dir: "tests",
    env: {
      ...testHomeEnv(testHome),
      PLAYWRIGHT_BROWSERS_PATH: playwrightBrowsersPath,
    },
    setupFiles: ["tests/setup/homePerTestFile.js"],
    environment: "node",
    globals: true,
    projects: [
      {
        extends: true,
        test: {
          name: "fast",
          include: ["**/*.test.js"],
          exclude: [HEAVY_FILES, OPT_IN_FILES, ...testsSharingAWorker],
        },
      },
      {
        extends: true,
        test: {
          name: "fast-shared-worker",
          include: testsSharingAWorker,
          exclude: [HEAVY_FILES, OPT_IN_FILES],
          isolate: false,
        },
      },
      { extends: true, test: { name: "heavy", include: [HEAVY_FILES] } },
      { extends: true, test: { name: "opt-in", include: [OPT_IN_FILES] } },
    ],
    forceRerunTriggers: [...configDefaults.forceRerunTriggers, ...testedOutsideTheImportGraph],
    strictTags: true,
    testTimeout: 20_000,
    hookTimeout: 30_000,
    tags: [
      { name: "kind/docker", description: "Tests requiring Docker or Docker Compose" },
      { name: "kind/ffmpeg", description: "Tests requiring a real ffmpeg" },
      { name: "kind/e2e", description: "End-to-end tests requiring a live running server" },
      {
        name: "kind/live",
        description: "Tests hitting real external networks or upstream providers",
      },
      {
        name: "kind/slow",
        description:
          "Files taking over 5s, spawning git/npm repeatedly or among the slowest of the fast tier, and tests over the slow-test limit",
      },
      { name: "kind/ui", description: "Heavy UI or browser-driven tests" },
      { name: "kind/screenshot", description: "Screenshot capture or visual regression tests" },
      { name: "feature/backup", description: "Full backup and restore" },
      { name: "feature/docker", description: "Docker and Docker Compose configuration" },
      { name: "feature/providers", description: "Upstream provider integrations" },
      { name: "feature/proxy", description: "Proxy and TLS transport" },
      { name: "feature/pxpipe", description: "Pxpipe integration" },
      { name: "feature/rtk", description: "RTK token saver" },
      { name: "feature/tooling", description: "Build, packaging and CI scripts" },
      { name: "feature/translator", description: "Request/response format translation" },
      { name: "feature/ui", description: "Dashboard design system and controls" },
    ],
    // Don't scan into git worktrees nested under .claude/ — they carry their
    // own copies of the test files but lack an installed node_modules (open-sse,
    // etc.), which makes provider imports fail during collection.
    exclude: ["**/node_modules/**", "**/.claude/**", "**/dist/**"],
    // Allow many it.concurrent cases (real provider smoke runs ~50 providers in parallel)
    maxConcurrency: 60,
    // Suppress noisy console output from handlers under test
    silent: false,
    // Off by default; `bun run coverage` or `vp test run --coverage` turns it on (CI does).
    coverage: {
      provider: "v8",
      include: ["src/**", "open-sse/**", "cli/**", "sealed-server/*.js"],
      exclude: ["**/node_modules/**", "**/*.d.ts", "cli/dist/**"],
      reporter: ["text-summary", "json-summary", "lcov"],
      reportsDirectory: "coverage",
    },
  },
  resolve: {
    // Array form so subpath aliases (e.g. "@/lib/db/index.js") resolve correctly.
    alias: [
      {
        find: "@regent/providers",
        replacement: kotlinLibraryDir,
      },
      { find: /^open-sse\//, replacement: r("./open-sse/") },
      { find: "open-sse", replacement: r("./open-sse") },
      { find: /^@\//, replacement: r("./src/") },
    ],
  },
  // Format only fork-owned code: upstream files keep their own style so merges
  // from decolua/master stay conflict-free. Extend the allow-list as pages are
  // rewritten.
  fmt: {
    // gitignore semantics: a file can only be re-included if its parent
    // directory is, hence the "/dir/*" + "!/dir/child" ladder.
    ignorePatterns: fmtIgnorePatterns,
  },
  lint: {
    plugins: ["oxc", "typescript", "unicorn", "nextjs"],
    categories: {
      correctness: "warn",
    },
    env: {
      builtin: true,
    },
    ignorePatterns: [".next/**", "out/**", "build/**", "next-env.d.ts"],
    rules: {
      "nextjs/no-html-link-for-pages": "error",
      "nextjs/no-sync-scripts": "error",
      "nextjs/inline-script-id": "error",
      "nextjs/no-assign-module-variable": "error",
      "nextjs/no-document-import-in-page": "error",
      "nextjs/no-duplicate-head": "error",
      "nextjs/no-head-import-in-document": "error",
      "nextjs/no-script-component-in-head": "error",
      "vite-plus/prefer-vite-plus-imports": "error",
    },
    overrides: [
      {
        files: ["**/*.{js,jsx,mjs,ts,tsx,mts,cts}"],
        rules: {
          "react/display-name": "error",
          "react/jsx-key": "error",
          "react/jsx-no-comment-textnodes": "error",
          "react/jsx-no-duplicate-props": "error",
          "react/jsx-no-target-blank": "off",
          "react/jsx-no-undef": "error",
          "react/no-children-prop": "error",
          "react/no-danger-with-children": "error",
          "react/no-direct-mutation-state": "error",
          "react/no-find-dom-node": "error",
          "react/no-is-mounted": "error",
          "react/no-render-return-value": "error",
          "react/no-string-refs": "error",
          "react/no-unescaped-entities": "error",
          "react/no-unknown-property": "off",
          "react/no-unsafe": "off",
          "react/react-in-jsx-scope": "off",
          "react/require-render-return": "error",
          "import/no-anonymous-default-export": "warn",
          "jsx-a11y/alt-text": [
            "warn",
            {
              elements: ["img"],
              img: ["Image"],
            },
          ],
          "jsx-a11y/aria-props": "warn",
          "jsx-a11y/aria-proptypes": "warn",
          "jsx-a11y/aria-unsupported-elements": "warn",
          "jsx-a11y/role-has-required-aria-props": "warn",
          "jsx-a11y/role-supports-aria-props": "warn",
          "nextjs/google-font-display": "warn",
          "nextjs/google-font-preconnect": "warn",
          "nextjs/next-script-for-ga": "warn",
          "nextjs/no-async-client-component": "warn",
          "nextjs/no-before-interactive-script-outside-document": "warn",
          "nextjs/no-css-tags": "warn",
          "nextjs/no-head-element": "warn",
          "nextjs/no-html-link-for-pages": "warn",
          "nextjs/no-img-element": "warn",
          "nextjs/no-page-custom-font": "warn",
          "nextjs/no-styled-jsx-in-document": "warn",
          "nextjs/no-sync-scripts": "warn",
          "nextjs/no-title-in-document-head": "warn",
          "nextjs/no-typos": "warn",
          "nextjs/no-unwanted-polyfillio": "warn",
          "react/rules-of-hooks": "error",
          "react/exhaustive-deps": "warn",
          "react/static-components": "error",
          "react/use-memo": "error",
          "react/preserve-manual-memoization": "error",
          "react/incompatible-library": "warn",
          "react/immutability": "error",
          "react/globals": "error",
          "react/refs": "error",
          "react/set-state-in-effect": "error",
          "react/error-boundaries": "error",
          "react/purity": "error",
          "react/set-state-in-render": "error",
          "react/unsupported-syntax": "warn",
        },
        plugins: ["react", "import", "jsx-a11y"],
        env: {
          browser: true,
          node: true,
        },
      },
      {
        files: ["tests/**/*.js"],
        rules: {
          "no-void": "error",
          "typescript/no-floating-promises": ["error", { ignoreVoid: false }],
          "typescript/no-misused-promises": "error",
        },
      },
      // Design system (docs/DESIGN.md "Lint rules"): redesigned UI uses src/ui,
      // never the legacy shared components. Raw controls and raw colors are
      // checked by scripts/ci/design-lint.mjs.
      {
        files: ["src/ui/**/*.{ts,tsx}", "src/app/**/*.{ts,tsx}"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                {
                  group: [
                    "@/shared/components",
                    "@/shared/components/**",
                    "**/shared/components",
                    "**/shared/components/**",
                  ],
                  message: "Redesigned UI uses src/ui (@/ui) components; see docs/DESIGN.md.",
                },
              ],
            },
          ],
        },
      },
      // Baseline: files that imported legacy components before the rule existed.
      // Remove an entry once the file is migrated; never add one.
      {
        files: [
          "src/ui/ProviderLogo.tsx",
          "src/ui/frame/AccountMenu.tsx",
          "src/app/(dashboard)/dashboard/combos/workbench/VisionAdapter.tsx",
          "src/app/(dashboard)/dashboard/combos/workbench/ComboDetail.tsx",
          "src/app/(dashboard)/dashboard/cli-tools/connect/extras.tsx",
          "src/app/(dashboard)/dashboard/cli-tools/connect/ConnectAll.tsx",
          "src/app/(dashboard)/dashboard/cli-tools/connect/dialogs.tsx",
          "src/app/(dashboard)/dashboard/cli-tools/connect/ConnectPanel.tsx",
          "src/app/(dashboard)/dashboard/cli-tools/connect/PastePanel.tsx",
          "src/app/(dashboard)/dashboard/profile/settings/General.tsx",
          "src/app/(dashboard)/dashboard/media-providers/workbench/MediaComboDetail.tsx",
          "src/app/(dashboard)/dashboard/media-providers/workbench/MediaWorkbench.tsx",
          "src/app/(dashboard)/dashboard/media-providers/workbench/MediaDetail.tsx",
          "src/app/(dashboard)/dashboard/endpoint/gatehouse/KeyCard.tsx",
        ],
        rules: { "no-restricted-imports": "off" },
      },
    ],
    options: {
      typeAware: true,
      typeCheck: true,
    },
    jsPlugins: [
      {
        name: "vite-plus",
        specifier: "vite-plus/oxlint-plugin",
      },
    ],
  },
});
