import { runPageChecks } from "../../../scripts/ui-smoke/page-checks.mjs";
import { tokenOf } from "./uiBrowser.js";

export async function findTapFaults(page, selector) {
  const minTap = await tokenOf(page, "--target-touch");
  const findings = await page.evaluate(runPageChecks, { selector, minTap });
  return findings.filter(({ check }) => check.startsWith("tap"));
}

export const pressableSize = (locator) =>
  locator.evaluate((el) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    const x = Math.floor(left + width / 2);
    const y = Math.floor(top + height / 2);
    const pressedPixels = (stepX, stepY) => {
      let pixels = 0;
      while (el.contains(document.elementFromPoint(x + stepX * pixels, y + stepY * pixels))) {
        pixels += 1;
      }
      return pixels;
    };
    const across = (stepX, stepY) =>
      Math.max(0, pressedPixels(stepX, stepY) + pressedPixels(-stepX, -stepY) - 1);
    return { width: across(1, 0), height: across(0, 1) };
  });
