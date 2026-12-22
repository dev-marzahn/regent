import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const KOTLIN_DIR = join(import.meta.dirname, "../kotlin");
const LIBRARY_DIR = join(KOTLIN_DIR, "providers/build/dist/js/productionLibrary");
const LAST_BUILD_FILE = join(KOTLIN_DIR, "providers/build/last-library-build.txt");
const NOT_BUILD_INPUTS = new Set(["build", ".gradle", ".kotlin", ".idea", "commonTest", "jsTest"]);
const OLDEST_JDK = 17;

function filesIn(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter(({ name }) => !NOT_BUILD_INPUTS.has(name) && !name.endsWith(".md"))
    .flatMap((entry) => {
      const path = join(dir, entry.name);
      return entry.isDirectory() ? filesIn(path) : [path];
    });
}

function hashOf(dir) {
  const hash = createHash("sha256");
  for (const path of filesIn(dir)) {
    const content = readFileSync(path);
    hash.update(`${relative(dir, path)}\0${content.length}\0`).update(content);
  }
  return hash.digest("hex");
}

function buildRecord(sourceHash) {
  return `${sourceHash} ${hashOf(LIBRARY_DIR)}`;
}

function isCurrent(sourceHash) {
  return (
    existsSync(LIBRARY_DIR) &&
    existsSync(LAST_BUILD_FILE) &&
    readFileSync(LAST_BUILD_FILE, "utf8") === buildRecord(sourceHash)
  );
}

function installedJdkVersion() {
  const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "java") : "java";
  const { stderr } = spawnSync(java, ["-version"], { encoding: "utf8" });
  return Number(/version "(\d+)/.exec(stderr)?.[1] ?? 0);
}

function runGradle() {
  const windows = process.platform === "win32";
  const { status } = spawnSync(
    windows ? "gradlew.bat" : "./gradlew",
    [":providers:jsNodeProductionLibraryDistribution"],
    { cwd: KOTLIN_DIR, stdio: "inherit", shell: windows },
  );
  return status === 0;
}

const sourceHash = hashOf(KOTLIN_DIR);

if (!isCurrent(sourceHash)) {
  if (installedJdkVersion() < OLDEST_JDK) {
    console.error(
      `Building Regent needs a JDK: install JDK 21 (any version from ${OLDEST_JDK} works), then run this command again.`,
    );
    process.exit(1);
  }
  if (!runGradle()) process.exit(1);
  writeFileSync(LAST_BUILD_FILE, buildRecord(sourceHash));
}
