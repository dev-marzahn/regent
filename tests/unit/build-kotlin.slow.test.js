// @module-tag kind/slow
// @module-tag feature/tooling
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

const BUILD_SCRIPT = join(import.meta.dirname, "../../scripts/build-kotlin.mjs");
const SOURCE = "kotlin/providers/src/commonMain/Library.kt";
const LIBRARY_DIR = "kotlin/providers/build/dist/js/productionLibrary";
const LIBRARY_FILE = `${LIBRARY_DIR}/providers.mjs`;
const FAKE_GRADLE = `#!/bin/sh
echo built >> ../gradle-runs
mkdir -p ../${LIBRARY_DIR}
cp ../${SOURCE} ../${LIBRARY_FILE}
if [ -x ../during-build ]; then ../during-build; fi
`;

let sandbox;
let sharedBuilds;
let checkout;

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "regent-kotlin-"));
  sharedBuilds = join(sandbox, "home/.cache/regent/kotlin-library");
  mkdirSync(join(sandbox, "home"));
  checkout = createCheckout("checkout");
});

afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

function createCheckout(name) {
  const dir = join(sandbox, name);
  mkdirSync(join(dir, "scripts"), { recursive: true });
  mkdirSync(join(dir, "kotlin/providers/src/commonMain"), { recursive: true });
  copyFileSync(BUILD_SCRIPT, join(dir, "scripts/build-kotlin.mjs"));
  writeFileSync(join(dir, SOURCE), "class Library\n");
  writeFileSync(join(dir, "kotlin/gradlew"), FAKE_GRADLE, { mode: 0o755 });
  return dir;
}

function installJdk(version) {
  const bin = join(sandbox, "jdk/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "java"), `#!/bin/sh\necho 'openjdk version "${version}"' >&2\n`, {
    mode: 0o755,
  });
}

function removeJdk() {
  rmSync(join(sandbox, "jdk"), { recursive: true });
}

function buildCommand(dir, nodeArgs = []) {
  return [
    process.execPath,
    [...nodeArgs, join(dir, "scripts/build-kotlin.mjs")],
    {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: join(sandbox, "home"),
        JAVA_HOME: join(sandbox, "jdk"),
      },
    },
  ];
}

function build(dir = checkout, nodeArgs = []) {
  return spawnSync(...buildCommand(dir, nodeArgs));
}

function gradleRuns(dir = checkout) {
  const log = join(dir, "gradle-runs");
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").length : 0;
}

function libraryIn(dir) {
  return readFileSync(join(dir, LIBRARY_FILE), "utf8");
}

