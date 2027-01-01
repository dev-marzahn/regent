import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { refuse } from "./refuse.mjs";

const GROUP = "dev.marzahn.regent";
const GROUP_PATH = GROUP.replaceAll(".", "/");
const METADATA = /\/maven-metadata\.xml(\.(md5|sha1|sha256|sha512))?$/;

const [library, version, commit, pages] = process.argv.slice(2);
const repository = process.env.GITHUB_REPOSITORY;
const tag = `v${version}`;
const builtGroup = join(library, GROUP_PATH);
const publishedGroup = join(pages, "maven", GROUP_PATH);

function git(...args) {
  return execFileSync("git", ["-C", pages, ...args], { encoding: "utf8" }).trim();
}

function foldersIn(path) {
  return readdirSync(path, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name);
}

function requireVersionOfTag(artifacts) {
  for (const artifact of artifacts) {
    const versions = foldersIn(join(builtGroup, artifact));
    if (versions.join() !== version) {
      refuse(`The library ${artifact} was built as ${versions.join(", ")}, but the tag is ${tag}.`);
    }
  }
}

function requireTagOnCommit() {
  const ref = `refs/tags/${tag}`;
  const tagged = git("ls-remote", "origin", ref, `${ref}^{}`).split("\n").at(-1).split("\t")[0];
  if (!tagged) refuse(`There is no tag ${tag}.`);
  if (tagged !== commit) {
    refuse(`The tag ${tag} is on ${tagged}, but the library was built from ${commit}.`);
  }
}

function requireRelease() {
  const { status, stderr } = spawnSync(
    "gh",
    ["api", "--silent", `repos/${repository}/releases/tags/${tag}`],
    { encoding: "utf8" },
  );
  if (status !== 0) refuse(`GitHub shows no published release ${tag}: ${stderr}`);
}

function requireUnpublished(artifacts) {
  const published = artifacts.find((artifact) =>
    existsSync(join(publishedGroup, artifact, version)),
  );
  if (published) {
    refuse(`${GROUP}:${published}:${version} is already published, and a version never changes.`);
  }
}

function writeMetadata(artifact) {
  const versions = foldersIn(join(publishedGroup, artifact)).sort((a, b) =>
    a.localeCompare(b, "en", { numeric: true }),
  );
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<metadata>
  <groupId>${GROUP}</groupId>
  <artifactId>${artifact}</artifactId>
  <versioning>
    <latest>${versions.at(-1)}</latest>
    <release>${versions.at(-1)}</release>
    <versions>
${versions.map((each) => `      <version>${each}</version>`).join("\n")}
    </versions>
    <lastUpdated>${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}</lastUpdated>
  </versioning>
</metadata>
`;
  const file = join(publishedGroup, artifact, "maven-metadata.xml");
  writeFileSync(file, xml);
  for (const algorithm of ["md5", "sha1", "sha256", "sha512"]) {
    writeFileSync(`${file}.${algorithm}`, createHash(algorithm).update(xml).digest("hex"));
  }
}

function requireOnlyNewFiles() {
  const changed = git("diff", "--cached", "--no-renames", "--name-only", "--diff-filter=a")
    .split("\n")
    .filter((file) => file && !METADATA.test(file));
  if (changed.length > 0) {
    refuse(`Publishing ${tag} would change or delete published files: ${changed.join(", ")}`);
  }
}

const artifacts = foldersIn(builtGroup);
if (artifacts.length === 0) refuse(`There is no library to publish in ${library}.`);
requireVersionOfTag(artifacts);
requireTagOnCommit();
requireRelease();
requireUnpublished(artifacts);

cpSync(library, join(pages, "maven"), { recursive: true });
artifacts.forEach(writeMetadata);
git("add", "--all");
requireOnlyNewFiles();

git(
  "-c",
  "user.name=github-actions[bot]",
  "-c",
  "user.email=41898282+github-actions[bot]@users.noreply.github.com",
  "commit",
  "--quiet",
  "-m",
  `Publish ${tag}`,
);
git("push", "--quiet", "origin", "HEAD:refs/heads/gh-pages");
console.log(`Published ${GROUP}:providers:${version} to the branch gh-pages of ${repository}`);
