import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";

const KOTLIN_DIR = join(import.meta.dirname, "../kotlin");
const BUILD_DIR = join(KOTLIN_DIR, "providers/build");
const LIBRARY = "dist/js/productionLibrary";
const BUILD_RECORD = "last-library-build.txt";
const NOT_BUILD_INPUTS = new Set(["build", ".gradle", ".kotlin", ".idea", "commonTest", "jsTest"]);
const OLDEST_JDK = 17;
const SHARED_BUILDS_KEPT = 20;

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
  for (const path of filesIn(dir).sort()) {
    const content = readFileSync(path);
    hash.update(`${relative(dir, path)}\0${content.length}\0`).update(content);
  }
  return hash.digest("hex");
}

function hashOfSourcesAndScript() {
  return createHash("sha256")
    .update(readFileSync(import.meta.filename))
    .update(hashOf(KOTLIN_DIR))
    .digest("hex");
}

function recordOf(buildDir, sourceHash) {
  return `${sourceHash} ${hashOf(join(buildDir, LIBRARY))}`;
}

function isCurrent(buildDir, sourceHash) {
  const recordFile = join(buildDir, BUILD_RECORD);
  return (
    existsSync(join(buildDir, LIBRARY)) &&
    existsSync(recordFile) &&
    readFileSync(recordFile, "utf8") === recordOf(buildDir, sourceHash)
  );
}

function replaceBuild(buildDir, source) {
  rmSync(join(buildDir, LIBRARY), { recursive: true, force: true });
  cpSync(join(source, LIBRARY), join(buildDir, LIBRARY), { recursive: true });
  copyFileSync(join(source, BUILD_RECORD), join(buildDir, BUILD_RECORD));
}

function openSharedBuilds() {
  const dir = join(homedir(), ".cache/regent/kotlin-library");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const { uid, mode } = statSync(dir);
  if (process.platform !== "win32" && (uid !== process.getuid() || mode & 0o022)) {
    throw new Error(`other users can change ${dir}`);
  }
  return dir;
}

function reuseSharedBuild(sourceHash) {
  try {
    const sharedBuild = join(openSharedBuilds(), sourceHash);
    if (!isCurrent(sharedBuild, sourceHash)) return;
    replaceBuild(BUILD_DIR, sharedBuild);
    utimesSync(sharedBuild, new Date(), new Date());
  } catch (error) {
    console.warn(`Trouble with the shared Kotlin libraries: ${error.message}`);
  }
}

function dropOldBuilds(sharedBuilds) {
  readdirSync(sharedBuilds)
    .map((name) => join(sharedBuilds, name))
    .map((path) => ({ path, usedAt: statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
    .sort((a, b) => b.usedAt - a.usedAt)
    .slice(SHARED_BUILDS_KEPT)
    .forEach(({ path }) => rmSync(path, { recursive: true, force: true }));
}

function moveUnlessShared(finished, sharedBuild, sourceHash) {
  try {
    renameSync(finished, sharedBuild);
  } catch {
    if (isCurrent(sharedBuild, sourceHash)) return;
    rmSync(sharedBuild, { recursive: true, force: true });
    renameSync(finished, sharedBuild);
  }
}

function shareBuild(sourceHash) {
  try {
    const sharedBuilds = openSharedBuilds();
    const unfinished = mkdtempSync(join(sharedBuilds, "unfinished-"));
    try {
      replaceBuild(unfinished, BUILD_DIR);
      moveUnlessShared(unfinished, join(sharedBuilds, sourceHash), sourceHash);
    } finally {
      rmSync(unfinished, { recursive: true, force: true });
    }
    dropOldBuilds(sharedBuilds);
  } catch (error) {
    console.warn(`Built the Kotlin library, but had trouble sharing it: ${error.message}`);
  }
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

const sourceHash = hashOfSourcesAndScript();

if (!isCurrent(BUILD_DIR, sourceHash)) reuseSharedBuild(sourceHash);

if (!isCurrent(BUILD_DIR, sourceHash)) {
  if (installedJdkVersion() < OLDEST_JDK) {
    console.error(
      `Building Regent needs a JDK: install JDK 21 (any version from ${OLDEST_JDK} works), then run this command again.`,
    );
    process.exit(1);
  }
  if (!runGradle()) process.exit(1);
  const sourcesKeptStill = hashOfSourcesAndScript() === sourceHash;
  if (sourcesKeptStill) {
    writeFileSync(join(BUILD_DIR, BUILD_RECORD), recordOf(BUILD_DIR, sourceHash));
    shareBuild(sourceHash);
  }
}
