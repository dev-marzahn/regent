import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

const BUILD_SCRIPT = join(import.meta.dirname, "../../scripts/build-kotlin.mjs");
const SOURCE = "kotlin/providers/src/commonMain/Library.kt";
const LIBRARY_DIR = "kotlin/providers/build/dist/js/productionLibrary";
const FAKE_GRADLE = `#!/bin/sh
echo built >> ../gradle-runs
mkdir -p ../${LIBRARY_DIR}
echo library > ../${LIBRARY_DIR}/providers.mjs
`;

let checkout;

beforeEach(() => {
  checkout = mkdtempSync(join(tmpdir(), "regent-kotlin-"));
  mkdirSync(join(checkout, "scripts"));
  mkdirSync(join(checkout, "kotlin/providers/src/commonMain"), { recursive: true });
  copyFileSync(BUILD_SCRIPT, join(checkout, "scripts/build-kotlin.mjs"));
  writeFileSync(join(checkout, SOURCE), "class Library\n");
  writeFileSync(join(checkout, "kotlin/gradlew"), FAKE_GRADLE, { mode: 0o755 });
});

afterEach(() => rmSync(checkout, { recursive: true, force: true }));

function installJdk(version) {
  const bin = join(checkout, "jdk/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "java"), `#!/bin/sh\necho 'openjdk version "${version}"' >&2\n`, {
    mode: 0o755,
  });
}

function build() {
  return spawnSync(process.execPath, [join(checkout, "scripts/build-kotlin.mjs")], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, JAVA_HOME: join(checkout, "jdk") },
  });
}

function gradleRuns() {
  const log = join(checkout, "gradle-runs");
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").length : 0;
}

describe.skipIf(process.platform === "win32")("building the Kotlin library", () => {
  it.each([
    ["no JDK", undefined],
    ["a JDK that is too old", "1.8.0_402"],
  ])("with %s stops with one sentence that names the version to install", (_, version) => {
    if (version) installJdk(version);

    const { status, stderr } = build();

    expect(status).toBe(1);
    expect(stderr).toMatch(/^[^\n]*install JDK 21[^\n]*\n$/);
    expect(gradleRuns()).toBe(0);
  });

  it("runs Gradle again only after a source changed", () => {
    installJdk("21.0.12");
    build();
    build();
    expect(gradleRuns()).toBe(1);

    appendFileSync(join(checkout, SOURCE), "class Another\n");
    build();
    expect(gradleRuns()).toBe(2);
  });

  it("doesn't run Gradle after an edit to the library's README", () => {
    installJdk("21.0.12");
    build();

    writeFileSync(join(checkout, "kotlin/README.md"), "# Kotlin library\n");
    build();

    expect(gradleRuns()).toBe(1);
  });

  it("builds again when the library isn't the one it last built", () => {
    installJdk("21.0.12");
    build();
    writeFileSync(join(checkout, LIBRARY_DIR, "providers.mjs"), "from other sources");

    build();

    expect(gradleRuns()).toBe(2);
  });

  it("tries again after a failed Gradle build", () => {
    installJdk("21.0.12");
    writeFileSync(join(checkout, "kotlin/gradlew"), `${FAKE_GRADLE}exit 1\n`, { mode: 0o755 });

    expect(build().status).toBe(1);
    expect(build().status).toBe(1);
    expect(gradleRuns()).toBe(2);
  });
});
