// @module-tag kind/slow
// @module-tag feature/tooling
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, expect, it } from "vite-plus/test";
import { isolateGitEnv } from "./helpers/isolatedGitEnv.js";
import { firstFingerprintIn, GROUP, makeSigningKey, signLibrary } from "./helpers/kotlinLibrary.js";
import { createScratchRepo } from "./helpers/scratchRepo.js";
import { sourceOf } from "./helpers/sourceFiles.js";

isolateGitEnv();

const VERSION = "999.0.0";
const GRADLE_TIMEOUT = 300_000;
const KOTLIN = join(import.meta.dirname, "../../kotlin");
const GRADLE = join(KOTLIN, "gradlew");
const STAGED = join(KOTLIN, "providers/build/maven");
const ROOT_MODULE = join(STAGED, GROUP, "providers", VERSION, `providers-${VERSION}.module`);

const [settings, dependency, verification] = sourceOf(
  import.meta.glob("../../kotlin/README.md", { query: "?raw" }),
)
  .split("\n## Using the published library\n")[1]
  .split("\n## ")[0]
  .matchAll(/```(?:kotlin|xml)\n(.*?)```/gs)
  .map(([, snippet]) => snippet.trim());

const MAIN = `import dev.marzahn.regent.providers.ProviderCatalogKt;

class Main {
  public static void main(String[] args) {
    System.out.println("providers: " + ProviderCatalogKt.getProviderCatalog().size());
  }
}
`;

beforeAll(() => {
  rmSync(STAGED, { recursive: true, force: true });
  execFileSync(
    GRADLE,
    [":providers:publishAllPublicationsToStagingRepository", `-Pversion=${VERSION}`],
    { cwd: KOTLIN, stdio: "pipe" },
  );
}, GRADLE_TIMEOUT);

function appFollowingTheReadme(library, publicKeyFile) {
  const { cwd, write } = createScratchRepo();
  const fingerprint = firstFingerprintIn(
    execFileSync("gpg", ["--show-keys", "--with-colons", publicKeyFile], { encoding: "utf8" }),
  );
  write(
    "settings.gradle.kts",
    settings.replace("https://dev-marzahn.github.io/regent/maven", pathToFileURL(library).href),
  );
  write(
    "build.gradle.kts",
    `plugins { application }\n${dependency.replace("<x.y.z>", VERSION)}\napplication { mainClass = "Main" }\n`,
  );
  write("src/main/java/Main.java", MAIN);
  write("gradle/verification-metadata.xml", verification.replace("<fingerprint>", fingerprint));
  cpSync(publicKeyFile, join(cwd, "gradle/verification-keyring.keys"));
  return () => {
    const { status, stdout, stderr } = spawnSync(GRADLE, ["--project-dir", cwd, "run"], {
      encoding: "utf8",
    });
    return { status, output: stdout + stderr };
  };
}

it("the published library names its JVM and JavaScript variants, its license and its repo", () => {
  const { component, variants } = JSON.parse(readFileSync(ROOT_MODULE, "utf8"));
  const platforms = variants.map(
    ({ attributes }) => attributes["org.jetbrains.kotlin.platform.type"],
  );
  const variantModules = variants
    .filter((variant) => variant["available-at"])
    .map((variant) => join(dirname(ROOT_MODULE), variant["available-at"].url));
  const pom = readFileSync(ROOT_MODULE.replace(/module$/, "pom"), "utf8");

  expect(component).toMatchObject({
    group: "dev.marzahn.regent",
    module: "providers",
    version: VERSION,
  });
  expect(platforms).toEqual(expect.arrayContaining(["jvm", "js"]));
  expect(variantModules.filter((file) => !existsSync(file))).toEqual([]);
  expect(pom).toMatch(/<license>\s*<name>MIT<\/name>/);
  expect(pom).toMatch(/<scm>.*<url>https:\/\/github\.com\/dev-marzahn\/regent<\/url>/s);
});

it(
  "an app set up as the README says runs with the signed library and refuses a changed JAR",
  () => {
    const { cwd } = createScratchRepo();
    const library = join(cwd, "maven");
    cpSync(STAGED, library, { recursive: true });
    const key = makeSigningKey();
    const signing = signLibrary(library, key);
    expect(signing.status, signing.output).toBe(0);
    const runApp = appFollowingTheReadme(library, key.publicKeyFile);

    const untouched = runApp();
    appendFileSync(
      join(library, GROUP, "providers-jvm", VERSION, `providers-jvm-${VERSION}.jar`),
      "x",
    );
    const changed = runApp();

    expect(untouched.status, untouched.output).toBe(0);
    expect(untouched.output).toMatch(/providers: [1-9]/);
    expect(changed.status).not.toBe(0);
    expect(changed.output).toContain("Dependency verification failed");
  },
  GRADLE_TIMEOUT,
);
