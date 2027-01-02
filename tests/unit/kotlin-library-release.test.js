import { basename } from "node:path";
import { parseYAML } from "confbox";
import { describe, expect, it } from "vite-plus/test";
import { isolateGitEnv } from "./helpers/isolatedGitEnv.js";
import { builtLibrary, GROUP, runLibraryScript } from "./helpers/kotlinLibrary.js";
import { createScratchRepo } from "./helpers/scratchRepo.js";
import { sourceFiles } from "./helpers/sourceFiles.js";

isolateGitEnv();

const NOT_FOUND = 'echo "gh: Not Found (HTTP 404)" >&2; exit 1';
const ANOTHER_COMMIT = "0".repeat(40);

const workflows = Object.fromEntries(
  sourceFiles(import.meta.glob("../../.github/workflows/*.yml", { query: "?raw" })).map(
    ({ file, source }) => [basename(file, ".yml"), parseYAML(source)],
  ),
);

function repoWithPublishedLibrary() {
  const origin = createScratchRepo();
  const git = (...args) => origin.git(...args).toString();
  origin.write("source", "first");
  origin.commitAll("first");
  const commit = git("rev-parse", "HEAD").trim();
  git("tag", "v102.0.0");
  git("tag", "v102.1.0");
  git("checkout", "-q", "--orphan", "gh-pages");
  origin.write(`maven/${GROUP}/providers/102.0.0/providers-102.0.0.jar`, "published");
  origin.write(`maven/${GROUP}/providers/notes.txt`, "published");
  origin.commitAll("Publish v102.0.0");
  git("checkout", "-q", "--detach");

  const pages = createScratchRepo();
  pages.git("remote", "add", "origin", origin.cwd);
  pages.git("fetch", "-q", "origin", "gh-pages");
  pages.git("checkout", "-q", "gh-pages");
  return { commit, git, pages: pages.cwd };
}

describe("publishing the library", () => {
  it("adds the version beside the published ones and lists them all", () => {
    const { commit, git, pages } = repoWithPublishedLibrary();

    const { status, output } = runLibraryScript("publish.mjs", [
      builtLibrary("102.1.0"),
      "102.1.0",
      commit,
      pages,
    ]);

    expect(status, output).toBe(0);
    const show = (file) => git("show", `gh-pages:maven/${GROUP}/providers/${file}`);
    expect(show("102.0.0/providers-102.0.0.jar")).toBe("published");
    expect(show("102.1.0/providers-102.1.0.jar")).toBe("new");
    expect(show("maven-metadata.xml")).toMatch(
      /<release>102\.1\.0<.*<version>102\.0\.0<.*<version>102\.1\.0</s,
    );
  });

  it.each([
    {
      when: "the library has another version than the tag",
      built: "102.2.0",
      message: "was built as 102.2.0, but the tag is v102.1.0",
    },
    {
      when: "the tag is on another commit",
      builtFrom: ANOTHER_COMMIT,
      message: `but the library was built from ${ANOTHER_COMMIT}`,
    },
    {
      when: "there is no tag",
      version: "102.3.0",
      message: "There is no tag v102.3.0",
    },
    {
      when: "there is no GitHub release",
      gh: NOT_FOUND,
      message: "GitHub shows no published release v102.1.0",
    },
    {
      when: "the version is already published",
      version: "102.0.0",
      message: "dev.marzahn.regent:providers:102.0.0 is already published",
    },
    {
      when: "it would change a published file",
      otherFiles: { "notes.txt": "changed" },
      message: `would change or delete published files: maven/${GROUP}/providers/notes.txt`,
    },
  ])(
    "stops and pushes nothing when $when",
    ({ version = "102.1.0", built = version, builtFrom, otherFiles, gh, message }) => {
      const { commit, git, pages } = repoWithPublishedLibrary();
      const before = git("rev-parse", "gh-pages");

      const { status, output } = runLibraryScript(
        "publish.mjs",
        [builtLibrary(built, otherFiles), version, builtFrom ?? commit, pages],
        { gh },
      );

      expect(output).toContain(message);
      expect(status).toBe(1);
      expect(git("rev-parse", "gh-pages")).toBe(before);
    },
  );
});

it("signing stops and says what to do when the key is missing", () => {
  const { status, output } = runLibraryScript("sign.mjs", [builtLibrary("102.1.0"), "public.asc"], {
    env: { PGP_SIGNING_KEY: "", PGP_SIGNING_PASSWORD: "made-up-password" },
  });

  expect(status).toBe(1);
  expect(output).toContain("is missing from the GitHub environment library-signing. Follow");
  expect(output).toContain("If you didn't change keys/regent-release.asc, re-run the failed jobs.");
});

describe("the check of GitHub Pages", () => {
  const deployedFrom = (branch) =>
    `echo '${JSON.stringify({ build_type: "legacy", source: { branch, path: "/" } })}'`;

  it.each([
    ["passes when it deploys from gh-pages", deployedFrom("gh-pages"), 0, ""],
    ["stops when it is off", NOT_FOUND, 1, "GitHub Pages is off for example/regent"],
    ["stops when it deploys another branch", deployedFrom("master"), 1, "doesn't deploy from"],
    ["stops when GitHub doesn't answer", "echo 'HTTP 502' >&2; exit 1", 1, "HTTP 502"],
  ])("%s", (_case, gh, status, message) => {
    const result = runLibraryScript("require-pages.mjs", [], { gh });
    expect(result.output).toContain(message);
    expect(result.status).toBe(status);
  });
});

describe("the release workflows", () => {
  it("give the signing key only to the step that signs and to the jobs that call its workflow", () => {
    const partsOf = (workflow, { jobs, ...rest }) => [
      [workflow, rest],
      ...Object.entries(jobs).flatMap(([name, { steps = [], ...job }]) => [
        [`${workflow}/${name}`, job],
        ...steps.map((step) => [`${workflow}/${name}/${step.name ?? step.uses}`, step]),
      ]),
    ];
    const readers = Object.entries(workflows)
      .flatMap(([name, workflow]) => partsOf(name, workflow))
      .filter(([, part]) => /secrets\b(\.|\[|\)|":"inherit)/.test(JSON.stringify(part)))
      .map(([path]) => path);

    expect(new Set(readers)).toEqual(
      new Set(["release/library", "library/sign", "sign-library/sign/Sign the library's files"]),
    );
  });

  it("sign only when started by hand, in the environment that holds the key", () => {
    expect(Object.keys(workflows.release.on)).toEqual(["workflow_dispatch"]);
    expect(Object.keys(workflows.library.on)).toEqual(["workflow_dispatch"]);
    expect(Object.keys(workflows["sign-library"].on)).toEqual(["workflow_call"]);
    expect(workflows["sign-library"].jobs.sign.environment).toBe("library-signing");
  });

  it("sign before the approval and publish after the release", () => {
    const { library, release, "publish-library": publishLibrary } = workflows.release.jobs;

    expect(library.uses).toBe("./.github/workflows/sign-library.yml");
    expect(release.needs).toContain("library");
    expect(publishLibrary.uses).toBe("./.github/workflows/publish-library.yml");
    expect(publishLibrary.needs).toContain("release");
  });
});
