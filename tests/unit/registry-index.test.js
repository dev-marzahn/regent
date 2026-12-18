import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { buildRegistryIndex } from "../../scripts/registry-index.mjs";

const REGISTRY_DIR = join(import.meta.dirname, "../../open-sse/providers/registry");

const INDEX = `// Auto-generated: static imports for all registry entries
import p0 from "./alpha.js";
import p1 from "./beta.js";
import p1z from "./beta-zen.js";
// import p2 from "./hidden.js";
import p3 from "./gone.js";
export default [
  p1,
  p1z,
  // p2, // hidden — no tool calling
  p0,
  p3,
];
`;

describe("provider registry index", () => {
  it("lists every provider file in the registry folder", () => {
    const current = readFileSync(join(REGISTRY_DIR, "index.js"), "utf8");
    const files = readdirSync(REGISTRY_DIR).filter(
      (file) => file.endsWith(".js") && file !== "index.js",
    );
    expect(buildRegistryIndex(current, files)).toBe(current);
  });

  it("keeps the array order and hidden entries, drops deleted files and appends new ones", () => {
    const files = ["alpha.js", "beta.js", "beta-zen.js", "hidden.js", "new-b.js", "new-a.js"];
    const index = buildRegistryIndex(INDEX, files, { "hidden.js": "hidden — no tool calling" });
    expect(index).toBe(`// Auto-generated: static imports for all registry entries
import p0 from "./alpha.js";
import p1 from "./beta.js";
import p1z from "./beta-zen.js";
// import p2 from "./hidden.js";
import p4 from "./new-a.js";
import p5 from "./new-b.js";
export default [
  p1,
  p1z,
  // p2, // hidden — no tool calling
  p0,
  p4,
  p5,
];
`);
  });
});
