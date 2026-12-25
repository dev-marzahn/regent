import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { newestReleaseVersion } from "../../scripts/release-tag.cjs";
import { isolateGitEnv } from "./helpers/isolatedGitEnv.js";
import { createScratchRepo } from "./helpers/scratchRepo.js";

isolateGitEnv();

function repoWithCommit() {
  const repo = createScratchRepo();
  repo.write("file", "first");
  repo.commitAll("first");
  return repo;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the version of a source checkout", () => {
  it("is the newest release tag in its history", () => {
    const { cwd, git, write, commitAll } = repoWithCommit();
    const base = git("rev-parse", "HEAD").toString().trim();
    for (const tag of ["v100.0.0", "v102.9.0", "v102.12.0", "v99.1.0", "v0.6.3", "canary"]) {
      git("tag", tag);
    }
    for (const tag of ["nightly", "v103.0.0-rc.1", "v103.0", "v0103.0.0"]) git("tag", tag);
    write("file", "second");
    commitAll("second");
    git("tag", "v200.0.0");
    git("checkout", "-q", base);

    expect(newestReleaseVersion(cwd)).toBe("102.12.0");
  });

  it("is found when git is configured to list in columns", () => {
    const { cwd, git } = repoWithCommit();
    for (const tag of ["v102.11.0", "v102.12.0"]) git("tag", tag);
    git("config", "column.ui", "always");

    expect(newestReleaseVersion(cwd)).toBe("102.12.0");
  });

  it("is unknown without a release tag, a commit or a repository", () => {
    const untagged = repoWithCommit();
    untagged.git("tag", "canary");
    expect(newestReleaseVersion(untagged.cwd)).toBeNull();
    expect(newestReleaseVersion(createScratchRepo().cwd)).toBeNull();
    expect(newestReleaseVersion(join(untagged.cwd, "missing"))).toBeNull();
  });

  it("is unknown in an archive unpacked inside another tagged checkout", () => {
    const { cwd, git } = repoWithCommit();
    git("tag", "v102.12.0");
    const unpacked = join(cwd, "unpacked");
    mkdirSync(unpacked);
    expect(newestReleaseVersion(unpacked)).toBeNull();
  });

  it("is unknown when git is not installed", () => {
    const { cwd, git } = repoWithCommit();
    git("tag", "v102.12.0");
    vi.stubEnv("PATH", "");
    expect(newestReleaseVersion(cwd)).toBeNull();
  });
});
