// @module-tag kind/slow
// @module-tag feature/tooling
import { readdirSync } from "node:fs";
import { basename } from "node:path";
import { expect, it } from "vite-plus/test";
import { isolateGitEnv } from "./helpers/isolatedGitEnv.js";
import { builtLibrary, makeSigningKey, signLibrary } from "./helpers/kotlinLibrary.js";

isolateGitEnv();

it("signs every file but the checksums and the list of versions, and prints no secret", () => {
  const library = builtLibrary("102.1.0", {
    "102.1.0/providers-102.1.0.jar.sha256": "new",
    "102.1.0/providers-102.1.0.klib": "new",
    "102.1.0/providers-102.1.0.module": "new",
    "102.1.0/providers-102.1.0.pom": "new",
  });
  const key = makeSigningKey();

  const { status, output } = signLibrary(library, key);

  expect(status, output).toBe(0);
  expect(output).not.toContain(key.password);
  expect(output).not.toContain("PRIVATE KEY");
  expect(
    readdirSync(library, { recursive: true })
      .filter((file) => file.endsWith(".asc"))
      .map((file) => basename(file))
      .sort(),
  ).toEqual(["jar", "klib", "module", "pom"].map((each) => `providers-102.1.0.${each}.asc`));
});

it("stops when the password is wrong", () => {
  const key = { ...makeSigningKey(), password: "another-password" };

  const { status, output } = signLibrary(builtLibrary("102.1.0"), key);

  expect(status).toBe(1);
  expect(output).toContain("Check that PGP_SIGNING_PASSWORD is the password of PGP_SIGNING_KEY");
  expect(output).not.toContain("another-password");
});

it("stops when apps check the signature with another public key", () => {
  const key = { ...makeSigningKey(), publicKeyFile: makeSigningKey().publicKeyFile };

  const { status, output } = signLibrary(builtLibrary("102.1.0"), key);

  expect(status).toBe(1);
  expect(output).toContain("the key that apps check it with");
  expect(output).toContain("start a new run on master");
});

it("stops when a subkey signs, because apps trust the primary key", () => {
  const key = makeSigningKey({ signingSubkey: true });

  const { status, output } = signLibrary(builtLibrary("102.1.0"), key);

  expect(status, output).toBe(1);
  expect(output).toContain("without a subkey for signing");
});
