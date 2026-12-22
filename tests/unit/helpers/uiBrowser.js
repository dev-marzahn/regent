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
