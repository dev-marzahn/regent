import { resolve } from "node:path";
import { expect, it } from "vite-plus/test";
import { sourceFiles } from "./helpers/sourceFiles.js";

const ROOT_LAYOUT = resolve(import.meta.dirname, "../../src/app/layout.js");
const GOOGLE_ANALYTICS = /@next\/third-parties|googletagmanager\.com|google-analytics\.com/i;

it("no page loads Google Analytics or Tag Manager", () => {
  const sources = sourceFiles(
    import.meta.glob("../../{src,public}/**/*.{js,jsx,mjs,cjs,ts,tsx,html}", { query: "?raw" }),
  );
  expect(sources.map(({ file }) => file)).toContain(ROOT_LAYOUT);

  const loadingAnalytics = sources.filter(({ source }) => GOOGLE_ANALYTICS.test(source));
  expect(loadingAnalytics.map(({ file }) => file)).toEqual([]);
});
