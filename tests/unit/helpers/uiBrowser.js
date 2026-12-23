import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/postcss";
import { chromium } from "playwright-core";
import postcss from "postcss";

const ROOT = path.resolve(import.meta.dirname, "../../..");

let compiledAppCssPromise;

export function compileAppCss() {
  if (!compiledAppCssPromise) {
    const globalsPath = path.join(ROOT, "src/app/globals.css");
    const source = fs.readFileSync(globalsPath, "utf8");
    compiledAppCssPromise = postcss([tailwindcss()])
      .process(source, { from: globalsPath })
      .then((result) => result.css);
  }
  return compiledAppCssPromise;
}

export function bundleHarness(source) {
  const cache = path.join(ROOT, "node_modules/.cache");
  fs.mkdirSync(cache, { recursive: true });
  const dir = fs.mkdtempSync(path.join(cache, "ui-harness-"));
  try {
    const entry = path.join(dir, "entry.tsx");
    fs.writeFileSync(entry, source);
    const processShim = "--banner=var process={env:{}};";
    const args = ["build", entry, "--target=browser", "--format=iife", "--minify", processShim];
    return execFileSync("bun", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 2 ** 24 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function embeddedFont(family, file) {
  const data = fs.readFileSync(path.join(ROOT, "public/fonts", file), "base64");
  return `@font-face { font-family: "${family}"; src: url("data:font/woff2;base64,${data}"); }`;
}

export const ICON_FOOTPRINT_CSS =
  ".material-symbols-outlined{display:inline-block;width:1em;height:1em;overflow:hidden}";

export const finishMotions = (page) =>
  page.evaluate(() => document.getAnimations().forEach((motion) => motion.finish()));

export async function launchUiBrowser() {
  const [browser, css] = await Promise.all([chromium.launch(), compileAppCss()]);

  return {
    async openPage(
      html,
      { rootClass = "", bodyClass = "", extraCss = "", contextOptions = {} } = {},
    ) {
      const context = await browser.newContext(contextOptions);
      const page = await context.newPage();
      const styles = extraCss ? `${css}\n${extraCss}` : css;
      await page.setContent(
        `<!doctype html><html class="${rootClass}"><style>${styles}</style><body class="${bodyClass}">${html}</body>`,
      );
      return page;
    },
    async close() {
      await browser.close();
    },
  };
}
