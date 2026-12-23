import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const UNIT_TESTS = resolve(import.meta.dirname, "..");

export function sourceFiles(rawGlob) {
  const paths = Object.keys(rawGlob);
  if (paths.length === 0) throw new Error("No source file matches the glob");
  return paths.map((path) => {
    const file = resolve(UNIT_TESTS, path);
    return { file, source: readFileSync(file, "utf8") };
  });
}

export function sourceOf(rawGlob) {
  const [{ source }, ...others] = sourceFiles(rawGlob);
  if (others.length > 0) throw new Error("More than one source file matches the glob");
  return source;
}
