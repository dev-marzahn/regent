import { runPageChecks } from "../../../scripts/ui-smoke/page-checks.mjs";
import { tokenOf } from "./uiBrowser.js";

export async function findTapFaults(page, selector) {
  const minTap = await tokenOf(page, "--target-touch");
  const findings = await page.evaluate(runPageChecks, { selector, minTap });
  return findings.filter(({ check }) => check.startsWith("tap"));
}
