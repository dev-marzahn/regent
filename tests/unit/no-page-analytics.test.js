import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vite-plus/test";

const ROOT = path.resolve(import.meta.dirname, "../..");
const BROWSER_SOURCES = "{src,public}/**/*.{js,jsx,mjs,cjs,ts,tsx,html}";
const GOOGLE_ANALYTICS = /@next\/third-parties|googletagmanager\.com|google-analytics\.com/i;

it("no page loads Google Analytics or Tag Manager", () => {
  const sources = globSync(BROWSER_SOURCES, { cwd: ROOT });
  expect(sources).toContain(path.join("src", "app", "layout.js"));

  const loadingAnalytics = sources.filter((file) =>
    GOOGLE_ANALYTICS.test(readFileSync(path.join(ROOT, file), "utf8")),
  );
  expect(loadingAnalytics).toEqual([]);
});
