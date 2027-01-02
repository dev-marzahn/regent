import { execFileSync, spawnSync } from "node:child_process";
import { delimiter, join } from "node:path";
import { createScratchRepo } from "./scratchRepo.js";

const SCRIPTS = join(import.meta.dirname, "../../../scripts/kotlin-library");
const PASSWORD = "made-up-password";

export const GROUP = "dev/marzahn/regent";

export function runLibraryScript(name, args, { gh = "exit 0", env = {} } = {}) {
  const tools = createScratchRepo();
  tools.executable("gh", gh);
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(SCRIPTS, name), ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${tools.cwd}${delimiter}${process.env.PATH}`,
      GITHUB_REPOSITORY: "example/regent",
      ...env,
    },
  });
  return { status, output: stdout + stderr };
}

export function builtLibrary(version, otherFiles = {}) {
  const { cwd, write } = createScratchRepo();
  const files = {
    [`${version}/providers-${version}.jar`]: "new",
    "maven-metadata.xml": "only this version",
    ...otherFiles,
  };
  for (const [file, content] of Object.entries(files)) {
    write(`library/${GROUP}/providers/${file}`, content);
  }
  return join(cwd, "library");
}

export function firstFingerprintIn(gpgListing) {
  return gpgListing.match(/^fpr:+(\w+)/m)[1];
}

export function makeSigningKey({ signingSubkey = false } = {}) {
  const { cwd: home, write } = createScratchRepo();
  const options = ["--batch", "--pinentry-mode", "loopback", "--passphrase", PASSWORD];
  const gpg = (...args) =>
    execFileSync("gpg", ["--homedir", home, ...options, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  gpg("--quick-gen-key", "Throwaway", "ed25519", "sign", "never");
  if (signingSubkey) {
    const primaryKey = firstFingerprintIn(gpg("--list-keys", "--with-colons"));
    gpg("--quick-add-key", primaryKey, "ed25519", "sign", "never");
  }
  write("public.asc", gpg("--armor", "--export"));
  const privateKey = gpg("--armor", "--export-secret-keys");
  execFileSync("gpgconf", ["--homedir", home, "--kill", "all"]);
  return { publicKeyFile: join(home, "public.asc"), privateKey, password: PASSWORD };
}

export function signLibrary(library, { privateKey, publicKeyFile, password }) {
  return runLibraryScript("sign.mjs", [library, publicKeyFile], {
    env: { PGP_SIGNING_KEY: privateKey, PGP_SIGNING_PASSWORD: password },
  });
}