function onlySharedBuild() {
  const [name, ...others] = readdirSync(sharedBuilds);
  expect(others).toEqual([]);
  return join(sharedBuilds, name);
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

  it("replaces a library that isn't the one it last built", () => {
    installJdk("21.0.12");
    build();
    writeFileSync(join(checkout, LIBRARY_FILE), "from other sources");
    writeFileSync(join(checkout, LIBRARY_DIR, "leftover.mjs"), "from other sources");

    expect(build().status).toBe(0);

    expect(libraryIn(checkout)).toBe("class Library\n");
    expect(readdirSync(join(checkout, LIBRARY_DIR))).toEqual(["providers.mjs"]);
  });

  it("tries again after a failed Gradle build", () => {
    installJdk("21.0.12");
    writeFileSync(join(checkout, "kotlin/gradlew"), `${FAKE_GRADLE}exit 1\n`, { mode: 0o755 });

    expect(build().status).toBe(1);
    expect(build().status).toBe(1);
    expect(gradleRuns()).toBe(2);
  });

  it("reuses a library another worktree built from the same sources, without a JDK", () => {
    installJdk("21.0.12");
    build();
    removeJdk();
    const worktree = createCheckout("worktree");

    expect(build(worktree).status).toBe(0);

    expect(gradleRuns(worktree)).toBe(0);
    expect(libraryIn(worktree)).toBe("class Library\n");
  });

  it("reuses a shared library it can't mark as used, without a JDK", () => {
    installJdk("21.0.12");
    build();
    removeJdk();
    const worktree = createCheckout("worktree");
    const refuseUtimes = join(sandbox, "refuse-utimes.mjs");
    writeFileSync(
      refuseUtimes,
      `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
fs.utimesSync = () => { throw new Error("EPERM: operation not permitted, utime"); };
syncBuiltinESMExports();
`,
    );

    expect(build(worktree, ["--import", refuseUtimes]).status).toBe(0);

    expect(libraryIn(worktree)).toBe("class Library\n");
  });

  it("builds a worktree's own library when its build script differs", () => {
    installJdk("21.0.12");
    build();
    const worktree = createCheckout("worktree");
    appendFileSync(join(worktree, "scripts/build-kotlin.mjs"), "\n");

    build(worktree);

    expect(gradleRuns(worktree)).toBe(1);
  });

  it("builds a worktree's own library when its sources differ", () => {
    installJdk("21.0.12");
    build();
    const worktree = createCheckout("worktree");
    writeFileSync(join(worktree, SOURCE), "class Changed\n");

    build(worktree);

    expect(gradleRuns(worktree)).toBe(1);
    expect(libraryIn(worktree)).toBe("class Changed\n");
  });

  it("doesn't share a library whose sources changed during the build", () => {
    installJdk("21.0.12");
    const editDuringBuild = `echo 'class Edited' > ../${SOURCE}\n`;
    const slowGradle = FAKE_GRADLE.replace("mkdir", `${editDuringBuild}mkdir`);
    const worktree = createCheckout("worktree");
    for (const dir of [checkout, worktree]) {
      writeFileSync(join(dir, "kotlin/gradlew"), slowGradle, { mode: 0o755 });
    }

    build();
    build(worktree);

    expect(libraryIn(checkout)).toBe("class Edited\n");
    expect(gradleRuns(worktree)).toBe(1);
  });

  it.each([
    ["changed", (shared) => appendFileSync(join(shared, "providers.mjs"), "damage")],
    ["cut short", (shared) => writeFileSync(join(shared, "providers.mjs"), "class")],
    ["empty", (shared) => rmSync(join(shared, "providers.mjs"))],
    ["missing", (shared) => rmSync(shared, { recursive: true })],
  ])("builds normally when the shared library is %s, and shares the new one", (_, damage) => {
    installJdk("21.0.12");
    build();
    damage(join(onlySharedBuild(), "dist/js/productionLibrary"));
    const worktree = createCheckout("worktree");
    const nextWorktree = createCheckout("next-worktree");

    expect(build(worktree).status).toBe(0);
    build(nextWorktree);

    expect(gradleRuns(worktree)).toBe(1);
    expect(libraryIn(worktree)).toBe("class Library\n");
    expect(gradleRuns(nextWorktree)).toBe(0);
  });

  it("builds normally where it can't share the library", () => {
    installJdk("21.0.12");
    writeFileSync(join(sandbox, "home/.cache"), "not a folder");

    const { status, stderr } = build();

    expect(status).toBe(0);
    expect(stderr).toContain("had trouble sharing it");
    expect(libraryIn(checkout)).toBe("class Library\n");
  });

  it("doesn't use shared libraries that other users can change", () => {
    installJdk("21.0.12");
    build();
    chmodSync(sharedBuilds, 0o777);
    const worktree = createCheckout("worktree");

    expect(build(worktree).status).toBe(0);

    expect(gradleRuns(worktree)).toBe(1);
  });

  it("gives two worktrees that build at once a whole library each", async () => {
    installJdk("21.0.12");
    const worktrees = [checkout, createCheckout("worktree")];

    const exits = await Promise.all(
      worktrees.map((dir) => once(spawn(...buildCommand(dir)), "close")),
    );

    expect(exits.map(([status]) => status)).toEqual([0, 0]);
    expect(worktrees.map(libraryIn)).toEqual(["class Library\n", "class Library\n"]);

    removeJdk();
    const nextWorktree = createCheckout("next-worktree");
    expect(build(nextWorktree).status).toBe(0);
    expect(libraryIn(nextWorktree)).toBe("class Library\n");
    onlySharedBuild();
  });

  it("keeps the library another worktree shared during its own build", () => {
    installJdk("21.0.12");
    const worktree = createCheckout("worktree");
    const sharedDuringBuild = join(sandbox, "shared-during-build");
    writeFileSync(
      join(worktree, "during-build"),
      `#!/bin/sh
"${process.execPath}" "${join(checkout, "scripts/build-kotlin.mjs")}"
ls -di "${sharedBuilds}"/* > "${sharedDuringBuild}"
`,
      { mode: 0o755 },
    );

    const { status, stderr } = build(worktree);

    expect(status).toBe(0);
    expect(stderr).toBe("");
    expect(gradleRuns(checkout)).toBe(1);
    const [inode] = readFileSync(sharedDuringBuild, "utf8").trim().split(" ");
    expect(statSync(onlySharedBuild()).ino).toBe(Number(inode));
  });

  it("leaves nothing unfinished behind when it can't replace a damaged shared library", () => {
    installJdk("21.0.12");
    build();
    const shared = onlySharedBuild();
    appendFileSync(join(shared, "dist/js/productionLibrary/providers.mjs"), "damage");
    chmodSync(join(shared, "dist"), 0o555);

    const { status } = build(createCheckout("worktree"));
    chmodSync(join(shared, "dist"), 0o755);

    expect(status).toBe(0);
    expect(onlySharedBuild()).toBe(shared);
  });

  it("keeps the shared libraries used last and drops the oldest", () => {
    installJdk("21.0.12");
    build();
    const reused = onlySharedBuild();
    utimesSync(reused, new Date(0), new Date(0));
    for (let day = 1; day <= 30; day++) {
      const old = join(sharedBuilds, `old-${day}`);
      mkdirSync(old);
      utimesSync(old, new Date(2020, 0, day), new Date(2020, 0, day));
    }
    build(createCheckout("worktree"));

    appendFileSync(join(checkout, SOURCE), "class Another\n");
    build();

    const kept = readdirSync(sharedBuilds);
    expect(kept).toHaveLength(20);
    expect(existsSync(reused)).toBe(true);
    expect(kept).toContain("old-30");
    expect(kept).not.toContain("old-1");
  });
});
