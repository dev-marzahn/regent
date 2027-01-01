import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { refuse, SET_UP_LIBRARY, START_NEW_RUN } from "./refuse.mjs";

const UNSIGNED = /(^maven-metadata\.xml|\.(md5|sha1|sha256|sha512))$/;
const [library, publicKeyFile] = process.argv.slice(2);
const { PGP_SIGNING_KEY: key, PGP_SIGNING_PASSWORD: password } = process.env;

function filesToSign() {
  return readdirSync(library, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !UNSIGNED.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
}

function withKeyring(work) {
  const home = mkdtempSync(join(tmpdir(), "gpg-"));
  const gpg = (args, input = "") => {
    const { status, stdout } = spawnSync(
      "gpg",
      ["--homedir", home, "--batch", "--quiet", "--trust-model", "always", ...args],
      { input, encoding: "utf8", stdio: ["pipe", "pipe", "inherit"] },
    );
    return { succeeded: status === 0, stdout };
  };
  try {
    return work(gpg);
  } finally {
    spawnSync("gpgconf", ["--homedir", home, "--kill", "all"]);
    rmSync(home, { recursive: true, force: true });
  }
}

function problemSigning(files) {
  return withKeyring((gpg) => {
    if (!gpg(["--import"], key).succeeded) return "gpg can't read the key in PGP_SIGNING_KEY.";
    const sign = [
      "--pinentry-mode",
      "loopback",
      "--passphrase-fd",
      "0",
      "--armor",
      "--detach-sign",
    ];
    const unsigned = files.find((file) => !gpg([...sign, file], password).succeeded);
    return (
      unsigned &&
      `gpg couldn't sign ${unsigned}. Check that PGP_SIGNING_PASSWORD is the password of PGP_SIGNING_KEY, then re-run the failed jobs.`
    );
  });
}

function problemVerifying(files) {
  return withKeyring((gpg) => {
    if (!gpg(["--import", publicKeyFile]).succeeded) {
      return `gpg can't read the public key ${publicKeyFile}. Commit the public half of PGP_SIGNING_KEY there, then ${START_NEW_RUN}.`;
    }
    const keyListing = gpg(["--show-keys", "--with-colons", publicKeyFile]).stdout;
    const trustedByApps = keyListing.match(/^fpr:+(\w+)/m)[1];
    for (const file of files) {
      const { succeeded, stdout } = gpg(["--status-fd", "1", "--verify", `${file}.asc`, file]);
      if (!succeeded) {
        return `The signature of ${file} doesn't match ${publicKeyFile}, the key that apps check it with. Commit the public half of PGP_SIGNING_KEY there, then ${START_NEW_RUN}.`;
      }
      const signer = stdout.match(/^\[GNUPG:\] VALIDSIG (\w+)/m)[1];
      if (signer !== trustedByApps) {
        return `The key ${signer} signed ${file}, but apps trust ${trustedByApps}, the first key in ${publicKeyFile}. Use a key without a subkey for signing, commit only its public half there, then ${START_NEW_RUN}.`;
      }
    }
  });
}

if (!key || !password) {
  refuse(
    `The secret PGP_SIGNING_KEY or PGP_SIGNING_PASSWORD is missing from the GitHub environment library-signing. ${SET_UP_LIBRARY}`,
  );
}

const files = filesToSign();
if (files.length === 0) refuse(`There is no library to sign in ${library}.`);
const problem = problemSigning(files) ?? problemVerifying(files);
if (problem) refuse(problem);
console.log(`Signed ${files.length} files`);
