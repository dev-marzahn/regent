import { globSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { sourceFiles } from "./helpers/sourceFiles.js";

const ROOT = join(import.meta.dirname, "../..");
const [{ source: dockerfile }, ...moduleBuildFiles] = sourceFiles(
  import.meta.glob(["../../Dockerfile", "../../kotlin/*/build.gradle.kts"], { query: "?raw" }),
);

function pathInImage(source, destination) {
  const keepsItsName = destination.endsWith("/") && statSync(join(ROOT, source)).isFile();
  return join(destination, keepsItsName ? basename(source) : ".");
}

function pathsCopiedInto(stage) {
  const [, instructions] = new RegExp(`^FROM .* AS ${stage}\\n(.*?)^FROM `, "ms").exec(dockerfile);
  return [...instructions.matchAll(/^COPY (?!--from)(.+) (\S+)$/gm)].flatMap(
    ([, sources, destination]) =>
      globSync(sources.split(" "), { cwd: ROOT }).map((source) => pathInImage(source, destination)),
  );
}

function withoutTestTasks(buildFile) {
  return buildFile.replace(/^tasks\.withType<AbstractTestTask>.*?^\}/ms, "");
}

function filesTheGradleBuildNeeds() {
  return moduleBuildFiles.flatMap(({ file, source }) => {
    const inputs = withoutTestTasks(source).matchAll(
      /\b(?:projectDirectory|inputs)\.(?:file|dir)\("([^"]+)"\)/g,
    );
    return [file, ...Array.from(inputs, ([, path]) => join(dirname(file), path))].map((path) =>
      relative(ROOT, path),
    );
  });
}

describe("the Dockerfile's kotlin-toolchain stage", () => {
  it("has each module's build file and the files and folders it names as inputs", () => {
    const copied = pathsCopiedInto("kotlin-toolchain");
    const needed = filesTheGradleBuildNeeds();

    expect(needed).not.toEqual([]);
    expect(
      needed.filter((file) => !copied.some((path) => `${file}/`.startsWith(`${path}/`))),
    ).toEqual([]);
  });
});
