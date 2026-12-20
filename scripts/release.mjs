#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { compareVersions, parseVersion } from "./ci/floating-tags.mjs";

export const VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

export function releaseErrors({ version, branch, allTags = [] }) {
  if (!VERSION_RE.test(version ?? "")) return [`"${version}" is not a x.y.z version`];
  const tag = `v${version}`;
  const errors = [];
  if (allTags.includes(tag)) errors.push(`${tag} already exists`);
  if (branch !== "master") {
    errors.push(`Release from master, not ${branch}`);
  }
  return errors;
}

export function release(version, { tag: createTag = true, cwd = process.cwd() } = {}) {
  version = version?.replace(/^v/, "");
  const tag = `v${version}`;
  const git = (...a) => execFileSync("git", a, { encoding: "utf8", cwd }).trim();
  const lines = (s) => s.split("\n").filter(Boolean);

  if (git("status", "--porcelain")) throw new Error("Working tree is not clean");
  const branch = git("rev-parse", "--abbrev-ref", "HEAD");
  const errors = releaseErrors({
    version,
    branch,
    allTags: lines(git("tag", "-l", "v*")),
  });
  if (errors.length) throw new Error(errors.join("\n"));

  for (const file of ["package.json", "cli/package.json"]) {
    const full = path.join(cwd, file);
    if (!fs.existsSync(full)) continue;
    const json = JSON.parse(fs.readFileSync(full, "utf8"));
    json.version = version;
    fs.writeFileSync(full, `${JSON.stringify(json, null, 2)}\n`);
  }

  const previous = lines(git("tag", "--merged", "HEAD", "-l", "v*"))
    .map(parseVersion)
    .filter((v) => v && !v.prerelease?.length)
    .sort(compareVersions)
    .at(-1)?.raw;
  const cliffArgs = [
    ...(previous ? [`${previous}..HEAD`] : ["--unreleased"]),
    "--tag",
    tag,
    "--prepend",
    "CHANGELOG.md",
  ];
  const fake = process.env.RELEASE_GIT_CLIFF;
  if (fake) execFileSync(process.execPath, [fake, ...cliffArgs], { stdio: "inherit", cwd });
  else execFileSync("bunx", ["git-cliff@2.14.2", ...cliffArgs], { stdio: "inherit", cwd });

  git("add", "-A");
  git("commit", "-m", `chore(release): ${tag}`);
  if (createTag) git("tag", "-a", tag, "-m", tag);
  return tag;
}

export function nextSteps(tag) {
  const version = tag.slice(1);
  return [
    "",
    `Prepared ${tag}. Review the CHANGELOG.md diff, then:`,
    "",
    "1. Merge the release PR into master.",
    "2. Wait for that commit's green nightly, or dispatch it by hand:",
    "   gh workflow run nightly.yml --ref master",
    "3. Check the version on master, then tag it and push the tag on its own (so GitHub runs docker-publish.yml for the Docker image and GitHub release):",
    `   git fetch origin && git show origin/master:package.json | grep '"version"'   # must show ${version}`,
    `   git tag -a ${tag} -m ${tag} origin/master && git push origin ${tag}`,
  ].join("\n");
}

function main() {
  const version = process.argv[2]?.replace(/^v/, "");
  if (!version || !VERSION_RE.test(version)) {
    console.error("usage: vp run release <x.y.z>");
    process.exit(1);
  }
  let tag;
  try {
    tag = release(version, { tag: false });
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  console.log(nextSteps(tag));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
