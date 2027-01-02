import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vite-plus/test";

const GOLDEN_DIR = join(import.meta.dirname, "../../../kotlin/providers/src/commonTest/golden");

export const goldenFiles = (part) => readdirSync(join(GOLDEN_DIR, part));

export async function expectGoldenOutput(part, file, outputOf) {
  const path = join(GOLDEN_DIR, part, file);
  const { input } = JSON.parse(readFileSync(path, "utf8"));
  const expected = await outputOf(input);
  await expect(`${JSON.stringify({ input, expected }, null, 2)}\n`).toMatchFileSnapshot(path);
}
